"""Fast recursive card/folder scanner grouped by file extension and media category."""

from __future__ import annotations

import os
from dataclasses import asdict, dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

from .camera_detect import detect_camera_info

IGNORED_DIRS = {
    "system volume information",
    "$recycle.bin",
    ".spotlight-v100",
    ".trashes",
    ".fseventsd",
    "__macosx",
}

IGNORED_FILENAMES = {
    "thumbs.db",
    "desktop.ini",
    ".ds_store",
    "indexervolumeguid",
    "wpsettings.dat",
}

# Extension metadata: (category_key, category_label, human_description)
EXTENSION_CATALOG: dict[str, tuple[str, str, str]] = {
    # Camera RAW
    ".CR2": ("raw", "RAW", "Canon RAW v2"),
    ".CR3": ("raw", "RAW", "Canon RAW v3"),
    ".CRW": ("raw", "RAW", "Canon RAW"),
    ".ARW": ("raw", "RAW", "Sony Alpha RAW"),
    ".SR2": ("raw", "RAW", "Sony RAW"),
    ".NEF": ("raw", "RAW", "Nikon Electronic Format"),
    ".NRW": ("raw", "RAW", "Nikon RAW"),
    ".RAF": ("raw", "RAW", "Fujifilm RAW"),
    ".DNG": ("raw", "RAW", "Digital Negative (RAW)"),
    ".ORF": ("raw", "RAW", "Olympus / OM RAW"),
    ".RW2": ("raw", "RAW", "Panasonic Lumix RAW"),
    ".PEF": ("raw", "RAW", "Pentax RAW"),
    ".IIQ": ("raw", "RAW", "Phase One RAW"),
    ".3FR": ("raw", "RAW", "Hasselblad RAW"),
    ".GPR": ("raw", "RAW", "GoPro RAW"),
    ".RWL": ("raw", "RAW", "Leica RAW"),
    # Photos / Images
    ".JPG": ("photo", "FOTO", "Imagem JPEG"),
    ".JPEG": ("photo", "FOTO", "Imagem JPEG"),
    ".HEIF": ("photo", "FOTO", "Imagem HEIF"),
    ".HEIC": ("photo", "FOTO", "Imagem HEIC"),
    ".HIF": ("photo", "FOTO", "Canon/Sony 10-bit HEIF"),
    ".PNG": ("photo", "FOTO", "Imagem PNG"),
    ".TIF": ("photo", "FOTO", "Imagem TIFF"),
    ".TIFF": ("photo", "FOTO", "Imagem TIFF"),
    ".WEBP": ("photo", "FOTO", "Imagem WebP"),
    ".BMP": ("photo", "FOTO", "Imagem Bitmap"),
    # Videos
    ".MP4": ("video", "VÍDEO", "Vídeo MP4"),
    ".MOV": ("video", "VÍDEO", "Vídeo QuickTime MOV"),
    ".MXF": ("video", "VÍDEO", "Vídeo Profissional MXF"),
    ".MTS": ("video", "VÍDEO", "Vídeo AVCHD MTS"),
    ".M2TS": ("video", "VÍDEO", "Vídeo AVCHD M2TS"),
    ".AVI": ("video", "VÍDEO", "Vídeo AVI"),
    ".MKV": ("video", "VÍDEO", "Vídeo Matroska"),
    ".BRAW": ("video", "VÍDEO", "Blackmagic RAW"),
    ".R3D": ("video", "VÍDEO", "RED RAW Vídeo"),
    ".CRM": ("video", "VÍDEO", "Canon Cinema RAW"),
    ".INSV": ("video", "VÍDEO", "Insta360 Vídeo"),
    ".LRV": ("proxy", "PROXY", "Vídeo Proxy (Baixa Res.)"),
    ".THM": ("proxy", "PROXY", "Miniatura de Vídeo"),
    # Audio
    ".WAV": ("audio", "ÁUDIO", "Áudio WAV"),
    ".MP3": ("audio", "ÁUDIO", "Áudio MP3"),
    ".AAC": ("audio", "ÁUDIO", "Áudio AAC"),
    ".FLAC": ("audio", "ÁUDIO", "Áudio FLAC"),
    ".M4A": ("audio", "ÁUDIO", "Áudio M4A"),
    # Sidecar / Metadata
    ".XMP": ("meta", "META", "Metadados Sidecar XMP"),
    ".XML": ("meta", "META", "Metadados de Câmera XML"),
    ".SRT": ("meta", "META", "Legenda / Telemetria SRT"),
    ".LUT": ("meta", "META", "Tabela de Cor LUT"),
    ".CUBE": ("meta", "META", "Tabela de Cor 3D LUT"),
}

