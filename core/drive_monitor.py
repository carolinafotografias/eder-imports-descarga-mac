"""Native macOS volume detection, disk space info, safe eject (diskutil), and hot-plug monitoring."""

from __future__ import annotations

import os
import plistlib
import shutil
import subprocess
import threading
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Callable

VOLUMES_ROOT = Path("/Volumes")


@dataclass
class DriveInfo:
    letter: str  # Short badge shown in UI (e.g. "SD" or disk id "disk4s1")
    path: str  # Mount point (e.g. "/Volumes/SONY_A7IV")
    label: str  # Volume name (e.g. "SONY_A7IV")
    filesystem: str
    serial: str  # Volume UUID or device identifier
    drive_type: str  # "removable" | "camera_usb" | "fixed" | "other"
    is_removable: bool
    total_bytes: int
    free_bytes: int
    used_bytes: int
    used_percent: float
    has_dcim: bool
    is_camera: bool = False

    def to_dict(self) -> dict:
        return asdict(self)

    @property
    def fingerprint(self) -> str:
        return f"{self.path}|{self.serial}|{self.label}|{self.total_bytes}"


def _run_diskutil_plist(args: list[str]) -> dict | None:
    try:
        res = subprocess.run(
            ["diskutil", *args],
            capture_output=True,
            timeout=8,
        )
        if res.returncode != 0 or not res.stdout:
            return None
        parsed = plistlib.loads(res.stdout)
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


def parse_diskutil_info(info: dict, mount_path: str) -> DriveInfo | None:
    """Parse a `diskutil info -plist` dictionary into a DriveInfo record."""
    if not info:
        return None

    mount = str(info.get("MountPoint") or mount_path).strip()
    if not mount:
        return None

    label = str(info.get("VolumeName") or Path(mount).name or "Volume").strip()
    fs = str(info.get("FilesystemName") or info.get("FilesystemType") or "").strip()
    dev_id = str(info.get("DeviceIdentifier") or "").strip()
    uuid = str(info.get("VolumeUUID") or info.get("DiskUUID") or dev_id).strip()

    internal = info.get("Internal")
    ejectable = bool(info.get("Ejectable", False))
    removable = bool(
        info.get("Removable", False)
        or info.get("RemovableMedia", False)
        or info.get("RemovableMediaOrExternalDevice", False)
    )
    is_external = (internal is False) or ejectable or removable

    # Disk space via POSIX statvfs (fallback to diskutil info values)
    total_b = int(info.get("TotalSize") or info.get("VolumeSize") or 0)
    free_b = int(info.get("APFSContainerFree") or info.get("FreeSpace") or 0)
    try:
        usage = shutil.disk_usage(mount)
        total_b = int(usage.total)
        free_b = int(usage.free)
    except OSError:
        pass

    used_b = max(0, total_b - free_b)
    pct = round((used_b / total_b) * 100, 1) if total_b > 0 else 0.0

    has_dcim = any(
        os.path.isdir(os.path.join(mount, d))
        for d in ("DCIM", "PRIVATE", "AVCHD", "MP_ROOT", "MISC")
    )
    bus = str(info.get("BusProtocol") or "").upper()
    media_name = str(info.get("MediaName") or "").lower()
    is_camera_vol = bool(
        is_external
        and has_dcim
        and (
            "camera" in media_name
            or any(b in media_name for b in ("sony", "canon", "nikon", "fuji", "dji", "gopro", "lumix", "leica", "blackmagic"))
            or (bus == "USB" and not removable)
        )
    )

    badge = "USB" if is_camera_vol else ("SD" if (is_external and has_dcim) else (dev_id.upper() if dev_id else "EXT"))
    return DriveInfo(
        letter=badge,
        path=mount,
        label=label,
        filesystem=fs,
        serial=uuid,
        drive_type="camera_usb" if is_camera_vol else ("removable" if is_external else "fixed"),
        is_removable=is_external or (has_dcim and mount != "/"),
        total_bytes=total_b,
        free_bytes=free_b,
        used_bytes=used_b,
        used_percent=pct,
        has_dcim=has_dcim,
        is_camera=is_camera_vol,
    )


def get_disk_space(path: str) -> dict:
    """Return disk space statistics for the macOS volume containing `path`."""
    if not path:
        return {
            "valid": False,
            "path": "",
            "drive": "",
            "label": "",
            "total_bytes": 0,
            "free_bytes": 0,
            "used_bytes": 0,
            "used_percent": 0.0,
        }

    p = Path(path).expanduser()
    probe = p
    while not probe.exists():
        parent = probe.parent
        if parent == probe:
            break
        probe = parent

    try:
        usage = shutil.disk_usage(str(probe))
    except OSError:
        return {
            "valid": False,
            "path": str(p),
            "drive": "",
            "label": "",
            "total_bytes": 0,
            "free_bytes": 0,
            "used_bytes": 0,
            "used_percent": 0.0,
        }

    total_b = int(usage.total)
    free_b = int(usage.free)
    used_b = max(0, total_b - free_b)
    pct = round((used_b / total_b) * 100, 1) if total_b > 0 else 0.0

    # Derive volume name nicely (e.g., /Volumes/BACKUP -> BACKUP, otherwise Macintosh HD)
    parts = probe.resolve().parts
    if len(parts) >= 3 and parts[1] == "Volumes":
        vol_name = parts[2]
        vol_root = f"/Volumes/{vol_name}"
    else:
        vol_name = "Macintosh HD"
        vol_root = "/"

    return {
        "valid": True,
        "path": str(p),
        "drive": vol_root,
        "label": vol_name,
        "total_bytes": total_b,
        "free_bytes": free_b,
        "used_bytes": used_b,
        "used_percent": pct,
    }


