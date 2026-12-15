"""Zero-dependency automatic update checker & 1-click installer downloader (Windows & macOS)."""

from __future__ import annotations

import json
import os
import platform
import re
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable

DEFAULT_PAGE_URL = "https://www.carolinafotografias.com.br/descarga"

# Primary manifest on public GitHub repo (instant updates on every release) + Netlify fallback
MANIFEST_URLS: tuple[str, ...] = (
    "https://raw.githubusercontent.com/carolinafotografias/eder-imports-descarga-mac/main/version.json",
    "https://descarga-cartao-eder-imports.netlify.app/version.json",
)

_VER_NUMS_RE = re.compile(r"\d+")


def parse_version(ver: str) -> tuple[int, ...]:
    """Extract numeric version tuple, e.g. 'v1.6.0 (macOS)' -> (1, 6, 0)."""
    nums = [int(x) for x in _VER_NUMS_RE.findall(str(ver or ""))]
    if not nums:
        return (0, 0, 0)
    while len(nums) < 3:
        nums.append(0)
    return tuple(nums[:3])


def is_newer_version(remote_ver: str, current_ver: str) -> bool:
    return parse_version(remote_ver) > parse_version(current_ver)


def _select_platform_download(manifest: dict[str, Any]) -> tuple[str, str]:
    """Return (download_url, filename) matching current OS & CPU architecture."""
    if sys.platform == "darwin":
        arch = platform.machine().lower()
        if "arm" in arch or "aarch64" in arch:
            url = str(manifest.get("mac_arm64_url") or "")
            fname = str(manifest.get("mac_arm64_filename") or Path(url).name or "EderImports_Descarga_Mac_arm64.dmg")
            return url, fname
        url = str(manifest.get("mac_x86_64_url") or manifest.get("mac_arm64_url") or "")
        fname = str(manifest.get("mac_x86_64_filename") or Path(url).name or "EderImports_Descarga_Mac_x86_64.dmg")
        return url, fname

    url = str(manifest.get("windows_url") or "")
    fname = str(manifest.get("windows_filename") or Path(url).name or "EderImports_Descarga_Setup.exe")
    return url, fname


def check_for_updates(
    current_version: str,
    manifest_urls: tuple[str, ...] | list[str] = MANIFEST_URLS,
    timeout: float = 5.5,
) -> dict[str, Any]:
    """Fetch remote version.json silently and compare against `current_version`."""
    last_err = ""
    manifest: dict[str, Any] | None = None
    stamp = int(time.time())

    for base_url in manifest_urls:
        sep = "&" if "?" in base_url else "?"
        url = f"{base_url}{sep}t={stamp}"
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": f"EderImportsDescarga/{current_version}",
                "Cache-Control": "no-cache",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                if resp.status == 200:
                    raw = resp.read().decode("utf-8")
                    data = json.loads(raw)
                    if isinstance(data, dict) and data.get("version"):
                        manifest = data
                        break
        except Exception as exc:
            last_err = str(exc)
            continue

    if manifest is None:
        return {
            "ok": False,
            "offline": True,
            "has_update": False,
            "current_version": current_version,
            "latest_version": current_version,
            "error": "Sem conexão com a internet para verificar atualizações.",
            "detail": last_err,
        }

    latest_ver = str(manifest.get("version", "")).strip()
    has_upd = is_newer_version(latest_ver, current_version)
    dl_url, dl_name = _select_platform_download(manifest)
    notes = manifest.get("notes")
    if isinstance(notes, str):
        notes_list = [notes] if notes.strip() else []
    elif isinstance(notes, list):
        notes_list = [str(x).strip() for x in notes if str(x).strip()]
    else:
        notes_list = []

    return {
        "ok": True,
        "offline": False,
        "has_update": has_upd,
        "current_version": current_version,
        "latest_version": latest_ver,
        "release_notes": notes_list,
        "download_url": dl_url,
        "download_filename": dl_name,
        "page_url": str(manifest.get("page_url") or DEFAULT_PAGE_URL),
    }


