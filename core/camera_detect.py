"""Fast, zero-dependency camera make/model detector from memory card files & structure."""

from __future__ import annotations

import os
import re
import struct
from pathlib import Path
from typing import Iterable

# Friendly aliases for popular Sony internal model codes
SONY_MODEL_ALIASES: dict[str, str] = {
    "ILCE-7M2": "Sony α7 II",
    "ILCE-7M3": "Sony α7 III",
    "ILCE-7M4": "Sony α7 IV",
    "ILCE-7M5": "Sony α7 V",
    "ILCE-7C": "Sony α7C",
    "ILCE-7CM2": "Sony α7C II",
    "ILCE-7CR": "Sony α7CR",
    "ILCE-7RM3": "Sony α7R III",
    "ILCE-7RM4": "Sony α7R IV",
    "ILCE-7RM5": "Sony α7R V",
    "ILCE-7SM2": "Sony α7S II",
    "ILCE-7SM3": "Sony α7S III",
    "ILCE-9": "Sony α9",
    "ILCE-9M2": "Sony α9 II",
    "ILCE-9M3": "Sony α9 III",
    "ILCE-1": "Sony α1",
    "ILCE-1M2": "Sony α1 II",
    "ILCE-6400": "Sony α6400",
    "ILCE-6600": "Sony α6600",
    "ILCE-6700": "Sony α6700",
    "ILME-FX3": "Sony FX3",
    "ILME-FX30": "Sony FX30",
    "ILME-FX6": "Sony FX6",
    "ZV-E1": "Sony ZV-E1",
    "ZV-E10": "Sony ZV-E10",
    "ZV-E10M2": "Sony ZV-E10 II",
}


def _clean_text(raw: bytes | str) -> str:
    if isinstance(raw, bytes):
        raw = raw.split(b"\x00", 1)[0].decode("utf-8", errors="ignore")
    return " ".join(raw.strip().split())


def _format_camera_name(make: str, model: str) -> str:
    make = _clean_text(make)
    model = _clean_text(model)
    if not make and not model:
        return ""

    model_upper = model.upper()
    if model_upper in SONY_MODEL_ALIASES:
        return f"{SONY_MODEL_ALIASES[model_upper]} ({model})"

    if not model:
        return make
    if not make:
        return model

    # Avoid duplicating brand if model already contains make (e.g. "Canon" + "Canon EOS R6")
    make_first = make.split()[0].lower()
    if make_first in model.lower():
        return model
    # Normalize uppercase brand names like "SONY" -> "Sony", "NIKON CORPORATION" -> "Nikon"
    pretty_make = {
        "sony": "Sony",
        "canon": "Canon",
        "nikon": "Nikon",
        "fujifilm": "Fujifilm",
        "panasonic": "Panasonic",
        "olympus": "Olympus",
        "om": "OM System",
        "leica": "Leica",
        "hasselblad": "Hasselblad",
        "gopro": "GoPro",
        "dji": "DJI",
        "blackmagic": "Blackmagic",
        "sigma": "Sigma",
    }.get(make_first, make)
    return f"{pretty_make} {model}"


def _parse_tiff_exif_info(buf: bytes, tiff_offset: int = 0) -> tuple[str, str, str, str]:
    """Parse Make (0x010F), Model (0x0110), Artist (0x013B), and Copyright (0x8298) from TIFF/EXIF IFD0."""
    if len(buf) < tiff_offset + 8:
        return "", "", "", ""

    byte_order = buf[tiff_offset : tiff_offset + 2]
    if byte_order == b"II":
        endian = "<"
    elif byte_order == b"MM":
        endian = ">"
    else:
        return "", "", "", ""

    magic = struct.unpack_from(endian + "H", buf, tiff_offset + 2)[0]
    if magic not in (42, 0x0055, 0x4F52):  # Standard TIFF 42, Panasonic RW2 0x55, Olympus ORF 0x4F52
        return "", "", "", ""

    ifd0_rel = struct.unpack_from(endian + "I", buf, tiff_offset + 4)[0]
    ifd_pos = tiff_offset + ifd0_rel
    if ifd_pos + 2 > len(buf):
        return "", "", "", ""

    num_entries = struct.unpack_from(endian + "H", buf, ifd_pos)[0]
    if num_entries > 256:
        return "", "", "", ""

    make = ""
    model = ""
    artist = ""
    copyright_txt = ""
    pos = ifd_pos + 2
    for _ in range(num_entries):
        if pos + 12 > len(buf):
            break
        tag, typ, count, val_off = struct.unpack_from(endian + "HHII", buf, pos)
        if tag in (0x010F, 0x0110, 0x013B, 0x8298) and typ == 2 and 0 < count <= 256:  # ASCII string
            if count <= 4:
                raw = buf[pos + 8 : pos + 8 + count]
            else:
                str_pos = tiff_offset + val_off
                if str_pos + count <= len(buf):
                    raw = buf[str_pos : str_pos + count]
                else:
                    raw = b""
            txt = _clean_text(raw)
            if tag == 0x010F:
                make = txt
            elif tag == 0x0110:
                model = txt
            elif tag == 0x013B:
                artist = txt
            elif tag == 0x8298:
                copyright_txt = txt
        pos += 12

    return make, model, artist, copyright_txt


