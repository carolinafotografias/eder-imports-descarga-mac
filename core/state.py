"""Persistent macOS application state stored in ~/Library/Application Support/EderImportsDescarga."""

from __future__ import annotations

import json
import os
from datetime import datetime
from pathlib import Path
from typing import Any

from .copier import sanitize_filename_part


def folder_name_as_prefix(path: str) -> str:
    """Derive a clean underscore-only rename prefix from the destination folder name."""
    raw = str(path or "").strip().rstrip("\\/")
    if not raw:
        return "Descarga"
    name = Path(raw).name
    if not name or name.endswith(":"):
        return "Descarga"
    return sanitize_filename_part(name) or "Descarga"


def get_config_dir() -> Path:
    cfg_dir = Path.home() / "Library" / "Application Support" / "EderImportsDescarga"
    cfg_dir.mkdir(parents=True, exist_ok=True)
    return cfg_dir


DEFAULT_STATE: dict[str, Any] = {
    "last_destination": "",
    "recent_destinations": [],
    "backup_enabled": False,
    "backup_destination": "",
    "auto_eject": False,
    "rename_enabled": False,
    "rename_prefix": "Descarga",
    "rename_start_number": 1,
    "prefix_sequences": {},
    "voice_enabled": True,
    "selected_extensions": [],
    "session_card_count": 0,
    "history": [],
}


class StateManager:
    def __init__(self, state_path: Path | None = None) -> None:
        self.path = state_path or (get_config_dir() / "state.json")
        self.data: dict[str, Any] = dict(DEFAULT_STATE)
        self.load()

    def load(self) -> dict[str, Any]:
        if self.path.exists():
            try:
                raw = json.loads(self.path.read_text(encoding="utf-8"))
                merged = dict(DEFAULT_STATE)
                merged.update(raw)
                if not isinstance(merged.get("prefix_sequences"), dict):
                    merged["prefix_sequences"] = {}
                self.data = merged
            except Exception:
                self.data = dict(DEFAULT_STATE)
        return self.data

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(
            json.dumps(self.data, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        os.replace(tmp, self.path)

    def reset_rename_sequence(self) -> None:
        self.data["rename_start_number"] = 1
        self.data["prefix_sequences"] = {}
        last_dest = str(self.data.get("last_destination", "") or "").strip()
        self.data["rename_prefix"] = folder_name_as_prefix(last_dest) if last_dest else "Descarga"
        self.save()

    def update(self, **kwargs: Any) -> dict[str, Any]:
        prev_dest = str(self.data.get("last_destination", "") or "").strip()
        for key, value in kwargs.items():
            if key in DEFAULT_STATE:
                self.data[key] = value
        if "last_destination" in kwargs and kwargs["last_destination"]:
            dest = str(kwargs["last_destination"]).strip()
            if dest != prev_dest:
                self.data["rename_start_number"] = 1
                self.data["prefix_sequences"] = {}
                self.data["rename_prefix"] = folder_name_as_prefix(dest)
            recents: list[str] = [
                p for p in self.data.get("recent_destinations", []) if p != dest
            ]
            recents.insert(0, dest)
            self.data["recent_destinations"] = recents[:8]
        self.save()
        return self.data

    def record_offload(
        self,
        source_label: str,
        source_path: str,
        destination: str,
        copied_count: int,
        expected_count: int,
        total_bytes: int,
        verified: bool,
        backup_destination: str = "",
        rename_prefix: str = "",
        next_sequence_number: int | None = None,
    ) -> None:
        entry = {
            "timestamp": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "source_label": source_label,
            "source_path": source_path,
            "destination": destination,
            "backup_destination": backup_destination,
            "copied_count": copied_count,
            "expected_count": expected_count,
            "total_bytes": total_bytes,
            "verified": verified,
        }
        history: list[dict[str, Any]] = list(self.data.get("history", []))
        history.insert(0, entry)
        self.data["history"] = history[:25]
        self.data["session_card_count"] = int(self.data.get("session_card_count", 0)) + 1

        if next_sequence_number is not None and rename_prefix:
            key = rename_prefix.strip().lower()
            if key:
                seqs = dict(self.data.get("prefix_sequences") or {})
                seqs[key] = int(next_sequence_number)
                self.data["prefix_sequences"] = seqs
                self.data["rename_start_number"] = int(next_sequence_number)

        if destination:
            self.data["last_destination"] = destination
        if backup_destination:
            self.data["backup_destination"] = backup_destination
        self.save()
