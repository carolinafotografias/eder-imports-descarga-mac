"""High-speed chunked file transfer engine with optional simultaneous dual-destination backup,
underscore-only 4-digit renaming, Windows-style telemetry, verification, and missing-file retry."""

from __future__ import annotations

import os
import re
import threading
import time
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

from .scanner import ScannedFile, file_matches_date_filter

CHUNK_SIZE = 4 * 1024 * 1024  # 4 MB buffer for fast SD/CFexpress/NVMe I/O

_WHITESPACE_RE = re.compile(r"\s+")
_INVALID_WIN_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def sanitize_filename_part(text: str) -> str:
    """Replace spaces with underscores and strip Windows-forbidden filename characters."""
    replaced = _WHITESPACE_RE.sub("_", text.strip())
    cleaned = _INVALID_WIN_CHARS.sub("_", replaced)
    cleaned = re.sub(r"_+", "_", cleaned)
    return cleaned.strip("._")


def find_highest_existing_sequence(destination: str, prefix: str) -> int:
    """Scan destination folder for existing `<prefix>_<digits>.<ext>` files and return highest number (0 if none)."""
    if not destination or not os.path.isdir(destination):
        return 0
    clean_prefix = sanitize_filename_part(prefix) or "Descarga"
    pattern = re.compile(rf"^{re.escape(clean_prefix)}_(\d+)(?:_\d+)?\.[^.]+$", re.IGNORECASE)
    highest = 0
    try:
        with os.scandir(destination) as entries:
            for entry in entries:
                if not entry.is_file():
                    continue
                m = pattern.match(entry.name)
                if m:
                    val = int(m.group(1))
                    if val > highest:
                        highest = val
    except OSError:
        return highest
    return highest


def count_filtered_selection(
    files: list[ScannedFile],
    options: TransferOptions,
) -> tuple[int, int, int]:
    """Return (file_count, total_bytes, rename_group_count) for the selected extensions & date filters.

    `rename_group_count` mirrors `build_transfer_plan`'s RAW+JPG pairing so sequence predictions are exact.
    """
    selected_set = {e.upper() for e in options.selected_extensions}
    file_count = 0
    total_bytes = 0
    pair_keys: set[tuple[str, str]] = set()

    for f in files:
        if f.ext.upper() not in selected_set:
            continue
        if not file_matches_date_filter(
            f.date_str or datetime.fromtimestamp(f.mtime).strftime("%Y-%m-%d"),
            date_from=options.date_from,
            date_to=options.date_to,
            selected_dates=options.selected_dates,
        ):
            continue
        file_count += 1
        total_bytes += f.size
        stem, _ = os.path.splitext(f.name)
        parent_rel = os.path.dirname(f.rel_path)
        pair_keys.add((parent_rel.lower(), stem.lower()))

    return file_count, total_bytes, len(pair_keys)


@dataclass
class TransferOptions:
    destination: str
    selected_extensions: list[str]
    backup_enabled: bool = False
    backup_destination: str = ""
    auto_eject: bool = False
    rename_enabled: bool = False
    rename_prefix: str = "Descarga"
    rename_start_number: int = 1
    rename_padding: int = 4
    date_from: str = ""  # YYYY-MM-DD
    date_to: str = ""  # YYYY-MM-DD
    selected_dates: list[str] | None = None


