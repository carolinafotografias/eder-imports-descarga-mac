"""Multi-card sequential import queue with automatic rename sequence prediction & cascading."""

from __future__ import annotations

import os
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable

from .copier import (
    TransferItem,
    TransferOptions,
    TransferRunner,
    build_transfer_plan,
    count_filtered_selection,
    find_highest_existing_sequence,
    sanitize_filename_part,
)
from .scanner import ScannedFile


def _norm_folder(path: str) -> str:
    if not path:
        return ""
    raw = path.strip()
    if raw.startswith("mtp://"):
        return raw.lower()
    return os.path.normcase(os.path.abspath(raw)).rstrip("\\/")


def _norm_prefix(prefix: str) -> str:
    return (sanitize_filename_part(prefix) or "Descarga").lower()


@dataclass
class QueueJob:
    id: str
    source_path: str
    source_label: str
    source_drive_id: str  # Windows drive letter "F:" or macOS volume "/Volumes/..."
    camera_model: str
    photographer: str
    files: list[ScannedFile]
    options: TransferOptions
    manual_start_number: bool = False

    # Computed counts & sequence predictions
    file_count: int = 0
    total_bytes: int = 0
    rename_group_count: int = 0
    predicted_start_number: int = 1
    predicted_end_number: int = 1
    predicted_range_label: str = ""

    # Runtime execution fields
    status: str = "pending"  # pending | running | done | error | skipped | cancelled
    progress_percent: float = 0.0
    current_speed_bps: float = 0.0
    files_completed: int = 0
    bytes_copied: int = 0
    verified_count: int = 0
    expected_count: int = 0
    missing_count: int = 0
    auto_ejected: bool = False
    auto_eject_message: str = ""
    report: dict[str, Any] | None = None
    full_plan: list[TransferItem] = field(default_factory=list)
    next_sequence_number: int = 1

    def to_summary_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "source_path": self.source_path,
            "source_label": self.source_label,
            "source_drive_id": self.source_drive_id,
            "camera_model": self.camera_model,
            "photographer": self.photographer,
            "destination": self.options.destination,
            "backup_enabled": self.options.backup_enabled,
            "backup_destination": self.options.backup_destination if self.options.backup_enabled else "",
            "auto_eject": self.options.auto_eject,
            "selected_extensions": list(self.options.selected_extensions),
            "rename_enabled": self.options.rename_enabled,
            "rename_prefix": sanitize_filename_part(self.options.rename_prefix) or "Descarga",
            "manual_start_number": self.manual_start_number,
            "file_count": self.file_count,
            "total_bytes": self.total_bytes,
            "rename_group_count": self.rename_group_count,
            "predicted_start_number": self.predicted_start_number,
            "predicted_end_number": self.predicted_end_number,
            "predicted_range_label": self.predicted_range_label,
            "status": self.status,
            "progress_percent": round(self.progress_percent, 1),
            "current_speed_bps": round(self.current_speed_bps, 1),
            "files_completed": self.files_completed,
            "bytes_copied": self.bytes_copied,
            "verified_count": self.verified_count,
            "expected_count": self.expected_count,
            "missing_count": self.missing_count,
            "auto_ejected": self.auto_ejected,
            "auto_eject_message": self.auto_eject_message,
            "matches": bool(self.report and self.report.get("matches", False)),
            "missing_items": list(self.report.get("missing_items", [])) if self.report else [],
        }