CATEGORY_ORDER = {"raw": 0, "photo": 1, "video": 2, "audio": 3, "meta": 4, "proxy": 5, "other": 6}


@dataclass
class ScannedFile:
    abs_path: str
    rel_path: str
    name: str
    ext: str
    category: str
    size: int
    mtime: float
    date_str: str = ""  # YYYY-MM-DD local date


@dataclass
class DateSummary:
    date: str  # YYYY-MM-DD
    label: str  # DD/MM/YYYY
    count: int = 0
    total_bytes: int = 0

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class FileTypeGroup:
    ext: str
    category: str
    category_label: str
    description: str
    count: int = 0
    total_bytes: int = 0
    sample_names: list[str] = field(default_factory=list)
    default_selected: bool = True

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class ScanResult:
    source_path: str
    total_files: int
    total_bytes: int
    folder_count: int
    groups: list[FileTypeGroup]
    files: list[ScannedFile]
    dates: list[DateSummary] = field(default_factory=list)
    camera_model: str = ""
    photographer: str = ""

    def to_summary_dict(self) -> dict[str, Any]:
        return {
            "source_path": self.source_path,
            "total_files": self.total_files,
            "total_bytes": self.total_bytes,
            "folder_count": self.folder_count,
            "groups": [g.to_dict() for g in self.groups],
            "dates": [d.to_dict() for d in self.dates],
            "camera_model": self.camera_model,
            "photographer": self.photographer,
        }


def file_matches_date_filter(
    date_str: str,
    date_from: str = "",
    date_to: str = "",
    selected_dates: list[str] | None = None,
) -> bool:
    """Return True if a file's YYYY-MM-DD date matches the active date filter."""
    if selected_dates:
        if date_str not in selected_dates:
            return False
    if date_from and date_str < date_from:
        return False
    if date_to and date_str > date_to:
        return False
    return True


def summarize_files_by_filter(
    scan: ScanResult,
    date_from: str = "",
    date_to: str = "",
    selected_dates: list[str] | None = None,
) -> dict[str, Any]:
    """Recompute file-type groups and totals for the given date filter (in-memory, instant)."""
    selected_set = set(selected_dates) if selected_dates else None
    groups_map: dict[str, FileTypeGroup] = {}
    matched_count = 0
    matched_bytes = 0

    for f in scan.files:
        if selected_set is not None and f.date_str not in selected_set:
            continue
        if date_from and f.date_str < date_from:
            continue
        if date_to and f.date_str > date_to:
            continue

        matched_count += 1
        matched_bytes += f.size
        grp = groups_map.get(f.ext)
        if grp is None:
            cat, cat_label, desc = classify_extension(f.ext)
            grp = FileTypeGroup(
                ext=f.ext,
                category=cat,
                category_label=cat_label,
                description=desc,
                default_selected=(cat in ("raw", "photo", "video", "audio")),
            )
            groups_map[f.ext] = grp
        grp.count += 1
        grp.total_bytes += f.size
        if len(grp.sample_names) < 6:
            grp.sample_names.append(f.name)

    groups = sorted(
        groups_map.values(),
        key=lambda g: (CATEGORY_ORDER.get(g.category, 99), -g.count, g.ext),
    )

    return {
        "source_path": scan.source_path,
        "total_files": matched_count,
        "total_bytes": matched_bytes,
        "unfiltered_total_files": scan.total_files,
        "unfiltered_total_bytes": scan.total_bytes,
        "folder_count": scan.folder_count,
        "groups": [g.to_dict() for g in groups],
        "dates": [d.to_dict() for d in scan.dates],
        "camera_model": scan.camera_model,
        "photographer": scan.photographer,
    }