def list_drives(include_fixed: bool = True) -> list[DriveInfo]:
    """Enumerate mounted macOS volumes under /Volumes, prioritizing external memory cards."""
    drives: list[DriveInfo] = []
    if not VOLUMES_ROOT.is_dir():
        return drives

    try:
        entries = list(VOLUMES_ROOT.iterdir())
    except OSError:
        return drives

    for entry in entries:
        # Skip Time Machine / system snapshots or broken symlinks
        if entry.name.startswith("."):
            continue
        try:
            if not entry.is_dir():
                continue
            # Root volume symlink (e.g. /Volumes/Macintosh HD -> /)
            if entry.is_symlink() and not include_fixed:
                continue
        except OSError:
            continue

        mount_str = str(entry)
        info = _run_diskutil_plist(["info", "-plist", mount_str])
        if info:
            rec = parse_diskutil_info(info, mount_str)
            if rec is None:
                continue
            if not include_fixed and not rec.is_removable:
                continue
            drives.append(rec)
        else:
            # Lightweight fallback if diskutil is unavailable
            is_root_link = entry.is_symlink()
            if not include_fixed and is_root_link:
                continue
            try:
                usage = shutil.disk_usage(mount_str)
            except OSError:
                continue
            total_b = int(usage.total)
            free_b = int(usage.free)
            used_b = max(0, total_b - free_b)
            pct = round((used_b / total_b) * 100, 1) if total_b > 0 else 0.0
            has_dcim = any(
                os.path.isdir(os.path.join(mount_str, d))
                for d in ("DCIM", "PRIVATE", "AVCHD", "MP_ROOT", "MISC")
            )
            is_rem = not is_root_link
            drives.append(
                DriveInfo(
                    letter="SD" if (is_rem and has_dcim) else ("EXT" if is_rem else "MAC"),
                    path=mount_str,
                    label=entry.name,
                    filesystem="",
                    serial=entry.name,
                    drive_type="removable" if is_rem else "fixed",
                    is_removable=is_rem,
                    total_bytes=total_b,
                    free_bytes=free_b,
                    used_bytes=used_b,
                    used_percent=pct,
                    has_dcim=has_dcim,
                )
            )

    drives.sort(
        key=lambda d: (
            0 if d.is_removable else 1,
            0 if d.has_dcim else 1,
            d.label.lower(),
        )
    )
    return drives


def eject_drive(mount_or_device: str) -> tuple[bool, str]:
    """Safely unmount and eject a removable memory card on macOS using `diskutil eject`."""
    target = str(mount_or_device or "").strip()
    if not target or target == "/":
        return False, "Volume inválido para ejeção."

    vol_name = Path(target).name or target
    try:
        res = subprocess.run(
            ["diskutil", "eject", target],
            capture_output=True,
            text=True,
            timeout=15,
        )
        out = (res.stdout + " " + res.stderr).strip()
        if res.returncode == 0:
            return True, f"Cartão {vol_name} ejetado com segurança! Pode retirar do leitor."
        if "in use" in out.lower() or "busy" in out.lower():
            return (
                False,
                f"O cartão {vol_name} está em uso por outro aplicativo (ex: Finder). Feche pastas abertas do cartão e tente novamente.",
            )
        return False, f"Não foi possível ejetar {vol_name}: {out or 'erro desconhecido'}"
    except Exception as exc:
        return False, f"Erro ao ejetar {vol_name}: {exc}"


class DriveMonitor:
    """Polls mounted macOS volumes in background and fires callbacks when cards are inserted/removed."""

    def __init__(
        self,
        on_change: Callable[[list[DriveInfo], list[DriveInfo], list[DriveInfo]], None],
        interval: float = 1.5,
    ) -> None:
        self._on_change = on_change
        self._interval = interval
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._known: dict[str, DriveInfo] = {}

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        initial = list_drives(include_fixed=True)
        self._known = {d.fingerprint: d for d in initial}
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._loop, daemon=True, name="MacDriveMonitor")
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()

    def _loop(self) -> None:
        while not self._stop_event.wait(self._interval):
            try:
                current = list_drives(include_fixed=True)
                curr_map = {d.fingerprint: d for d in current}
                added = [d for fp, d in curr_map.items() if fp not in self._known]
                removed = [d for fp, d in self._known.items() if fp not in curr_map]
                if added or removed:
                    self._known = curr_map
                    self._on_change(current, added, removed)
            except Exception:
                continue