class ImportQueueManager:
    """Manages a sequential multi-card offload queue with live sequence cascading."""

    def __init__(
        self,
        get_state_fn: Callable[[], dict[str, Any]],
        get_disk_space_fn: Callable[[str], dict[str, Any]],
        eject_fn: Callable[[str], tuple[bool, str]],
        record_offload_fn: Callable[..., None],
        on_queue_updated: Callable[[dict[str, Any]], None],
        on_queue_progress: Callable[[dict[str, Any]], None],
        on_queue_complete: Callable[[dict[str, Any]], None],
    ) -> None:
        self._get_state = get_state_fn
        self._get_disk_space = get_disk_space_fn
        self._eject_fn = eject_fn
        self._record_offload = record_offload_fn
        self._on_queue_updated = on_queue_updated
        self._on_queue_progress = on_queue_progress
        self._on_queue_complete = on_queue_complete

        self._lock = threading.Lock()
        self.jobs: list[QueueJob] = []
        self._running = False
        self._paused = False
        self._cancel_all_event = threading.Event()
        self._skip_current_event = threading.Event()
        self._active_runner: TransferRunner | None = None
        self._active_job: QueueJob | None = None
        self._worker_thread: threading.Thread | None = None

    @property
    def is_running(self) -> bool:
        return self._running

    @property
    def is_paused(self) -> bool:
        return self._paused

    def _base_seq_for_key(self, norm_dest: str, raw_dest: str, raw_prefix: str) -> int:
        st = self._get_state() or {}
        last_dest = _norm_folder(str(st.get("last_destination", "") or ""))
        seqs = st.get("prefix_sequences") or {}
        pkey = _norm_prefix(raw_prefix)
        from_state = int(seqs.get(pkey, 1) or 1) if (norm_dest and norm_dest == last_dest) else 1
        from_disk = find_highest_existing_sequence(raw_dest, raw_prefix) + 1
        return max(1, from_state, from_disk)

    def suggest_start_number(self, destination: str, prefix: str) -> dict[str, Any]:
        """Suggest the next rename start number considering disk, session memory, and pending/running queue items."""
        raw_dest = (destination or "").strip()
        norm_dest = _norm_folder(raw_dest)
        clean_prefix = sanitize_filename_part(prefix) or "Descarga"
        pkey = clean_prefix.lower()

        base = self._base_seq_for_key(norm_dest, raw_dest, clean_prefix) if norm_dest else 1
        suggested = base
        reason = ""

        with self._lock:
            self._recalculate_locked()
            matched_job_idx = 0
            matched_job_end = 0
            for idx, job in enumerate(self.jobs, start=1):
                if job.status not in ("pending", "running"):
                    continue
                if not job.options.rename_enabled:
                    continue
                if _norm_folder(job.options.destination) == norm_dest and _norm_prefix(job.options.rename_prefix) == pkey:
                    nxt = job.predicted_end_number + 1
                    if nxt >= suggested:
                        suggested = nxt
                        matched_job_idx = idx
                        matched_job_end = job.predicted_end_number

        if matched_job_idx > 0:
            reason = (
                f"Continua após Cartão #{matched_job_idx} na fila "
                f"(termina em {str(matched_job_end).zfill(4)})"
            )
        elif suggested > 1:
            reason = f"Sequência sugerida a partir do último importado / pasta ({str(suggested).zfill(4)})"

        return {
            "suggested_start": suggested,
            "reason": reason,
            "prefix": clean_prefix,
        }

    def _recalculate_locked(self) -> None:
        """Recalculate predicted start/end sequence ranges across all active queue jobs."""
        running_next: dict[tuple[str, str], int] = {}

        for job in self.jobs:
            if not job.options.rename_enabled:
                job.predicted_start_number = 1
                job.predicted_end_number = 1
                job.predicted_range_label = ""
                continue

            norm_dest = _norm_folder(job.options.destination)
            clean_prefix = sanitize_filename_part(job.options.rename_prefix) or "Descarga"
            key = (norm_dest, clean_prefix.lower())

            if key not in running_next:
                running_next[key] = self._base_seq_for_key(norm_dest, job.options.destination, clean_prefix)

            if job.status in ("done", "error", "skipped", "cancelled"):
                # Completed job already advanced disk/state or recorded its real next_sequence_number
                if job.status == "done" and job.next_sequence_number > running_next[key]:
                    running_next[key] = job.next_sequence_number
                continue

            if job.status == "running":
                # Keep running job's locked range and advance running_next past it
                end_n = max(job.predicted_start_number, job.predicted_start_number + max(0, job.rename_group_count - 1))
                job.predicted_end_number = end_n
                running_next[key] = max(running_next[key], end_n + 1)
            else:
                if job.manual_start_number:
                    start_n = max(1, int(job.options.rename_start_number or 1))
                else:
                    start_n = running_next[key]
                job.predicted_start_number = start_n
                end_n = start_n + max(0, job.rename_group_count - 1)
                job.predicted_end_number = end_n
                running_next[key] = max(running_next[key], end_n + 1)

            if job.rename_group_count > 0:
                s_str = str(job.predicted_start_number).zfill(4)
                e_str = str(job.predicted_end_number).zfill(4)
                job.predicted_range_label = (
                    f"{clean_prefix}_{s_str}"
                    if job.predicted_start_number == job.predicted_end_number
                    else f"{clean_prefix}_{s_str} → {clean_prefix}_{e_str}"
                )
            else:
                job.predicted_range_label = ""

    def check_space(self) -> dict[str, Any]:
        """Aggregate required bytes per destination drive across all pending/running jobs."""
        with self._lock:
            active_jobs = [j for j in self.jobs if j.status in ("pending", "running")]

        drive_needs: dict[str, dict[str, Any]] = {}
        total_files = 0
        total_bytes = 0

        for job in active_jobs:
            remaining_bytes = max(0, job.total_bytes - job.bytes_copied) if job.status == "running" else job.total_bytes
            total_files += job.file_count
            total_bytes += job.total_bytes

            ds_p = self._get_disk_space(job.options.destination)
            if ds_p.get("valid"):
                dkey = str(ds_p.get("drive", job.options.destination)).upper()
                entry = drive_needs.setdefault(
                    dkey,
                    {
                        "drive": ds_p.get("drive", dkey),
                        "needed_bytes": 0,
                        "free_bytes": int(ds_p.get("free_bytes", 0)),
                        "ok": True,
                    },
                )
                entry["needed_bytes"] += remaining_bytes

            if job.options.backup_enabled and job.options.backup_destination:
                ds_b = self._get_disk_space(job.options.backup_destination)
                if ds_b.get("valid"):
                    bkey = str(ds_b.get("drive", job.options.backup_destination)).upper()
                    entry = drive_needs.setdefault(
                        bkey,
                        {
                            "drive": ds_b.get("drive", bkey),
                            "needed_bytes": 0,
                            "free_bytes": int(ds_b.get("free_bytes", 0)),
                            "ok": True,
                        },
                    )
                    entry["needed_bytes"] += remaining_bytes

        drives_list = []
        all_ok = True
        for info in drive_needs.values():
            info["ok"] = info["free_bytes"] >= info["needed_bytes"]
            if not info["ok"]:
                all_ok = False
            drives_list.append(info)

        return {
            "all_ok": all_ok,
            "total_files": total_files,
            "total_bytes": total_bytes,
            "drives": drives_list,
        }

    def get_snapshot(self) -> dict[str, Any]:
        with self._lock:
            self._recalculate_locked()
            jobs_out = [j.to_summary_dict() for j in self.jobs]
            pending_count = sum(1 for j in self.jobs if j.status == "pending")
            running_flag = self._running
            paused_flag = self._paused

        space = self.check_space()
        return {
            "running": running_flag,
            "paused": paused_flag,
            "pending_count": pending_count,
            "total_count": len(jobs_out),
            "jobs": jobs_out,
            "space": space,
        }

    def add_job(
        self,
        source_path: str,
        source_label: str,
        source_drive_id: str,
        camera_model: str,
        photographer: str,
        files: list[ScannedFile],
        options: TransferOptions,
        manual_start_number: bool = False,
    ) -> dict[str, Any]:
        file_count, total_bytes, group_count = count_filtered_selection(files, options)
        if file_count <= 0:
            return {"ok": False, "error": "Nenhum arquivo correspondente aos filtros selecionados."}

        norm_src = _norm_folder(source_path)
        norm_dst = _norm_folder(options.destination)
        norm_exts = tuple(sorted(e.upper() for e in options.selected_extensions))
        norm_dates = (
            options.date_from or "",
            options.date_to or "",
            tuple(sorted(options.selected_dates or [])),
        )
        with self._lock:
            for existing in self.jobs:
                if existing.status in ("pending", "running") and _norm_folder(existing.source_path) == norm_src:
                    ex_dst = _norm_folder(existing.options.destination)
                    ex_exts = tuple(sorted(e.upper() for e in existing.options.selected_extensions))
                    ex_dates = (
                        existing.options.date_from or "",
                        existing.options.date_to or "",
                        tuple(sorted(existing.options.selected_dates or [])),
                    )
                    if ex_dst == norm_dst and ex_exts == norm_exts and ex_dates == norm_dates:
                        return {
                            "ok": False,
                            "error": f"{source_label} já está na fila com o mesmo destino e filtros.",
                        }

            # If queue already finished previously, clean finished items before starting a fresh queue
            if not self._running and all(j.status != "pending" for j in self.jobs):
                self.jobs.clear()

            job = QueueJob(
                id=uuid.uuid4().hex[:8],
                source_path=source_path,
                source_label=source_label,
                source_drive_id=source_drive_id,
                camera_model=camera_model,
                photographer=photographer,
                files=list(files),
                options=options,
                manual_start_number=manual_start_number,
                file_count=file_count,
                total_bytes=total_bytes,
                rename_group_count=group_count,
                expected_count=file_count,
            )
            self.jobs.append(job)
            self._recalculate_locked()
            job_dict = job.to_summary_dict()

        snap = self.get_snapshot()
        self._on_queue_updated(snap)
        return {"ok": True, "job": job_dict, "queue": snap}

    def remove_job(self, job_id: str) -> dict[str, Any]:
        with self._lock:
            target = next((j for j in self.jobs if j.id == job_id), None)
            if not target:
                return {"ok": False, "error": "Item não encontrado na fila."}
            if target.status == "running":
                return {"ok": False, "error": "Não é possível remover o cartão em execução. Use 'Pular este cartão'."}
            self.jobs = [j for j in self.jobs if j.id != job_id]
            self._recalculate_locked()

        snap = self.get_snapshot()
        self._on_queue_updated(snap)
        return {"ok": True, "queue": snap}

    def move_job(self, job_id: str, direction: int) -> dict[str, Any]:
        """Move a pending job up (-1) or down (+1) in the queue and cascade sequence numbers."""
        with self._lock:
            idx = next((i for i, j in enumerate(self.jobs) if j.id == job_id), -1)
            if idx < 0:
                return {"ok": False, "error": "Item não encontrado na fila."}
            if self.jobs[idx].status != "pending":
                return {"ok": False, "error": "Só é possível reordenar cartões aguardando na fila."}
            new_idx = idx + (-1 if direction < 0 else 1)
            if new_idx < 0 or new_idx >= len(self.jobs):
                return {"ok": False, "error": "Item já está no limite da fila."}
            if self.jobs[new_idx].status != "pending":
                return {"ok": False, "error": "Não é possível mover acima de um cartão já iniciado."}
            self.jobs[idx], self.jobs[new_idx] = self.jobs[new_idx], self.jobs[idx]
            self._recalculate_locked()

        snap = self.get_snapshot()
        self._on_queue_updated(snap)
        return {"ok": True, "queue": snap}

    def clear_queue(self) -> dict[str, Any]:
        with self._lock:
            if self._running:
                return {"ok": False, "error": "Cancele a fila em andamento antes de limpar."}
            self.jobs.clear()
        snap = self.get_snapshot()
        self._on_queue_updated(snap)
        return {"ok": True, "queue": snap}

    def start_queue(self) -> dict[str, Any]:
        with self._lock:
            if self._running:
                return {"ok": False, "error": "A fila já está em andamento."}
            pending = [j for j in self.jobs if j.status == "pending"]
            if not pending:
                return {"ok": False, "error": "Adicione pelo menos um cartão à fila antes de iniciar."}

        space = self.check_space()
        if not space["all_ok"]:
            bad = [d["drive"] for d in space["drives"] if not d["ok"]]
            return {
                "ok": False,
                "error": f"Espaço insuficiente para toda a fila em: {', '.join(bad)}.",
            }

        with self._lock:
            self._running = True
            self._paused = False
            self._cancel_all_event.clear()
            self._skip_current_event.clear()

        self._worker_thread = threading.Thread(
            target=self._run_queue_worker,
            daemon=True,
            name="EderImportsQueue",
        )
        self._worker_thread.start()
        return {"ok": True, "queue": self.get_snapshot()}

    def pause(self) -> None:
        self._paused = True
        if self._active_runner:
            self._active_runner.pause()

    def resume(self) -> None:
        self._paused = False
        if self._active_runner:
            self._active_runner.resume()

    def skip_current(self) -> None:
        self._skip_current_event.set()
        if self._active_runner:
            self._active_runner.cancel()

    def cancel_all(self) -> None:
        self._cancel_all_event.set()
        self._paused = False
        if self._active_runner:
            self._active_runner.cancel()

    def retry_missing(self) -> dict[str, Any]:
        """Re-run ONLY missing/divergent files across any jobs in the finished queue."""
        with self._lock:
            if self._running:
                return {"ok": False, "error": "Já existe uma fila em andamento."}
            failed_jobs = [j for j in self.jobs if j.full_plan and j.missing_count > 0]
            if not failed_jobs:
                return {"ok": False, "error": "Não há arquivos faltantes pendentes na fila."}
            self._running = True
            self._paused = False
            self._cancel_all_event.clear()
            self._skip_current_event.clear()

        self._worker_thread = threading.Thread(
            target=self._run_retry_worker,
            args=(failed_jobs,),
            daemon=True,
            name="EderImportsQueueRetry",
        )
        self._worker_thread.start()
        return {"ok": True, "jobs_count": len(failed_jobs)}

    def _emit_queue_progress_snapshot(
        self,
        job: QueueJob,
        job_index: int,
        total_jobs: int,
        card_progress: dict[str, Any],
        queue_start_time: float,
    ) -> None:
        with self._lock:
            total_q_bytes = sum(j.total_bytes for j in self.jobs if j.status != "skipped")
            done_q_bytes = 0
            for j in self.jobs:
                if j.status == "done":
                    done_q_bytes += j.total_bytes
                elif j.id == job.id:
                    done_q_bytes += int(card_progress.get("bytes_copied", 0))
            jobs_summary = [j.to_summary_dict() for j in self.jobs]

        q_pct = (done_q_bytes / total_q_bytes * 100.0) if total_q_bytes > 0 else 100.0
        elapsed_q = max(0.001, time.perf_counter() - queue_start_time)
        avg_q_speed = done_q_bytes / elapsed_q
        cur_speed = float(card_progress.get("speed_bps", 0.0) or 0.0)
        est_speed = cur_speed if cur_speed > 1024 else avg_q_speed
        rem_q_bytes = max(0, total_q_bytes - done_q_bytes)
        q_eta = (rem_q_bytes / est_speed) if (est_speed > 1024 and not self._paused) else -1.0

        payload = dict(card_progress)
        payload.update(
            {
                "queue_mode": True,
                "job_id": job.id,
                "job_source_label": job.source_label,
                "job_destination": job.options.destination,
                "job_backup_destination": job.options.backup_destination if job.options.backup_enabled else "",
                "queue_index": job_index,
                "queue_total": total_jobs,
                "queue_percent": round(min(100.0, q_pct), 1),
                "queue_bytes_done": done_q_bytes,
                "queue_bytes_total": total_q_bytes,
                "queue_eta_seconds": round(q_eta, 1),
                "queue_jobs": jobs_summary,
            }
        )
        self._on_queue_progress(payload)

    def _run_queue_worker(self) -> None:
        queue_start = time.perf_counter()
        real_next_seq_by_key: dict[tuple[str, str], int] = {}

        try:
            while not self._cancel_all_event.is_set():
                with self._lock:
                    self._recalculate_locked()
                    next_job = next((j for j in self.jobs if j.status == "pending"), None)
                    if next_job is None:
                        break
                    next_job.status = "running"
                    self._active_job = next_job
                    job_index = self.jobs.index(next_job) + 1
                    total_jobs = len(self.jobs)

                self._skip_current_event.clear()

                # Compute guaranteed non-colliding start sequence right before copy
                opts = next_job.options
                if opts.rename_enabled:
                    norm_dest = _norm_folder(opts.destination)
                    clean_prefix = sanitize_filename_part(opts.rename_prefix) or "Descarga"
                    key = (norm_dest, clean_prefix.lower())
                    disk_next = find_highest_existing_sequence(opts.destination, clean_prefix) + 1
                    prev_real = real_next_seq_by_key.get(key, 1)
                    if next_job.manual_start_number:
                        eff_start = max(1, int(opts.rename_start_number or 1))
                    else:
                        eff_start = max(next_job.predicted_start_number, prev_real, disk_next)

                    opts = TransferOptions(
                        destination=opts.destination,
                        selected_extensions=list(opts.selected_extensions),
                        backup_enabled=opts.backup_enabled,
                        backup_destination=opts.backup_destination,
                        auto_eject=opts.auto_eject,
                        rename_enabled=True,
                        rename_prefix=clean_prefix,
                        rename_start_number=eff_start,
                        rename_padding=4,
                        date_from=opts.date_from,
                        date_to=opts.date_to,
                        selected_dates=list(opts.selected_dates) if opts.selected_dates else None,
                    )
                    with self._lock:
                        next_job.predicted_start_number = eff_start
                        next_job.predicted_end_number = eff_start + max(0, next_job.rename_group_count - 1)
                        self._recalculate_locked()

                items, next_seq = build_transfer_plan(next_job.files, opts)
                next_job.full_plan = items
                next_job.next_sequence_number = next_seq
                next_job.expected_count = len(items)

                done_evt = threading.Event()
                holder: dict[str, Any] = {}

                def on_prog(data: dict[str, Any], _job=next_job, _idx=job_index) -> None:
                    _job.progress_percent = float(data.get("percent", 0.0) or 0.0)
                    _job.current_speed_bps = float(data.get("speed_bps", 0.0) or 0.0)
                    _job.files_completed = int(data.get("files_completed", 0) or 0)
                    _job.bytes_copied = int(data.get("bytes_copied", 0) or 0)
                    with self._lock:
                        tot = len(self.jobs)
                    self._emit_queue_progress_snapshot(_job, _idx, tot, data, queue_start)

                def on_comp(rep: dict[str, Any]) -> None:
                    holder["report"] = rep
                    done_evt.set()

                runner = TransferRunner(on_progress=on_prog, on_complete=on_comp)
                self._active_runner = runner
                if self._paused:
                    runner.pause()

                runner.start_transfer(
                    items=items,
                    options=opts,
                    next_seq=next_seq,
                    source_label=next_job.source_label,
                    source_path=next_job.source_path,
                    is_retry=False,
                )
                done_evt.wait()
                self._active_runner = None

                rep = holder.get("report", {})
                matches = bool(rep.get("matches", False))
                was_skipped = self._skip_current_event.is_set() and not self._cancel_all_event.is_set()
                was_cancelled = self._cancel_all_event.is_set()

                next_job.report = rep
                next_job.verified_count = int(rep.get("verified_count", 0) or 0)
                next_job.expected_count = int(rep.get("expected_count", len(items)) or 0)
                next_job.missing_count = int(rep.get("missing_count", 0) or 0)

                next_job.current_speed_bps = 0.0
                if was_skipped:
                    next_job.status = "skipped"
                elif was_cancelled:
                    next_job.status = "cancelled"
                elif matches:
                    next_job.status = "done"
                    next_job.progress_percent = 100.0
                    next_job.bytes_copied = next_job.total_bytes
                else:
                    next_job.status = "error"

                # Update sequence tracker & persistent state
                if opts.rename_enabled and matches and not was_skipped and not was_cancelled:
                    norm_dest = _norm_folder(opts.destination)
                    clean_prefix = sanitize_filename_part(opts.rename_prefix) or "Descarga"
                    real_next_seq_by_key[(norm_dest, clean_prefix.lower())] = next_seq

                self._record_offload(
                    source_label=next_job.source_label,
                    source_path=next_job.source_path,
                    destination=opts.destination,
                    backup_destination=opts.backup_destination if opts.backup_enabled else "",
                    copied_count=next_job.verified_count,
                    expected_count=next_job.expected_count,
                    total_bytes=int(rep.get("total_bytes_verified", 0) or 0),
                    verified=matches,
                    rename_prefix=opts.rename_prefix if opts.rename_enabled else "",
                    next_sequence_number=next_seq if (matches and opts.rename_enabled) else None,
                )

                # Per-card Auto-eject ONLY when 100% verified!
                if matches and not was_skipped and not was_cancelled and opts.auto_eject and next_job.source_drive_id:
                    ok, msg = self._eject_fn(next_job.source_drive_id)
                    next_job.auto_ejected = ok
                    next_job.auto_eject_message = msg

                with self._lock:
                    self._active_job = None
                    self._recalculate_locked()

            # Mark remaining pending jobs as cancelled if user cancelled entire queue
            if self._cancel_all_event.is_set():
                with self._lock:
                    for j in self.jobs:
                        if j.status == "pending":
                            j.status = "cancelled"

            self._finalize_and_emit_complete(queue_start, cancelled=self._cancel_all_event.is_set())
        finally:
            with self._lock:
                self._running = False
                self._paused = False
                self._active_runner = None
                self._active_job = None

    def _run_retry_worker(self, failed_jobs: list[QueueJob]) -> None:
        queue_start = time.perf_counter()
        try:
            for idx, job in enumerate(failed_jobs, start=1):
                if self._cancel_all_event.is_set():
                    break
                job.status = "running"
                self._active_job = job

                done_evt = threading.Event()
                holder: dict[str, Any] = {}

                def on_prog(data: dict[str, Any], _job=job, _idx=idx, _tot=len(failed_jobs)) -> None:
                    _job.progress_percent = float(data.get("percent", 0.0) or 0.0)
                    self._emit_queue_progress_snapshot(_job, _idx, _tot, data, queue_start)

                def on_comp(rep: dict[str, Any]) -> None:
                    holder["report"] = rep
                    done_evt.set()

                runner = TransferRunner(on_progress=on_prog, on_complete=on_comp)
                runner.full_plan = job.full_plan
                runner.next_sequence_number = job.next_sequence_number
                runner.last_options = job.options
                runner.last_source_label = job.source_label
                runner.last_source_path = job.source_path
                self._active_runner = runner

                ok, _ = runner.retry_missing()
                if ok:
                    done_evt.wait()
                self._active_runner = None

                rep = holder.get("report", job.report or {})
                matches = bool(rep.get("matches", False))
                job.report = rep
                job.verified_count = int(rep.get("verified_count", 0) or 0)
                job.missing_count = int(rep.get("missing_count", 0) or 0)
                job.status = "done" if matches else "error"
                if matches and job.options.auto_eject and job.source_drive_id and not job.auto_ejected:
                    ok_e, msg_e = self._eject_fn(job.source_drive_id)
                    job.auto_ejected = ok_e
                    job.auto_eject_message = msg_e

            self._finalize_and_emit_complete(queue_start, cancelled=self._cancel_all_event.is_set())
        finally:
            with self._lock:
                self._running = False
                self._paused = False
                self._active_runner = None
                self._active_job = None

    def _finalize_and_emit_complete(self, queue_start: float, cancelled: bool) -> None:
        raw_elapsed = max(0.001, time.perf_counter() - queue_start)
        elapsed = round(raw_elapsed, 2)
        with self._lock:
            jobs_out = [j.to_summary_dict() for j in self.jobs]
            total_expected = sum(j.expected_count for j in self.jobs if j.status != "skipped")
            total_verified = sum(j.verified_count for j in self.jobs if j.status != "skipped")
            total_missing = sum(j.missing_count for j in self.jobs if j.status != "skipped")
            total_bytes_verified = sum(
                int((j.report or {}).get("total_bytes_verified", 0) or 0)
                for j in self.jobs
                if j.status != "skipped"
            )
            total_bytes_expected = sum(
                j.total_bytes for j in self.jobs if j.status != "skipped"
            )
            all_ok = (
                not cancelled
                and len(jobs_out) > 0
                and all(j["status"] in ("done", "skipped") for j in jobs_out)
                and total_missing == 0
            )

        summary = {
            "cancelled": cancelled,
            "all_ok": all_ok,
            "elapsed_seconds": elapsed,
            "avg_speed_bps": round(total_bytes_verified / raw_elapsed, 1),
            "total_jobs": len(jobs_out),
            "done_jobs": sum(1 for j in jobs_out if j["status"] == "done"),
            "expected_count": total_expected,
            "verified_count": total_verified,
            "missing_count": total_missing,
            "total_bytes_expected": total_bytes_expected,
            "total_bytes_verified": total_bytes_verified,
            "jobs": jobs_out,
        }
        self._on_queue_complete(summary)