@dataclass
class TransferItem:
    source_path: str
    rel_path: str
    source_name: str
    dest_path: str
    dest_name: str
    ext: str
    category: str
    expected_size: int
    mtime: float
    backup_path: str = ""
    status: str = "pending"  # "pending" | "copied" | "skipped_existing" | "error" | "cancelled"
    error: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def build_transfer_plan(
    files: list[ScannedFile],
    options: TransferOptions,
) -> tuple[list[TransferItem], int]:
    """Build deterministic flat copy plan with optional <Name>_0001 renaming and optional 2nd backup path.

    Returns (items, next_sequence_number).
    """
    selected_set = {e.upper() for e in options.selected_extensions}
    filtered = [
        f
        for f in files
        if f.ext.upper() in selected_set
        and file_matches_date_filter(
            f.date_str or datetime.fromtimestamp(f.mtime).strftime("%Y-%m-%d"),
            date_from=options.date_from,
            date_to=options.date_to,
            selected_dates=options.selected_dates,
        )
    ]

    dest_root = Path(options.destination)
    use_backup = bool(options.backup_enabled and options.backup_destination.strip())
    backup_root = Path(options.backup_destination.strip()) if use_backup else None

    prefix = sanitize_filename_part(options.rename_prefix) or "Descarga"
    pad = 4
    seq = max(1, int(options.rename_start_number or 1))

    # Keep RAW+JPG pairs with identical (parent_dir, stem) on the same sequence number
    pair_seq_map: dict[tuple[str, str], int] = {}
    used_dest_paths: set[str] = set()
    items: list[TransferItem] = []

    for f in filtered:
        stem, raw_ext = os.path.splitext(f.name)
        parent_rel = os.path.dirname(f.rel_path)

        if options.rename_enabled:
            pair_key = (parent_rel.lower(), stem.lower())
            if pair_key in pair_seq_map:
                item_seq = pair_seq_map[pair_key]
            else:
                item_seq = seq
                pair_seq_map[pair_key] = item_seq
                seq += 1
            num_str = str(item_seq).zfill(pad)
            target_name = f"{prefix}_{num_str}{raw_ext}"
        else:
            target_name = f.name

        # All files go directly together in the destination folder (flat)
        candidate = dest_root / target_name
        candidate_key = str(candidate).lower()

        # Avoid intra-batch filename collisions (e.g. two DCIM folders had IMG_0001.JPG)
        if candidate_key in used_dest_paths:
            base_stem, base_ext = os.path.splitext(target_name)
            dup = 2
            while True:
                alt_name = f"{base_stem}_{dup}{base_ext}"
                alt_path = dest_root / alt_name
                if str(alt_path).lower() not in used_dest_paths:
                    candidate = alt_path
                    target_name = alt_name
                    candidate_key = str(candidate).lower()
                    break
                dup += 1

        used_dest_paths.add(candidate_key)
        backup_target = str(backup_root / target_name) if backup_root is not None else ""

        items.append(
            TransferItem(
                source_path=f.abs_path,
                rel_path=f.rel_path,
                source_name=f.name,
                dest_path=str(candidate),
                dest_name=target_name,
                ext=f.ext,
                category=f.category,
                expected_size=f.size,
                mtime=f.mtime,
                backup_path=backup_target,
            )
        )

    return items, seq


def _file_ok(path: str, expected_size: int) -> tuple[bool, int, str]:
    """Check if file exists and matches expected byte size."""
    if not os.path.isfile(path):
        return False, 0, "Arquivo não encontrado"
    try:
        actual = os.path.getsize(path)
    except OSError as exc:
        return False, 0, f"Erro ao ler arquivo: {exc}"
    if actual != expected_size:
        return False, actual, f"Tamanho divergente ({actual} vs {expected_size} bytes)"
    return True, actual, ""


def verify_transfer_items(items: list[TransferItem]) -> dict[str, Any]:
    """Verify every expected file exists and matches size in primary destination (and backup if enabled)."""
    expected_count = len(items)
    has_backup = any(bool(i.backup_path) for i in items)
    verified_primary_count = 0
    verified_backup_count = 0
    verified_both_count = 0
    total_bytes_expected = 0
    total_bytes_verified = 0
    missing_items: list[dict[str, Any]] = []

    for item in items:
        total_bytes_expected += item.expected_size
        p_ok, p_size, p_err = _file_ok(item.dest_path, item.expected_size)
        if p_ok:
            verified_primary_count += 1

        b_ok = True
        b_err = ""
        if item.backup_path:
            b_ok, _, b_err = _file_ok(item.backup_path, item.expected_size)
            if b_ok:
                verified_backup_count += 1

        if p_ok and b_ok:
            verified_both_count += 1
            total_bytes_verified += item.expected_size
        else:
            reasons: list[str] = []
            if not p_ok:
                reasons.append(f"Principal: {item.error or p_err}")
            if item.backup_path and not b_ok:
                reasons.append(f"Backup: {item.error or b_err}")
            if item.status == "cancelled" and not item.error:
                reasons = ["Transferência cancelada"]
            missing_items.append(
                {
                    "source_name": item.source_name,
                    "dest_name": item.dest_name,
                    "rel_path": item.rel_path,
                    "dest_path": item.dest_path,
                    "backup_path": item.backup_path,
                    "expected_size": item.expected_size,
                    "actual_size": p_size,
                    "reason": " | ".join(reasons),
                }
            )

    missing_count = len(missing_items)
    matches = expected_count > 0 and verified_both_count == expected_count and missing_count == 0

    return {
        "expected_count": expected_count,
        "verified_count": verified_both_count,
        "verified_primary_count": verified_primary_count,
        "verified_backup_count": verified_backup_count if has_backup else 0,
        "has_backup": has_backup,
        "missing_count": missing_count,
        "matches": matches,
        "total_bytes_expected": total_bytes_expected,
        "total_bytes_verified": total_bytes_verified,
        "missing_items": missing_items,
    }


