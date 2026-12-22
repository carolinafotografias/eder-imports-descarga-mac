"""Automated tests for Eder Imports — Descarga (macOS edition)."""

from __future__ import annotations

import os
import struct
import sys
import tempfile
import threading
import unittest
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from core import APP_VERSION
from core.copier import (
    TransferOptions,
    TransferRunner,
    build_transfer_plan,
    sanitize_filename_part,
    verify_transfer_items,
)
from core.drive_monitor import get_disk_space, parse_diskutil_info
from core.scanner import scan_source, summarize_files_by_filter
from core.state import StateManager


class MacCoreTests(unittest.TestCase):
    def test_version_and_main_import(self) -> None:
        self.assertEqual(APP_VERSION, "1.9.0")
        import main  # noqa: F401

    def test_parse_diskutil_external_sd_and_internal_apfs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            sd_mount = Path(tmp) / "SONY_A7IV"
            (sd_mount / "DCIM" / "100MSDCF").mkdir(parents=True)

            sd_plist = {
                "MountPoint": str(sd_mount),
                "VolumeName": "SONY_A7IV",
                "FilesystemName": "ExFAT",
                "DeviceIdentifier": "disk4s1",
                "VolumeUUID": "A1B2C3D4-E5F6-7890-ABCD-EF1234567890",
                "Internal": False,
                "Ejectable": True,
                "RemovableMediaOrExternalDevice": True,
                "TotalSize": 128_000_000_000,
                "FreeSpace": 90_000_000_000,
            }
            rec = parse_diskutil_info(sd_plist, str(sd_mount))
            self.assertIsNotNone(rec)
            assert rec is not None
            self.assertTrue(rec.is_removable)
            self.assertTrue(rec.has_dcim)
            self.assertEqual(rec.letter, "SD")
            self.assertEqual(rec.label, "SONY_A7IV")
            self.assertEqual(rec.filesystem, "ExFAT")

            mac_plist = {
                "MountPoint": str(Path(tmp)),
                "VolumeName": "Macintosh HD",
                "FilesystemName": "APFS",
                "DeviceIdentifier": "disk3s1s1",
                "VolumeUUID": "MAC-HD-UUID",
                "Internal": True,
                "Ejectable": False,
                "RemovableMediaOrExternalDevice": False,
                "TotalSize": 500_000_000_000,
                "APFSContainerFree": 200_000_000_000,
            }
            mac_rec = parse_diskutil_info(mac_plist, str(Path(tmp)))
            self.assertIsNotNone(mac_rec)
            assert mac_rec is not None
            self.assertFalse(mac_rec.is_removable)

    def test_disk_space_check(self) -> None:
        ds = get_disk_space(str(ROOT))
        self.assertTrue(ds["valid"])
        self.assertGreater(ds["total_bytes"], 0)
        self.assertGreater(ds["free_bytes"], 0)

    def test_scan_exif_date_filter_and_dual_backup_retry(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            card = Path(tmp) / "SONY_CARD"
            dest = Path(tmp) / "DEST"
            backup = Path(tmp) / "BACKUP"
            (card / "DCIM" / "100MSDCF").mkdir(parents=True)

            # Synthetic ARW with Sony ILCE-7M5 + Artist
            make_b, model_b, artist_b = b"SONY\x00", b"ILCE-7M5\x00", b"Eder Imports\x00"
            off1, off2, off3 = 50, 50 + len(make_b), 50 + len(make_b) + len(model_b)
            tiff = (
                b"II"
                + struct.pack("<HIH", 42, 8, 3)
                + struct.pack("<HHII", 0x010F, 2, len(make_b), off1)
                + struct.pack("<HHII", 0x0110, 2, len(model_b), off2)
                + struct.pack("<HHII", 0x013B, 2, len(artist_b), off3)
                + struct.pack("<I", 0)
                + make_b
                + model_b
                + artist_b
            )

            d1 = datetime(2026, 12, 10, 10, 0).timestamp()
            d2 = datetime(2026, 12, 12, 15, 0).timestamp()
            f1 = card / "DCIM" / "100MSDCF" / "DSC0001.ARW"
            f2 = card / "DCIM" / "100MSDCF" / "DSC0002.ARW"
            f1.write_bytes(tiff)
            f2.write_bytes(tiff + b"0" * 4096)
            os.utime(f1, (d1, d1))
            os.utime(f2, (d2, d2))

            scan = scan_source(str(card))
            self.assertEqual(scan.camera_model, "Sony α7 V (ILCE-7M5)")
            self.assertEqual(scan.photographer, "Eder Imports")
            self.assertEqual(len(scan.dates), 2)

            filtered = summarize_files_by_filter(scan, selected_dates=["2026-12-12"])
            self.assertEqual(filtered["total_files"], 1)

            self.assertEqual(sanitize_filename_part("Casamento Ana"), "Casamento_Ana")
            opts = TransferOptions(
                destination=str(dest),
                backup_enabled=True,
                backup_destination=str(backup),
                selected_extensions=[".ARW"],
                rename_enabled=True,
                rename_prefix="Casamento Ana",
                rename_start_number=1,
            )
            plan, next_seq = build_transfer_plan(scan.files, opts)
            self.assertEqual(next_seq, 3)
            self.assertEqual(plan[0].dest_name, "Casamento_Ana_0001.ARW")

            ev = threading.Event()
            reports: list[dict] = []
            runner = TransferRunner(on_progress=lambda _: None, on_complete=lambda r: (reports.append(r), ev.set()))
            self.assertTrue(runner.start_transfer(plan, opts, next_seq, "SONY_CARD", str(card)))
            self.assertTrue(ev.wait(timeout=15))
            self.assertTrue(reports[-1]["matches"])
            self.assertEqual(reports[-1]["verified_backup_count"], 2)

            # Corrupt 1 backup file and retry
            Path(plan[0].backup_path).write_bytes(b"bad")
            self.assertFalse(verify_transfer_items(plan)["matches"])
            ev.clear()
            ok, retry_cnt = runner.retry_missing()
            self.assertTrue(ok)
            self.assertEqual(retry_cnt, 1)
            self.assertTrue(ev.wait(timeout=15))
            self.assertTrue(reports[-1]["matches"])

    def test_state_resets_sequence_on_dest_change_and_exit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            sm = StateManager(state_path=Path(tmp) / "state.json")
            sm.update(last_destination="/Users/eder/Eventos/Casamento")
            sm.record_offload(
                source_label="SONY_A7IV",
                source_path="/Volumes/SONY_A7IV",
                destination="/Users/eder/Eventos/Casamento",
                copied_count=100,
                expected_count=100,
                total_bytes=1_000_000,
                verified=True,
                rename_prefix="Casamento",
                next_sequence_number=101,
            )
            self.assertEqual(sm.data["rename_start_number"], 101)
            sm.update(last_destination="/Users/eder/Eventos/Formatura Medicina")
            self.assertEqual(sm.data["rename_start_number"], 1)
            self.assertEqual(sm.data["rename_prefix"], "Formatura_Medicina")

    def test_queue_sequence_prediction_and_execution(self) -> None:
        from core.queue_manager import ImportQueueManager

        with tempfile.TemporaryDirectory() as tmp:
            tmp_p = Path(tmp)
            c1, c2 = tmp_p / "VOL1", tmp_p / "VOL2"
            dest = tmp_p / "OUT"
            (c1 / "DCIM").mkdir(parents=True)
            (c2 / "DCIM").mkdir(parents=True)
            dest.mkdir()
            (c1 / "DCIM" / "A1.ARW").write_bytes(b"1" * 4096)
            (c1 / "DCIM" / "A1.JPG").write_bytes(b"2" * 2048)
            (c2 / "DCIM" / "B1.ARW").write_bytes(b"3" * 4096)
            (c2 / "DCIM" / "B2.ARW").write_bytes(b"4" * 4096)

            s1 = scan_source(str(c1))
            s2 = scan_source(str(c2))
            sm = StateManager(state_path=tmp_p / "state.json")
            ev = threading.Event()
            summary: dict = {}
            ejected: list[str] = []

            qm = ImportQueueManager(
                get_state_fn=lambda: sm.data,
                get_disk_space_fn=lambda p: {"valid": True, "drive": "/Volumes/SSD", "free_bytes": 50_000_000_000},
                eject_fn=lambda v: (ejected.append(v) or True, f"Ejetado {v}"),
                record_offload_fn=sm.record_offload,
                on_queue_updated=lambda _: None,
                on_queue_progress=lambda _: None,
                on_queue_complete=lambda rep: (summary.update(rep), ev.set()),
            )
            o1 = TransferOptions(destination=str(dest), selected_extensions=[".ARW", ".JPG"], auto_eject=True, rename_enabled=True, rename_prefix="Evento")
            o2 = TransferOptions(destination=str(dest), selected_extensions=[".ARW"], auto_eject=True, rename_enabled=True, rename_prefix="Evento")
            r1 = qm.add_job(str(c1), "VOL1", "/Volumes/VOL1", "Sony", "", s1.files, o1)
            r2 = qm.add_job(str(c2), "VOL2", "/Volumes/VOL2", "Sony", "", s2.files, o2)
            self.assertTrue(r1["ok"] and r2["ok"])
            self.assertEqual(r1["job"]["predicted_range_label"], "Evento_0001")
            self.assertEqual(r2["job"]["predicted_range_label"], "Evento_0002 → Evento_0003")
            self.assertTrue(qm.start_queue()["ok"])
            self.assertTrue(ev.wait(timeout=15))
            self.assertTrue(summary["all_ok"])
            self.assertEqual(ejected, ["/Volumes/VOL1", "/Volumes/VOL2"])
            self.assertEqual(
                sorted(p.name for p in dest.iterdir()),
                ["Evento_0001.ARW", "Evento_0001.JPG", "Evento_0002.ARW", "Evento_0003.ARW"],
            )

    def test_store_offers_catalog_and_smart_ranking(self) -> None:
        from core.store_offers import StoreOffersManager, format_brl, parse_produtos_js

        self.assertEqual(format_brl(9150), "R$ 9.150,00")
        sample = 'window.PRODUTOS = [{"id":"dji-mini","nome":"DJI Mini 5 Pro","marca":"DJI","categoria":"Drones","preco":9150,"imagem":"img/produtos/d.jpg","destaque":true},{"id":"x","nome":"Oculto","marca":"X","categoria":"Drones","preco":100,"imagem":"img/x.jpg","oculto":true}];'
        parsed = parse_produtos_js(sample)
        self.assertEqual(len(parsed), 1)
        self.assertEqual(parsed[0]["preco_fmt"], "R$ 9.150,00")
        with tempfile.TemporaryDirectory() as tmp:
            mgr = StoreOffersManager(cache_file=Path(tmp) / "offers.json")
            res = mgr.get_offers(camera_hint="Canon EOS R6 Mark II", limit=6)
            self.assertTrue(res["ok"])
            self.assertEqual(res["camera_brand"], "CANON")
            self.assertGreaterEqual(len(res["offers"]), 3)


if __name__ == "__main__":
    unittest.main(verbosity=2)
