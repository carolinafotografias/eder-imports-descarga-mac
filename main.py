"""Eder Imports — Descarga de Cartão de Memória (macOS Edition — Python + WebKit)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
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
from core.scanner import ScanResult, scan_source, summarize_files_by_filter
from core.state import StateManager, get_config_dir
from core.voice import VoiceManager

if getattr(sys, "frozen", False):
    APP_DIR = Path(getattr(sys, "_MEIPASS", Path(sys.executable).resolve().parent))
    # Inside macOS .app bundle: Contents/Resources or Contents/Frameworks
    RESOURCES_DIR = Path(sys.executable).resolve().parents[1] / "Resources"
else:
    APP_DIR = Path(__file__).resolve().parent
    RESOURCES_DIR = APP_DIR

UI_INDEX = (RESOURCES_DIR / "ui" / "index.html") if (RESOURCES_DIR / "ui" / "index.html").exists() else (APP_DIR / "ui" / "index.html")
SOUNDS_DIR = (RESOURCES_DIR / "sounds") if (RESOURCES_DIR / "sounds").exists() else (APP_DIR / "sounds")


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
        self.drive_monitor = DriveMonitor(on_change=self._handle_drives_changed, interval=1.5)

    def attach_window(self, window: webview.Window) -> None:
        self.window = window
        self.drive_monitor.start()

    def shutdown(self) -> None:
        self.drive_monitor.stop()
        if self.runner.is_running:
            self.runner.cancel()
        self.state.reset_rename_sequence()

    def _emit_js(self, fn_name: str, payload: dict[str, Any]) -> None:
        if not self.window:
            return
        try:
            encoded = json.dumps(payload, ensure_ascii=False)
            self.window.evaluate_js(f"window.{fn_name} && window.{fn_name}({encoded})")
        except Exception:
            pass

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

        # Auto-eject removable volume ONLY when 100% verified
        report["auto_ejected"] = False
        report["auto_eject_message"] = ""
        if matches and not cancelled and report.get("auto_eject") and self.active_volume_path:
            ok, msg = eject_drive(self.active_volume_path)
            report["auto_ejected"] = ok
            report["auto_eject_message"] = msg
            if ok:
                self.active_volume_path = ""

        self._emit_js("onTransferComplete", report)

    # ---------- Methods callable from JS ----------

    def get_initial_state(self) -> dict[str, Any]:
        self.state.load()
        self.state.reset_rename_sequence()
        drives = list_drives(include_fixed=True)
        return {
            "version": f"{APP_VERSION} (macOS)",
            "state": self.state.data,
            "drives": [d.to_dict() for d in drives],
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

    def start_transfer(self, config: dict[str, Any]) -> dict[str, Any]:
        if self.runner.is_running:
            return {"ok": False, "error": "Já existe uma transferência em andamento."}
        if not self.current_scan:
            return {"ok": False, "error": "Nenhuma origem escaneada."}

        dest = str(config.get("destination", "")).strip()
        if not dest:
            return {"ok": False, "error": "Escolha uma pasta de destino."}

        backup_enabled = bool(config.get("backup_enabled", False))
        backup_dest = str(config.get("backup_destination", "") or "").strip()
        if backup_enabled:
            if not backup_dest:
                return {"ok": False, "error": "Escolha a pasta de backup ou desmarque a opção de backup."}
            if os.path.abspath(dest) == os.path.abspath(backup_dest):
                return {"ok": False, "error": "A pasta de backup precisa ser diferente da pasta principal."}

        exts = list(config.get("selected_extensions", []))
        if not exts:
            return {"ok": False, "error": "Marque pelo menos um tipo de arquivo."}

        raw_sel_dates = config.get("selected_dates")
        selected_dates = [str(d) for d in raw_sel_dates] if raw_sel_dates else None

        prefix = sanitize_filename_part(str(config.get("rename_prefix", "Descarga"))) or "Descarga"
        options = TransferOptions(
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
        )

        items, next_seq = build_transfer_plan(self.current_scan.files, options)
        if not items:
            return {"ok": False, "error": "Nenhum arquivo correspondente aos filtros selecionados."}

        needed = sum(i.expected_size for i in items)
        ds_primary = get_disk_space(dest)
        ds_backup = get_disk_space(backup_dest) if backup_enabled else None

        same_vol = bool(
            backup_enabled
            and ds_primary.get("valid")
            and ds_backup
            and ds_backup.get("valid")
            and ds_primary.get("drive") == ds_backup.get("drive")
        )
        required = needed * 2 if same_vol else needed

        if ds_primary.get("valid") and ds_primary.get("free_bytes", 0) < required:
            return {"ok": False, "error": "Não há espaço suficiente no volume de destino."}
        if backup_enabled and ds_backup and ds_backup.get("valid") and ds_backup.get("free_bytes", 0) < required:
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


def main() -> None:
    if not UI_INDEX.exists():
        print(f"Erro: arquivo de interface não encontrado em {UI_INDEX}", file=sys.stderr)
        sys.exit(1)

    api = EderImportsMacAPI()
    window = webview.create_window(
        title=f"Eder Imports — Descarga (macOS v{APP_VERSION})",
        url=UI_INDEX.as_uri(),
        js_api=api,
        width=1260,
        height=810,
        min_size=(980, 650),
        background_color="#161619",
    )

    def on_loaded() -> None:
        api.attach_window(window)

    def on_closing() -> None:
        api.shutdown()

    window.events.loaded += on_loaded
    window.events.closing += on_closing

    webview.start(debug=False)


if __name__ == "__main__":
    main()