class TransferRunner:
    """Runs chunked file copies (1 read -> 1 or 2 destinations) with live telemetry and missing-file retry."""

    def __init__(
        self,
        on_progress: Callable[[dict[str, Any]], None],
        on_complete: Callable[[dict[str, Any]], None],
    ) -> None:
        self._on_progress = on_progress
        self._on_complete = on_complete
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._cancel_event = threading.Event()
        self._pause_event = threading.Event()  # set = running, clear = paused
        self._pause_event.set()
        self._running = False

        self.full_plan: list[TransferItem] = []
        self.next_sequence_number: int = 1
        self.last_options: TransferOptions | None = None
        self.last_source_label: str = ""
        self.last_source_path: str = ""

    @property
    def is_running(self) -> bool:
        return self._running

    @property
    def is_paused(self) -> bool:
        return not self._pause_event.is_set()

    def start_transfer(
        self,
        items: list[TransferItem],
        options: TransferOptions,
        next_seq: int,
        source_label: str,
        source_path: str,
        is_retry: bool = False,
    ) -> bool:
        with self._lock:
            if self._running:
                return False
            self._running = True
            self._cancel_event.clear()
            self._pause_event.set()
            if not is_retry:
                self.full_plan = items
                self.next_sequence_number = next_seq
                self.last_options = options
                self.last_source_label = source_label
                self.last_source_path = source_path

        self._thread = threading.Thread(
            target=self._run_worker,
            args=(items, is_retry),
            daemon=True,
            name="EderImportsTransfer",
        )
        self._thread.start()
        return True

    def retry_missing(self) -> tuple[bool, int]:
        """Re-check full_plan against disk (primary + backup) and copy ONLY missing or size-mismatched files."""
        if self._running or not self.full_plan or self.last_options is None:
            return False, 0

        to_retry: list[TransferItem] = []
        for item in self.full_plan:
            p_ok, _, _ = _file_ok(item.dest_path, item.expected_size)
            b_ok = True
            if item.backup_path:
                b_ok, _, _ = _file_ok(item.backup_path, item.expected_size)
            if not (p_ok and b_ok):
                item.status = "pending"
                item.error = ""
                to_retry.append(item)

        if not to_retry:
            verification = verify_transfer_items(self.full_plan)
            verification.update(
                {
                    "cancelled": False,
                    "is_retry": True,
                    "elapsed_seconds": 0.0,
                    "avg_speed_bps": 0.0,
                    "peak_speed_bps": 0.0,
                    "destination": self.last_options.destination,
                    "backup_destination": (
                        self.last_options.backup_destination if self.last_options.backup_enabled else ""
                    ),
                    "source_label": self.last_source_label,
                    "source_path": self.last_source_path,
                    "rename_enabled": self.last_options.rename_enabled,
                    "rename_prefix": (
                        sanitize_filename_part(self.last_options.rename_prefix) or "Descarga"
                    ),
                    "next_sequence_number": self.next_sequence_number,
                    "auto_eject": self.last_options.auto_eject,
                }
            )
            self._on_complete(verification)
            return True, 0

        ok = self.start_transfer(
            items=to_retry,
            options=self.last_options,
            next_seq=self.next_sequence_number,
            source_label=self.last_source_label,
            source_path=self.last_source_path,
            is_retry=True,
        )
        return ok, len(to_retry)

    def pause(self) -> None:
        self._pause_event.clear()

    def resume(self) -> None:
        self._pause_event.set()

    def cancel(self) -> None:
        self._cancel_event.set()
        self._pause_event.set()

    def _run_worker(self, batch_items: list[TransferItem], is_retry: bool) -> None:
        start_time = time.perf_counter()
        total_files = len(batch_items)
        has_backup = bool(
            self.last_options and self.last_options.backup_enabled and self.last_options.backup_destination
        )
        # Count bytes read from card (source volume) so progress % and MB/s match Windows Explorer intuitively
        total_bytes = sum(i.expected_size for i in batch_items)
        bytes_copied = 0
        files_completed = 0
        peak_speed_bps = 0.0

        last_emit = start_time
        last_sample_bytes = 0
        last_sample_time = start_time
        ewma_speed = 0.0

        def emit_progress(
            current_src: str,
            current_dest: str,
            force: bool = False,
            inst_speed_override: float | None = None,
        ) -> None:
            nonlocal last_emit, last_sample_bytes, last_sample_time, ewma_speed, peak_speed_bps
            now = time.perf_counter()
            dt_emit = now - last_emit
            if not force and dt_emit < 0.22:
                return

            dt_sample = max(0.001, now - last_sample_time)
            delta_b = bytes_copied - last_sample_bytes
            if inst_speed_override is not None:
                inst_speed = inst_speed_override
            elif self.is_paused:
                inst_speed = 0.0
            else:
                inst_speed = delta_b / dt_sample

            if inst_speed > peak_speed_bps:
                peak_speed_bps = inst_speed

            if not self.is_paused:
                if ewma_speed <= 0:
                    ewma_speed = inst_speed
                else:
                    ewma_speed = 0.35 * inst_speed + 0.65 * ewma_speed

            remaining_bytes = max(0, total_bytes - bytes_copied)
            eta_seconds = (remaining_bytes / ewma_speed) if ewma_speed > 1024 else -1.0
            pct = (
                (bytes_copied / total_bytes * 100.0)
                if total_bytes > 0
                else ((files_completed / total_files * 100.0) if total_files > 0 else 100.0)
            )

            last_emit = now
            last_sample_bytes = bytes_copied
            last_sample_time = now

            self._on_progress(
                {
                    "is_retry": is_retry,
                    "has_backup": has_backup,
                    "percent": round(min(100.0, pct), 1),
                    "files_completed": files_completed,
                    "total_files": total_files,
                    "bytes_copied": bytes_copied,
                    "total_bytes": total_bytes,
                    "speed_bps": round(inst_speed, 1),
                    "avg_speed_bps": round(bytes_copied / max(0.001, now - start_time), 1),
                    "peak_speed_bps": round(peak_speed_bps, 1),
                    "eta_seconds": round(eta_seconds, 1),
                    "elapsed_seconds": round(now - start_time, 1),
                    "current_file": current_src,
                    "current_dest": current_dest,
                    "paused": self.is_paused,
                }
            )

        try:
            if self.last_options:
                os.makedirs(self.last_options.destination, exist_ok=True)
                if has_backup:
                    os.makedirs(self.last_options.backup_destination, exist_ok=True)

            emit_progress("Preparando transferência...", "", force=True, inst_speed_override=0.0)

            mtp_readers: dict[str, Any] = {}

            def _get_mtp_reader(dev_id: str) -> Any:
                reader = mtp_readers.get(dev_id)
                if reader is None:
                    from .mtp_device import MtpSessionReader

                    reader = MtpSessionReader(dev_id)
                    reader.open()
                    mtp_readers[dev_id] = reader
                return reader

            for item in batch_items:
                if self._cancel_event.is_set():
                    item.status = "cancelled"
                    continue

                while not self._pause_event.is_set():
                    emit_progress(item.source_name, item.dest_path, force=True, inst_speed_override=0.0)
                    time.sleep(0.2)
                    if self._cancel_event.is_set():
                        break

                if self._cancel_event.is_set():
                    item.status = "cancelled"
                    continue

                # Determine which targets actually need writing (skip already-verified identical copies)
                need_primary = not _file_ok(item.dest_path, item.expected_size)[0]
                need_backup = bool(item.backup_path) and not _file_ok(item.backup_path, item.expected_size)[0]

                if not need_primary and not need_backup:
                    bytes_copied += item.expected_size
                    files_completed += 1
                    item.status = "skipped_existing"
                    emit_progress(item.source_name, item.dest_path)
                    continue

                targets: list[tuple[str, str]] = []
                if need_primary:
                    targets.append((item.dest_path, item.dest_path + ".lightcard_part"))
                if need_backup:
                    targets.append((item.backup_path, item.backup_path + ".lightcard_part"))

                dest_label = (
                    f"{item.dest_path}  +  Backup"
                    if (need_primary and need_backup)
                    else targets[0][0]
                )

                copied_for_file = 0
                out_handles = []
                try:
                    for final_p, tmp_p in targets:
                        os.makedirs(os.path.dirname(final_p), exist_ok=True)
                        out_handles.append((final_p, tmp_p, open(tmp_p, "wb")))

                    if str(item.source_path).startswith("mtp://"):
                        from .mtp_device import parse_mtp_uri

                        dev_id, obj_id = parse_mtp_uri(item.source_path)
                        reader = _get_mtp_reader(dev_id)
                        for chunk in reader.iter_object_chunks(obj_id, CHUNK_SIZE):
                            if self._cancel_event.is_set():
                                break
                            while not self._pause_event.is_set():
                                emit_progress(
                                    item.source_name,
                                    dest_label,
                                    force=True,
                                    inst_speed_override=0.0,
                                )
                                self._pause_event.wait(0.25)
                                last_sample_time = time.perf_counter()
                                last_sample_bytes = bytes_copied
                                if self._cancel_event.is_set():
                                    break
                            if self._cancel_event.is_set():
                                break
                            for _, _, fh in out_handles:
                                fh.write(chunk)
                            n = len(chunk)
                            copied_for_file += n
                            bytes_copied += n
                            emit_progress(item.source_name, dest_label)
                    else:
                        with open(item.source_path, "rb") as src_f:
                            while True:
                                if self._cancel_event.is_set():
                                    break
                                if not self._pause_event.is_set():
                                    emit_progress(
                                        item.source_name,
                                        dest_label,
                                        force=True,
                                        inst_speed_override=0.0,
                                    )
                                    self._pause_event.wait(0.25)
                                    last_sample_time = time.perf_counter()
                                    last_sample_bytes = bytes_copied
                                    continue

                                chunk = src_f.read(CHUNK_SIZE)
                                if not chunk:
                                    break
                                for _, _, fh in out_handles:
                                    fh.write(chunk)
                                n = len(chunk)
                                copied_for_file += n
                                bytes_copied += n
                                emit_progress(item.source_name, dest_label)

                    for _, _, fh in out_handles:
                        fh.close()

                    if self._cancel_event.is_set():
                        for _, tmp_p, _ in out_handles:
                            try:
                                if os.path.exists(tmp_p):
                                    os.remove(tmp_p)
                            except OSError:
                                pass
                        bytes_copied = max(0, bytes_copied - copied_for_file)
                        item.status = "cancelled"
                        continue

                    for final_p, tmp_p, _ in out_handles:
                        os.replace(tmp_p, final_p)
                        try:
                            os.utime(final_p, (item.mtime, item.mtime))
                        except OSError:
                            pass

                    item.status = "copied"
                    files_completed += 1
                    emit_progress(item.source_name, dest_label)

                except Exception as exc:
                    for _, tmp_p, fh in out_handles:
                        try:
                            fh.close()
                        except Exception:
                            pass
                        try:
                            if os.path.exists(tmp_p):
                                os.remove(tmp_p)
                        except OSError:
                            pass
                    bytes_copied = max(0, bytes_copied - copied_for_file)
                    item.status = "error"
                    item.error = str(exc)

            emit_progress("Verificando arquivos no destino...", "", force=True)

            elapsed = max(0.001, time.perf_counter() - start_time)
            avg_speed = bytes_copied / elapsed

            verification = verify_transfer_items(self.full_plan)
            verification.update(
                {
                    "cancelled": self._cancel_event.is_set(),
                    "is_retry": is_retry,
                    "elapsed_seconds": round(elapsed, 2),
                    "avg_speed_bps": round(avg_speed, 1),
                    "peak_speed_bps": round(peak_speed_bps, 1),
                    "destination": self.last_options.destination if self.last_options else "",
                    "backup_destination": (
                        self.last_options.backup_destination if has_backup and self.last_options else ""
                    ),
                    "source_label": self.last_source_label,
                    "source_path": self.last_source_path,
                    "rename_enabled": bool(self.last_options and self.last_options.rename_enabled),
                    "rename_prefix": (
                        sanitize_filename_part(self.last_options.rename_prefix) or "Descarga"
                        if self.last_options
                        else ""
                    ),
                    "next_sequence_number": self.next_sequence_number,
                    "auto_eject": bool(self.last_options and self.last_options.auto_eject),
                }
            )
            self._on_complete(verification)
        finally:
            for _r in list(locals().get("mtp_readers", {}).values()):
                try:
                    _r.close()
                except Exception:
                    pass
            with self._lock:
                self._running = False
