"""Eder Imports — Descarga de Cartão de Memória (macOS Edition — Python + WebKit)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any

import webview

from core import APP_VERSION
from core.copier import (
    TransferOptions,
    TransferRunner,
    build_transfer_plan,
    sanitize_filename_part,
)
from core.drive_monitor import DriveInfo, DriveMonitor, eject_drive, get_disk_space, list_drives
from core.queue_manager import ImportQueueManager
from core.scanner import ScanResult, scan_source, summarize_files_by_filter
from core.single_instance import SingleInstanceGuard
from core.state import StateManager, get_config_dir
from core.store_offers import StoreOffersManager
from core.updater import UpdateDownloader, check_for_updates
from core.voice import VoiceManager

if getattr(sys, "frozen", False):
    APP_DIR = Path(getattr(sys, "_MEIPASS", Path(sys.executable).resolve().parent))
    RESOURCES_DIR = Path(sys.executable).resolve().parents[1] / "Resources"
else:
    APP_DIR = Path(__file__).resolve().parent
    RESOURCES_DIR = APP_DIR

UI_INDEX = (RESOURCES_DIR / "ui" / "index.html") if (RESOURCES_DIR / "ui" / "index.html").exists() else (APP_DIR / "ui" / "index.html")
SOUNDS_DIR = (RESOURCES_DIR / "sounds") if (RESOURCES_DIR / "sounds").exists() else (APP_DIR / "sounds")

MINI_WIDTH = 372
MINI_HEIGHT = 172


class _JsEventDispatcher:
    """Non-blocking, coalescing Python -> JS event dispatcher so transfer threads never block on UI."""

    _COALESCE_EVENTS = frozenset({"onTransferProgress", "onQueueProgress", "onUpdateProgress"})
    _TERMINAL_CLEARS = {
        "onTransferComplete": "onTransferProgress",
        "onQueueComplete": "onQueueProgress",
        "onUpdateDone": "onUpdateProgress",
    }

    def __init__(self) -> None:
        self._window: webview.Window | None = None
        self._cond = threading.Condition()
        self._coalesced: dict[str, dict[str, Any]] = {}
        self._fifo: deque[tuple[str, dict[str, Any]]] = deque()
        self._stopped = False
        self._thread = threading.Thread(
            target=self._run_loop,
            daemon=True,
            name="EderImportsMacUIEvents",
        )
        self._thread.start()

    def attach_window(self, window: webview.Window) -> None:
        with self._cond:
            self._window = window
            self._cond.notify_all()

    def stop(self) -> None:
        with self._cond:
            self._stopped = True
            self._coalesced.clear()
            self._fifo.clear()
            self._cond.notify_all()

    def emit(self, fn_name: str, payload: dict[str, Any]) -> None:
        with self._cond:
            if self._stopped:
                return
            if fn_name in self._COALESCE_EVENTS:
                self._coalesced[fn_name] = payload
            else:
                clear_key = self._TERMINAL_CLEARS.get(fn_name)
                if clear_key:
                    self._coalesced.pop(clear_key, None)
                self._fifo.append((fn_name, payload))
            self._cond.notify()

    def _run_loop(self) -> None:
        while True:
            with self._cond:
                while not self._stopped and not self._coalesced and not self._fifo:
                    self._cond.wait(timeout=0.5)
                if self._stopped:
                    return
                window = self._window
                if self._coalesced:
                    fn_name, payload = self._coalesced.popitem()
                elif self._fifo:
                    fn_name, payload = self._fifo.popleft()
                else:
                    continue

            if window is None:
                continue

            try:
                encoded = json.dumps(payload, ensure_ascii=False)
                window.evaluate_js(f"try{{window.{fn_name}&&window.{fn_name}({encoded});}}catch(_e){{}}")
            except Exception:
                pass


class EderImportsMacAPI:
    """JavaScript-exposed bridge for Eder Imports — Descarga (macOS)."""

    def __init__(self) -> None:
        self.window: webview.Window | None = None
        self.state = StateManager()
        self.voice = VoiceManager(
            sounds_dir=SOUNDS_DIR,
            cache_dir=get_config_dir() / "sounds",
            enabled=bool(self.state.data.get("voice_enabled", True)),
        )
        self.current_scan: ScanResult | None = None
        self.active_volume_path: str = ""
        self.runner = TransferRunner(
            on_progress=self._handle_progress,
            on_complete=self._handle_complete,
        )
        self.queue_mgr = ImportQueueManager(
            get_state_fn=lambda: self.state.data,
            get_disk_space_fn=get_disk_space,
            eject_fn=eject_drive,
            record_offload_fn=self.state.record_offload,
            on_queue_updated=self._handle_queue_updated,
            on_queue_progress=self._handle_queue_progress,
            on_queue_complete=self._handle_queue_complete,
        )
        self.drive_monitor = DriveMonitor(on_change=self._handle_drives_changed, interval=1.5)
        self.store_offers = StoreOffersManager(cache_file=get_config_dir() / "store_offers_cache.json")
        self.store_offers.refresh_async()
        self.latest_update_info: dict[str, Any] | None = None
        self.updater = UpdateDownloader(
            on_progress=self._handle_update_progress,
            on_done=self._handle_update_done,
            on_request_close=lambda: self.window_close(),
        )

        self._js_dispatcher = _JsEventDispatcher()
        self._win_lock = threading.Lock()
        self._is_maximized = False
        self._is_minimal = False
        self._saved_geom: tuple[int, int, int, int, bool] | None = None
        self._resize_session: dict[str, Any] | None = None

    def attach_window(self, window: webview.Window) -> None:
        self.window = window
        self._js_dispatcher.attach_window(window)
        self._enable_macos_resizable()
        self.drive_monitor.start()

    def _enable_macos_resizable(self) -> None:
        """Enable native Cocoa NSWindowStyleMaskResizable on frameless macOS window."""
        if sys.platform != "darwin" or not self.window:
            return
        try:
            native = getattr(self.window, "native", None)
            if native is not None and hasattr(native, "styleMask") and hasattr(native, "setStyleMask_"):
                # NSWindowStyleMaskResizable = 1 << 3 (8)
                native.setStyleMask_(int(native.styleMask()) | 8)
        except Exception:
            pass

    def shutdown(self) -> None:
        self._js_dispatcher.stop()
        self.drive_monitor.stop()
        if self.runner.is_running:
            self.runner.cancel()
        if self.queue_mgr.is_running:
            self.queue_mgr.cancel_all()
        self.state.reset_rename_sequence()

    def _emit_js(self, fn_name: str, payload: dict[str, Any]) -> None:
        if not self.window:
            return
        self._js_dispatcher.emit(fn_name, payload)

    def _handle_drives_changed(
        self,
        current: list[DriveInfo],
        added: list[DriveInfo],
        removed: list[DriveInfo],
    ) -> None:
        if any(d.is_removable or d.has_dcim for d in added):
            self.voice.play("card_detected")
        self._emit_js(
            "onDrivesChanged",
            {
                "drives": [d.to_dict() for d in current],
                "added": [d.to_dict() for d in added],
                "removed": [d.to_dict() for d in removed],
            },
        )

    def _handle_progress(self, data: dict[str, Any]) -> None:
        self._emit_js("onTransferProgress", data)

    def _handle_complete(self, report: dict[str, Any]) -> None:
        matches = bool(report.get("matches", False))
        cancelled = bool(report.get("cancelled", False))

        if matches and not cancelled:
            self.voice.play("transfer_complete")

        rename_enabled = bool(report.get("rename_enabled", False))
        rename_prefix = str(report.get("rename_prefix", "") or "")
        next_seq = (
            int(report["next_sequence_number"])
            if matches and rename_enabled and report.get("next_sequence_number")
            else None
        )

        self.state.record_offload(
            source_label=report.get("source_label", ""),
            source_path=report.get("source_path", ""),
            destination=report.get("destination", ""),
            backup_destination=report.get("backup_destination", ""),
            copied_count=int(report.get("verified_count", 0)),
            expected_count=int(report.get("expected_count", 0)),
            total_bytes=int(report.get("total_bytes_verified", 0)),
            verified=matches,
            rename_prefix=rename_prefix,
            next_sequence_number=next_seq,
        )

        report["source_drive_letter"] = self.active_volume_path
        report["auto_ejected"] = False
        report["auto_eject_message"] = ""
        if matches and not cancelled and report.get("auto_eject") and self.active_volume_path:
            ok, msg = eject_drive(self.active_volume_path)
            report["auto_ejected"] = ok
            report["auto_eject_message"] = msg
            if ok:
                self.active_volume_path = ""

        self._emit_js("onTransferComplete", report)

    def _handle_queue_updated(self, snapshot: dict[str, Any]) -> None:
        self._emit_js("onQueueUpdated", snapshot)

    def _handle_queue_progress(self, data: dict[str, Any]) -> None:
        self._emit_js("onQueueProgress", data)

    def _handle_queue_complete(self, summary: dict[str, Any]) -> None:
        if summary.get("all_ok") and not summary.get("cancelled"):
            self.voice.play("transfer_complete")
        self._emit_js("onQueueComplete", summary)

    def _handle_update_progress(self, data: dict[str, Any]) -> None:
        self._emit_js("onUpdateProgress", data)

    def _handle_update_done(self, data: dict[str, Any]) -> None:
        self._emit_js("onUpdateDone", data)

    # ---------- Window Control Methods (4-button custom bar + Top-Left Minimalist Mode) ----------

    def window_minimize(self) -> dict[str, Any]:
        if self.window:
            try:
                self.window.minimize()
            except Exception as exc:
                return {"ok": False, "error": str(exc)}
        return {"ok": True}

    def window_toggle_maximize(self) -> dict[str, Any]:
        if not self.window:
            return {"ok": False}
        try:
            if self._is_minimal:
                self.set_minimal_mode(False)
            if self._is_maximized:
                self.window.restore()
                self._is_maximized = False
            else:
                self.window.maximize()
                self._is_maximized = True
            return {"ok": True, "maximized": self._is_maximized}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def window_close(self) -> dict[str, Any]:
        if self.window:
            try:
                self.window.destroy()
            except Exception as exc:
                return {"ok": False, "error": str(exc)}
        return {"ok": True}

    def _get_mac_cursor(self) -> tuple[float, float] | None:
        if sys.platform != "darwin":
            return None
        try:
            from AppKit import NSEvent, NSScreen  # type: ignore[import-not-found]

            loc = NSEvent.mouseLocation()
            screen = NSScreen.mainScreen()
            scr_h = float(screen.frame().size.height) if screen else 900.0
            # Convert Cocoa bottom-left Y to top-left Y matching pywebview
            return float(loc.x), scr_h - float(loc.y)
        except Exception:
            return None

    def start_window_resize(self, edge: str) -> dict[str, Any]:
        if not self.window or self._is_minimal or self._is_maximized:
            return {"ok": False}
        edge = str(edge or "").strip().lower()
        if edge not in {"n", "s", "e", "w", "ne", "nw", "se", "sw"}:
            return {"ok": False}
        pos = self._get_mac_cursor()
        if pos is None:
            return {"ok": False}
        self._resize_session = {
            "edge": edge,
            "cx": pos[0],
            "cy": pos[1],
            "x": int(getattr(self.window, "x", 80) or 80),
            "y": int(getattr(self.window, "y", 60) or 60),
            "w": int(getattr(self.window, "width", 1280) or 1280),
            "h": int(getattr(self.window, "height", 830) or 830),
        }
        return {"ok": True}

    def update_window_resize(self) -> dict[str, Any]:
        sess = self._resize_session
        if not sess or not self.window or self._is_minimal or self._is_maximized:
            return {"ok": False}
        pos = self._get_mac_cursor()
        if pos is None:
            return {"ok": False}
        dx = int(round(pos[0] - sess["cx"]))
        dy = int(round(pos[1] - sess["cy"]))
        edge = sess["edge"]
        min_w, min_h = 860, 560
        nx, ny, nw, nh = sess["x"], sess["y"], sess["w"], sess["h"]
        if "e" in edge:
            nw = max(min_w, sess["w"] + dx)
        if "s" in edge:
            nh = max(min_h, sess["h"] + dy)
        if "w" in edge:
            new_w = max(min_w, sess["w"] - dx)
            nx = sess["x"] + (sess["w"] - new_w)
            nw = new_w
        if "n" in edge:
            new_h = max(min_h, sess["h"] - dy)
            ny = sess["y"] + (sess["h"] - new_h)
            nh = new_h
        try:
            self.window.resize(int(nw), int(nh))
            if "w" in edge or "n" in edge:
                self.window.move(int(nx), int(ny))
            return {"ok": True}
        except Exception:
            return {"ok": False}

    def end_window_resize(self) -> dict[str, Any]:
        self._resize_session = None
        return {"ok": True}

    def set_minimal_mode(self, enabled: bool) -> dict[str, Any]:
        """Toggle compact always-on-top mini window at the top-left corner of the primary display."""
        if not self.window:
            return {"ok": False}
        enabled = bool(enabled)
        with self._win_lock:
            if enabled and self._is_minimal:
                return {"ok": True, "minimal": self._is_minimal}

            try:
                if enabled:
                    was_max = self._is_maximized
                    if was_max:
                        self.window.restore()
                        self._is_maximized = False
                        time.sleep(0.05)

                    cur_x = int(getattr(self.window, "x", 80) or 80)
                    cur_y = int(getattr(self.window, "y", 60) or 60)
                    cur_w = int(getattr(self.window, "width", 1280) or 1280)
                    cur_h = int(getattr(self.window, "height", 830) or 830)
                    if cur_w >= 600:
                        self._saved_geom = (cur_x, cur_y, cur_w, cur_h, was_max)

                    # Dock cleanly at top-left below macOS menu bar
                    self.window.move(16, 44)
                    self.window.resize(MINI_WIDTH, MINI_HEIGHT)
                    self.window.move(16, 44)
                    self.window.on_top = True
                    self._is_minimal = True
                else:
                    self.window.on_top = False
                    self._is_minimal = False
                    geom = self._saved_geom
                    self._saved_geom = None
                    if geom:
                        sx, sy, sw, sh, was_max = geom
                        safe_w = max(1180, sw)
                        safe_h = max(760, sh)
                        safe_x = sx if (0 <= sx <= 1400) else 60
                        safe_y = sy if (30 <= sy <= 700) else 50
                        if was_max:
                            self.window.resize(safe_w, safe_h)
                            self.window.move(safe_x, safe_y)
                            self.window.maximize()
                            self._is_maximized = True
                        else:
                            self.window.resize(safe_w, safe_h)
                            self.window.move(safe_x, safe_y)
                    else:
                        self.window.resize(1280, 830)
                        self.window.move(60, 50)

                return {"ok": True, "minimal": self._is_minimal, "maximized": self._is_maximized}
            except Exception as exc:
                return {"ok": False, "error": str(exc), "minimal": self._is_minimal}

    # ---------- Methods callable from JS ----------

    def get_initial_state(self) -> dict[str, Any]:
        self.state.load()
        self.state.reset_rename_sequence()
        drives = list_drives(include_fixed=True)
        return {
            "version": f"{APP_VERSION} (macOS)",
            "state": self.state.data,
            "drives": [d.to_dict() for d in drives],
            "queue": self.queue_mgr.get_snapshot(),
        }

    def get_state(self) -> dict[str, Any]:
        return self.state.data

    def save_settings(self, settings: dict[str, Any]) -> dict[str, Any]:
        if "voice_enabled" in settings:
            self.voice.enabled = bool(settings["voice_enabled"])
        return self.state.update(**settings)

    def play_voice(self, event_key: str) -> dict[str, Any]:
        played = self.voice.play(event_key)
        return {"ok": played}

    def list_drives(self) -> list[dict[str, Any]]:
        return [d.to_dict() for d in list_drives(include_fixed=True)]

    def scan_source(self, source_path: str) -> dict[str, Any]:
        try:
            result = scan_source(source_path)
            self.current_scan = result
            drives = list_drives(include_fixed=False)
            self.active_volume_path = ""
            src_resolved = str(Path(source_path).resolve())
            for d in drives:
                vol_resolved = str(Path(d.path).resolve())
                if src_resolved == vol_resolved or src_resolved.startswith(vol_resolved + "/"):
                    self.active_volume_path = d.path
                    break
            return {"ok": True, "scan": result.to_summary_dict()}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def filter_scan_by_date(
        self,
        date_from: str = "",
        date_to: str = "",
        selected_dates: list[str] | None = None,
    ) -> dict[str, Any]:
        if not self.current_scan:
            return {"ok": False, "error": "Nenhuma origem escaneada."}
        summary = summarize_files_by_filter(
            self.current_scan,
            date_from=str(date_from or "").strip(),
            date_to=str(date_to or "").strip(),
            selected_dates=list(selected_dates) if selected_dates else None,
        )
        return {"ok": True, "scan": summary}

    def get_disk_space(self, path: str) -> dict[str, Any]:
        return get_disk_space(path)

    def pick_folder(self, title: str = "Selecionar pasta", initial_dir: str = "") -> dict[str, Any]:
        if not self.window:
            return {"path": ""}
        directory = initial_dir if initial_dir and os.path.isdir(initial_dir) else str(Path.home())
        dialog_type = (
            webview.FileDialog.FOLDER
            if hasattr(webview, "FileDialog")
            else webview.FOLDER_DIALOG
        )
        try:
            result = self.window.create_file_dialog(dialog_type, directory=directory)
            if result and len(result) > 0:
                return {"path": str(result[0])}
        except Exception as exc:
            return {"path": "", "error": str(exc)}
        return {"path": ""}

    def open_in_explorer(self, path: str) -> dict[str, Any]:
        """Open folder in macOS Finder."""
        if not path or not os.path.exists(path):
            return {"ok": False, "error": "Pasta não encontrada."}
        try:
            subprocess.Popen(["open", path])
            return {"ok": True}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def open_external_url(self, url: str) -> dict[str, Any]:
        if not url.startswith(("https://", "http://")):
            return {"ok": False, "error": "URL inválida."}
        try:
            subprocess.Popen(["open", url])
            return {"ok": True}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def eject_drive(self, mount_path: str) -> dict[str, Any]:
        ok, msg = eject_drive(mount_path)
        if ok and mount_path == self.active_volume_path:
            self.active_volume_path = ""
        return {"ok": ok, "message": msg}

    def _build_options_from_config(self, config: dict[str, Any]) -> tuple[TransferOptions | None, str]:
        dest = str(config.get("destination", "")).strip()
        if not dest:
            return None, "Escolha uma pasta de destino."

        backup_enabled = bool(config.get("backup_enabled", False))
        backup_dest = str(config.get("backup_destination", "") or "").strip()
        if backup_enabled:
            if not backup_dest:
                return None, "Escolha a pasta de backup ou desmarque a opção de backup."
            if os.path.abspath(dest) == os.path.abspath(backup_dest):
                return None, "A pasta de backup precisa ser diferente da pasta principal."

        exts = list(config.get("selected_extensions", []))
        if not exts:
            return None, "Marque pelo menos um tipo de arquivo."

        raw_sel_dates = config.get("selected_dates")
        selected_dates = [str(d) for d in raw_sel_dates] if raw_sel_dates else None
        prefix = sanitize_filename_part(str(config.get("rename_prefix", "Descarga"))) or "Descarga"

        return (
            TransferOptions(
                destination=dest,
                selected_extensions=exts,
                backup_enabled=backup_enabled,
                backup_destination=backup_dest if backup_enabled else "",
                auto_eject=bool(config.get("auto_eject", False)),
                rename_enabled=bool(config.get("rename_enabled", False)),
                rename_prefix=prefix,
                rename_start_number=int(config.get("rename_start_number", 1) or 1),
                rename_padding=4,
                date_from=str(config.get("date_from", "") or "").strip(),
                date_to=str(config.get("date_to", "") or "").strip(),
                selected_dates=selected_dates,
            ),
            "",
        )

    def start_transfer(self, config: dict[str, Any]) -> dict[str, Any]:
        if self.runner.is_running or self.queue_mgr.is_running:
            return {"ok": False, "error": "Já existe uma transferência em andamento."}
        if not self.current_scan:
            return {"ok": False, "error": "Nenhuma origem escaneada."}

        options, err = self._build_options_from_config(config)
        if err or options is None:
            return {"ok": False, "error": err}

        items, next_seq = build_transfer_plan(self.current_scan.files, options)
        if not items:
            return {"ok": False, "error": "Nenhum arquivo correspondente aos filtros selecionados."}

        needed = sum(i.expected_size for i in items)
        ds_primary = get_disk_space(options.destination)
        ds_backup = get_disk_space(options.backup_destination) if options.backup_enabled else None

        same_vol = bool(
            options.backup_enabled
            and ds_primary.get("valid")
            and ds_backup
            and ds_backup.get("valid")
            and ds_primary.get("drive") == ds_backup.get("drive")
        )
        required = needed * 2 if same_vol else needed

        if ds_primary.get("valid") and ds_primary.get("free_bytes", 0) < required:
            return {"ok": False, "error": "Não há espaço suficiente no volume de destino."}
        if options.backup_enabled and ds_backup and ds_backup.get("valid") and ds_backup.get("free_bytes", 0) < required:
            return {"ok": False, "error": "Não há espaço suficiente no volume de backup."}

        source_label = str(config.get("source_label") or self.current_scan.source_path)
        started = self.runner.start_transfer(
            items=items,
            options=options,
            next_seq=next_seq,
            source_label=source_label,
            source_path=self.current_scan.source_path,
            is_retry=False,
        )
        return {"ok": started, "count": len(items)}

    def pause_transfer(self) -> dict[str, Any]:
        self.runner.pause()
        return {"ok": True}

    def resume_transfer(self) -> dict[str, Any]:
        self.runner.resume()
        return {"ok": True}

    def cancel_transfer(self) -> dict[str, Any]:
        self.runner.cancel()
        return {"ok": True}

    def retry_missing(self) -> dict[str, Any]:
        ok, count = self.runner.retry_missing()
        if not ok:
            return {"ok": False, "error": "Não há arquivos pendentes para refazer cópia."}
        return {"ok": True, "retrying_count": count}

    # ---------- Queue Methods callable from JS ----------

    def queue_get_state(self) -> dict[str, Any]:
        return self.queue_mgr.get_snapshot()

    def queue_suggest_start_number(self, destination: str, prefix: str) -> dict[str, Any]:
        return self.queue_mgr.suggest_start_number(destination, prefix)

    def queue_add_current(self, config: dict[str, Any]) -> dict[str, Any]:
        if not self.current_scan:
            return {"ok": False, "error": "Selecione e aguarde a leitura de um cartão antes de adicionar à fila."}
        options, err = self._build_options_from_config(config)
        if err or options is None:
            return {"ok": False, "error": err}

        source_label = str(config.get("source_label") or self.current_scan.source_path)
        manual_start = bool(config.get("manual_start_number", False))

        return self.queue_mgr.add_job(
            source_path=self.current_scan.source_path,
            source_label=source_label,
            source_drive_id=self.active_volume_path,
            camera_model=self.current_scan.camera_model,
            photographer=self.current_scan.photographer,
            files=self.current_scan.files,
            options=options,
            manual_start_number=manual_start,
        )

    def queue_enqueue_and_start(self, config: dict[str, Any]) -> dict[str, Any]:
        """TeraCopy-style unified start: enqueue current card and immediately start queue if idle."""
        added = self.queue_add_current(config)
        if not added.get("ok"):
            return added

        if self.queue_mgr.is_running:
            return {
                "ok": True,
                "started_now": False,
                "queued_while_running": True,
                "job": added.get("job"),
                "queue": self.queue_mgr.get_snapshot(),
            }

        started = self.queue_mgr.start_queue()
        if not started.get("ok"):
            job = added.get("job")
            if job and job.get("id"):
                self.queue_mgr.remove_job(str(job["id"]))
            return started

        return {
            "ok": True,
            "started_now": True,
            "queued_while_running": False,
            "job": added.get("job"),
            "queue": started.get("queue"),
        }

    def queue_remove_job(self, job_id: str) -> dict[str, Any]:
        return self.queue_mgr.remove_job(job_id)

    def queue_move_job(self, job_id: str, direction: int) -> dict[str, Any]:
        return self.queue_mgr.move_job(job_id, int(direction))

    def queue_clear(self) -> dict[str, Any]:
        return self.queue_mgr.clear_queue()

    def queue_start(self) -> dict[str, Any]:
        if self.runner.is_running:
            return {"ok": False, "error": "Já existe uma transferência em andamento."}
        return self.queue_mgr.start_queue()

    def queue_pause(self) -> dict[str, Any]:
        self.queue_mgr.pause()
        return {"ok": True}

    def queue_resume(self) -> dict[str, Any]:
        self.queue_mgr.resume()
        return {"ok": True}

    def queue_skip_current(self) -> dict[str, Any]:
        self.queue_mgr.skip_current()
        return {"ok": True}

    def queue_cancel(self) -> dict[str, Any]:
        self.queue_mgr.cancel_all()
        return {"ok": True}

    def queue_retry_missing(self) -> dict[str, Any]:
        return self.queue_mgr.retry_missing()

    # ---------- Auto-Update Methods callable from JS ----------

    def check_for_updates(self, silent: bool = False) -> dict[str, Any]:
        info = check_for_updates(APP_VERSION)
        if info.get("ok"):
            self.latest_update_info = info
        info["silent"] = bool(silent)
        return info

    def start_update_download(self) -> dict[str, Any]:
        if not self.latest_update_info or not self.latest_update_info.get("download_url"):
            info = check_for_updates(APP_VERSION)
            if not info.get("ok") or not info.get("download_url"):
                return {"ok": False, "error": "Não foi possível obter o link de atualização."}
            self.latest_update_info = info
        return self.updater.start_download(
            download_url=str(self.latest_update_info["download_url"]),
            filename=str(self.latest_update_info.get("download_filename") or "EderImports_Descarga_Mac.dmg"),
            auto_launch=True,
        )

    def cancel_update_download(self) -> dict[str, Any]:
        self.updater.cancel()
        return {"ok": True}

    # ---------- Store Offers (www.ederimports.com) ----------

    def get_store_offers(self, camera_hint: str = "", limit: int = 18) -> dict[str, Any]:
        """Return live/cached Eder Imports store offers for the transfer showcase."""
        return self.store_offers.get_offers(camera_hint=str(camera_hint or ""), limit=int(limit or 18))


def main() -> None:
    instance_guard = SingleInstanceGuard()
    if not instance_guard.acquire():
        sys.exit(0)

    if not UI_INDEX.exists():
        print(f"Erro: arquivo de interface não encontrado em {UI_INDEX}", file=sys.stderr)
        instance_guard.release()
        sys.exit(1)

    api = EderImportsMacAPI()
    window = webview.create_window(
        title=f"Eder Imports — Descarga (macOS v{APP_VERSION})",
        url=UI_INDEX.as_uri(),
        js_api=api,
        width=1280,
        height=830,
        min_size=(340, 148),
        frameless=True,
        easy_drag=False,
        background_color="#151518",
    )

    def on_loaded() -> None:
        api.attach_window(window)

    def on_closing() -> None:
        api.shutdown()

    window.events.loaded += on_loaded
    window.events.closing += on_closing

    try:
        webview.start(debug=False)
    finally:
        instance_guard.release()


if __name__ == "__main__":
    main()