def classify_extension(ext: str) -> tuple[str, str, str]:
    ext_upper = ext.upper() if ext else "(SEM EXT)"
    if ext_upper in EXTENSION_CATALOG:
        return EXTENSION_CATALOG[ext_upper]
    return ("other", "OUTRO", f"Arquivo {ext_upper.lstrip('.') or 'sem extensão'}")


def scan_source(source_path: str) -> ScanResult:
    """Recursively scan a memory card or directory and group files by extension."""
    root = Path(source_path)
    if not root.exists() or not root.is_dir():
        raise FileNotFoundError(f"Origem não encontrada ou inacessível: {source_path}")

    root_str = str(root)
    files: list[ScannedFile] = []
    groups_map: dict[str, FileTypeGroup] = {}
    dates_map: dict[str, DateSummary] = {}
    folder_count = 0

    stack = [root_str]
    while stack:
        current = stack.pop()
        try:
            with os.scandir(current) as entries:
                for entry in entries:
                    name = entry.name
                    name_lower = name.lower()
                    if entry.is_dir(follow_symlinks=False):
                        if name_lower in IGNORED_DIRS or name.startswith("."):
                            continue
                        folder_count += 1
                        stack.append(entry.path)
                    elif entry.is_file(follow_symlinks=False):
                        if name_lower in IGNORED_FILENAMES or name.startswith("._"):
                            continue
                        try:
                            st = entry.stat(follow_symlinks=False)
                        except OSError:
                            continue
                        _, raw_ext = os.path.splitext(name)
                        ext = raw_ext.upper() if raw_ext else "(SEM EXT)"
                        cat, cat_label, desc = classify_extension(ext)
                        rel = os.path.relpath(entry.path, root_str)
                        mtime = float(st.st_mtime)
                        dt = datetime.fromtimestamp(mtime)
                        date_str = dt.strftime("%Y-%m-%d")

                        files.append(
                            ScannedFile(
                                abs_path=entry.path,
                                rel_path=rel,
                                name=name,
                                ext=ext,
                                category=cat,
                                size=int(st.st_size),
                                mtime=mtime,
                                date_str=date_str,
                            )
                        )

                        ds = dates_map.get(date_str)
                        if ds is None:
                            ds = DateSummary(date=date_str, label=dt.strftime("%d/%m/%Y"))
                            dates_map[date_str] = ds
                        ds.count += 1
                        ds.total_bytes += int(st.st_size)

                        grp = groups_map.get(ext)
                        if grp is None:
                            grp = FileTypeGroup(
                                ext=ext,
                                category=cat,
                                category_label=cat_label,
                                description=desc,
                                default_selected=(cat in ("raw", "photo", "video", "audio")),
                            )
                            groups_map[ext] = grp
                        grp.count += 1
                        grp.total_bytes += int(st.st_size)
                        if len(grp.sample_names) < 6:
                            grp.sample_names.append(name)
        except PermissionError:
            continue
        except OSError:
            continue

    # Sort files deterministically by capture/mod time then relative path (great for sequential renaming!)
    files.sort(key=lambda f: (f.mtime, f.rel_path.lower()))

    groups = sorted(
        groups_map.values(),
        key=lambda g: (CATEGORY_ORDER.get(g.category, 99), -g.count, g.ext),
    )

    # Most recent dates first so today's shoot is immediately clickable!
    dates = sorted(dates_map.values(), key=lambda d: d.date, reverse=True)
    camera_model, photographer = detect_camera_info(root_str, files)

    total_bytes = sum(f.size for f in files)
    return ScanResult(
        source_path=root_str,
        total_files=len(files),
        total_bytes=total_bytes,
        folder_count=folder_count,
        groups=groups,
        files=files,
        dates=dates,
        camera_model=camera_model,
        photographer=photographer,
    )