class UpdateDownloader:
    """Streams an update installer in background with live progress and launches it automatically."""

    def __init__(
        self,
        on_progress: Callable[[dict[str, Any]], None],
        on_done: Callable[[dict[str, Any]], None],
        on_request_close: Callable[[], None] | None = None,
    ) -> None:
        self._on_progress = on_progress
        self._on_done = on_done
        self._on_request_close = on_request_close
        self._lock = threading.Lock()
        self._running = False
        self._cancel = threading.Event()

    @property
    def is_running(self) -> bool:
        return self._running

    def cancel(self) -> None:
        self._cancel.set()

    def start_download(
        self,
        download_url: str,
        filename: str,
        auto_launch: bool = True,
        min_bytes: int = 512 * 1024,
    ) -> dict[str, Any]:
        if not download_url or not download_url.startswith(("https://", "http://")):
            return {"ok": False, "error": "Link de download inválido."}
        with self._lock:
            if self._running:
                return {"ok": False, "error": "Já existe um download de atualização em andamento."}
            self._running = True
            self._cancel.clear()

        t = threading.Thread(
            target=self._worker,
            args=(download_url, filename, auto_launch, min_bytes),
            daemon=True,
            name="EderImportsUpdater",
        )
        t.start()
        return {"ok": True}

    def _worker(self, download_url: str, filename: str, auto_launch: bool, min_bytes: int) -> None:
        safe_name = os.path.basename(filename or "EderImports_Descarga_Update.exe")
        dest_dir = Path(tempfile.gettempdir()) / "EderImportsDescarga_Update"
        dest_dir.mkdir(parents=True, exist_ok=True)
        final_path = dest_dir / safe_name
        tmp_path = final_path.with_suffix(final_path.suffix + ".part")

        try:
            req = urllib.request.Request(
                download_url,
                headers={"User-Agent": "EderImportsDescarga-Updater"},
            )
            with urllib.request.urlopen(req, timeout=30) as resp:
                total = int(resp.headers.get("Content-Length") or 0)
                downloaded = 0
                last_emit = 0.0

                with open(tmp_path, "wb") as out_f:
                    while True:
                        if self._cancel.is_set():
                            break
                        chunk = resp.read(256 * 1024)
                        if not chunk:
                            break
                        out_f.write(chunk)
                        downloaded += len(chunk)
                        now = time.perf_counter()
                        if now - last_emit >= 0.15 or (total > 0 and downloaded >= total):
                            pct = (downloaded / total * 100.0) if total > 0 else 0.0
                            self._on_progress(
                                {
                                    "percent": round(min(100.0, pct), 1),
                                    "bytes_downloaded": downloaded,
                                    "total_bytes": total,
                                }
                            )
                            last_emit = now

            if self._cancel.is_set():
                try:
                    if tmp_path.exists():
                        tmp_path.unlink()
                except OSError:
                    pass
                self._on_done({"ok": False, "cancelled": True, "error": "Download cancelado."})
                return

            actual_size = tmp_path.stat().st_size if tmp_path.exists() else 0
            if actual_size < min_bytes:
                raise OSError("Arquivo baixado parece incompleto. Tente baixar pela página oficial.")

            # Basic binary signature sanity check on Windows .exe
            if safe_name.lower().endswith(".exe"):
                with open(tmp_path, "rb") as chk:
                    magic = chk.read(2)
                if magic != b"MZ":
                    raise OSError("O arquivo baixado não é um instalador Windows válido.")

            os.replace(tmp_path, final_path)
            self._on_progress({"percent": 100.0, "bytes_downloaded": actual_size, "total_bytes": actual_size})

            launched = False
            if auto_launch:
                launched = _launch_installer(final_path)

            self._on_done(
                {
                    "ok": True,
                    "cancelled": False,
                    "file_path": str(final_path),
                    "launched": launched,
                }
            )

            # On Windows, close the running app cleanly after launching Inno Setup so overwrite succeeds smoothly
            if auto_launch and launched and os.name == "nt" and self._on_request_close:
                time.sleep(0.8)
                try:
                    self._on_request_close()
                except Exception:
                    pass

        except Exception as exc:
            try:
                if tmp_path.exists():
                    tmp_path.unlink()
            except OSError:
                pass
            self._on_done({"ok": False, "cancelled": False, "error": str(exc)})
        finally:
            with self._lock:
                self._running = False


def _launch_installer(installer_path: Path) -> bool:
    try:
        if os.name == "nt":
            subprocess.Popen(
                [str(installer_path)],
                creationflags=getattr(subprocess, "DETACHED_PROCESS", 0)
                | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0),
                close_fds=True,
            )
            return True
        if sys.platform == "darwin":
            subprocess.Popen(["open", str(installer_path)])
            return True
    except Exception:
        try:
            if os.name == "nt":
                os.startfile(str(installer_path))  # type: ignore[attr-defined]
                return True
        except Exception:
            return False
    return False
