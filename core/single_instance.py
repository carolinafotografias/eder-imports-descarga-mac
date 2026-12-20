"""macOS single-instance guard (fcntl file lock + bring existing app to foreground)."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

from .state import get_config_dir


class SingleInstanceGuard:
    """Process-wide advisory file lock released automatically by the OS kernel on exit/crash."""

    def __init__(self, lock_filename: str = "instance.lock", app_name: str = "Eder Imports - Descarga") -> None:
        self.lock_path = get_config_dir() / lock_filename
        self.app_name = app_name
        self._fd: int | None = None

    def acquire(self) -> bool:
        if sys.platform == "win32":
            return True
        try:
            import fcntl

            self.lock_path.parent.mkdir(parents=True, exist_ok=True)
            fd = os.open(str(self.lock_path), os.O_CREAT | os.O_RDWR, 0o600)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                os.close(fd)
                self.focus_existing_window()
                return False
            os.ftruncate(fd, 0)
            os.write(fd, f"{os.getpid()}\n".encode("ascii"))
            self._fd = fd
            return True
        except Exception:
            return True

    def focus_existing_window(self) -> bool:
        if sys.platform != "darwin":
            return False
        try:
            subprocess.Popen(
                ["osascript", "-e", f'tell application "{self.app_name}" to activate'],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            return True
        except Exception:
            return False

    def release(self) -> None:
        if self._fd is not None:
            try:
                import fcntl

                fcntl.flock(self._fd, fcntl.LOCK_UN)
            except Exception:
                pass
            try:
                os.close(self._fd)
            except Exception:
                pass
            self._fd = None