def _read_camera_from_media_file(path: str, ext: str) -> tuple[str, str]:
    """Inspect header bytes of a single photo/RAW file to extract (camera_model, photographer)."""
    ext_u = ext.upper()
    try:
        with open(path, "rb") as f:
            data = f.read(262144)  # 256 KB max — fast even on slow SD cards
    except OSError:
        return "", ""

    if not data:
        return "", ""

    # 1. Fujifilm .RAF header (bytes 28..60 hold ASCII camera model)
    if ext_u == ".RAF" and data.startswith(b"FUJIFILMCCD-RAW"):
        model = _clean_text(data[28:60])
        exif_idx = data.find(b"Exif\x00\x00")
        photographer = ""
        if exif_idx != -1:
            _, _, artist, copy_txt = _parse_tiff_exif_info(data, exif_idx + 6)
            photographer = artist or copy_txt
        if model or photographer:
            return (_format_camera_name("Fujifilm", model) if model else ""), photographer

    # 2. TIFF-based RAW formats (.ARW, .NEF, .CR2, .DNG, .ORF, .RW2, .PEF, .TIF, .SR2, .3FR)
    if ext_u in (".ARW", ".NEF", ".NRW", ".CR2", ".DNG", ".ORF", ".RW2", ".PEF", ".TIF", ".TIFF", ".SR2", ".3FR", ".RWL"):
        make, model, artist, copy_txt = _parse_tiff_exif_info(data, 0)
        cam = _format_camera_name(make, model) if (make or model) else ""
        photographer = artist or copy_txt
        if cam or photographer:
            return cam, photographer

    # 3. JPEG / HEIF / Canon CR3 — search for embedded Exif\x00\x00 or CMT1 box
    exif_idx = data.find(b"Exif\x00\x00")
    if exif_idx != -1:
        make, model, artist, copy_txt = _parse_tiff_exif_info(data, exif_idx + 6)
        cam = _format_camera_name(make, model) if (make or model) else ""
        photographer = artist or copy_txt
        if cam or photographer:
            return cam, photographer

    if ext_u == ".CR3":
        cmt1_idx = data.find(b"CMT1")
        if cmt1_idx != -1:
            make, model, artist, copy_txt = _parse_tiff_exif_info(data, cmt1_idx + 4)
            cam = _format_camera_name(make, model) if (make or model) else ""
            photographer = artist or copy_txt
            if cam or photographer:
                return cam, photographer

    return "", ""


def _read_camera_from_xml(path: str) -> str:
    """Extract camera manufacturer/model from Sony/Canon/Pro video XML sidecars."""
    try:
        with open(path, "rb") as f:
            text = f.read(32768).decode("utf-8", errors="ignore")
    except OSError:
        return ""

    # Sony NonRealTimeMeta / MEDIAPRO style: <Device manufacturer="Sony" modelName="ILCE-7M4"/>
    m_dev = re.search(
        r'<Device[^>]*manufacturer="([^"]+)"[^>]*modelName="([^"]+)"', text, re.IGNORECASE
    )
    if m_dev:
        return _format_camera_name(m_dev.group(1), m_dev.group(2))

    m_mod = re.search(r'modelName="([^"]+)"', text, re.IGNORECASE)
    if m_mod:
        return _format_camera_name("", m_mod.group(1))

    m_tag = re.search(r"<ModelName>([^<]+)</ModelName>", text, re.IGNORECASE)
    if m_tag:
        return _format_camera_name("", m_tag.group(1))

    return ""


def _detect_from_card_structure(source_path: str) -> str:
    """Fallback detector using camera-specific folder/file signatures (works even on empty formatted cards!)."""
    root = Path(source_path)

    # Check common root/DCIM/PRIVATE directories
    dcim = root / "DCIM"
    dcim_subs: list[str] = []
    if dcim.is_dir():
        try:
            dcim_subs = [e.name.upper() for e in os.scandir(dcim) if e.is_dir()]
        except OSError:
            pass

    private_dir = root / "PRIVATE"
    private_subs: list[str] = []
    if private_dir.is_dir():
        try:
            private_subs = [e.name.upper() for e in os.scandir(private_dir) if e.is_dir()]
        except OSError:
            pass

    # Sony card signatures
    if (
        "M4ROOT" in private_subs
        or "SONY" in private_subs
        or (root / "AVF_INFO").is_dir()
        or any("MSDCF" in s for s in dcim_subs)
    ):
        return "Sony (estrutura do cartão)"

    # Canon card signatures
    if (root / "MISC" / "EOSMISC").exists() or any(
        "CANON" in s or "EOS" in s for s in dcim_subs
    ):
        for s in dcim_subs:
            if "EOS" in s:
                code = re.sub(r"^\d+", "", s)
                return f"Canon {code}"
        return "Canon (estrutura do cartão)"

    # Nikon card signatures
    if any("NIKON" in s or "NCZ_" in s or "ND" in s for s in dcim_subs) or any(
        p.name.upper().startswith("NIKON") for p in root.glob("NIKON*")
    ):
        for s in dcim_subs:
            if "NCZ_" in s:
                return f"Nikon Z ({s})"
        return "Nikon (estrutura do cartão)"

    # Fujifilm
    if any("FUJI" in s for s in dcim_subs):
        return "Fujifilm (estrutura do cartão)"

    # Panasonic Lumix
    if "PANA_GRP" in private_subs or any("PANA" in s for s in dcim_subs):
        return "Panasonic Lumix (estrutura do cartão)"

    # GoPro
    if any("GOPRO" in s for s in dcim_subs) or (root / "MISC" / "version.txt").is_file():
        ver_file = root / "MISC" / "version.txt"
        if ver_file.is_file():
            try:
                txt = ver_file.read_text(encoding="utf-8", errors="ignore")
                m = re.search(r'"camera type"\s*:\s*"([^"]+)"', txt)
                if m:
                    return f"GoPro {m.group(1)}"
            except OSError:
                pass
        if any("GOPRO" in s for s in dcim_subs):
            return "GoPro (estrutura do cartão)"

    # DJI
    if any("MEDIA" in s for s in dcim_subs) and (root / "MISC" / "GIS").is_dir():
        return "DJI (estrutura do cartão)"

    # Olympus / OM System
    if any("OLYMP" in s or "OMSYS" in s for s in dcim_subs):
        return "Olympus / OM System"

    return ""


def detect_camera_info(source_path: str, scanned_files: Iterable[object]) -> tuple[str, str]:
    """Identify (camera_model, photographer) from memory card files and structure."""
    photo_candidates: list[tuple[str, str]] = []
    xml_candidates: list[str] = []

    for f in scanned_files:
        ext = getattr(f, "ext", "").upper()
        abs_path = getattr(f, "abs_path", "")
        if not abs_path:
            continue
        if ext in (".ARW", ".CR3", ".CR2", ".NEF", ".NRW", ".RAF", ".DNG", ".ORF", ".RW2", ".JPG", ".JPEG", ".PEF"):
            if len(photo_candidates) < 4:
                photo_candidates.append((abs_path, ext))
        elif ext == ".XML":
            if len(xml_candidates) < 4:
                xml_candidates.append(abs_path)

    camera_model = ""
    photographer = ""

    # 1. Exact EXIF Make/Model + Artist/Copyright from photo/RAW file
    for abs_path, ext in photo_candidates:
        cam, author = _read_camera_from_media_file(abs_path, ext)
        if cam and not camera_model:
            camera_model = cam
        if author and not photographer:
            photographer = author
        if camera_model and photographer:
            return camera_model, photographer

    # 2. XML camera metadata (e.g. Sony FX3/FX30/A7 video-only cards)
    if not camera_model:
        for abs_path in xml_candidates:
            cam = _read_camera_from_xml(abs_path)
            if cam:
                camera_model = cam
                break

    # 3. Folder/card formatting signature (works even on empty freshly-formatted cards!)
    if not camera_model:
        camera_model = _detect_from_card_structure(source_path)

    return camera_model, photographer


def detect_camera_model(source_path: str, scanned_files: Iterable[object]) -> str:
    """Backwards-compatible helper returning only the camera model string."""
    model, _ = detect_camera_info(source_path, scanned_files)
    return model
