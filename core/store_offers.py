"""Live storefront offers fetcher & smart ranker for Eder Imports (www.ederimports.com).

Fetches the public product catalog (`produtos.js`) asynchronously in the background,
caches it locally on disk for instant startup / offline resilience, and selects
relevant photo & video gear offers (prioritizing compatibility with the detected
camera brand when available) to display during active card offloads.
"""

from __future__ import annotations

import json
import random
import re
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

SITE_BASE_URL = "https://www.ederimports.com"
CATALOG_URL = f"{SITE_BASE_URL}/produtos.js"
WHATSAPP_NUMBER = "5565981439896"
USER_AGENT = "EderImportsDescarga/1.9.0"

# Categories outside core photo/video workflow (kept out of primary offload rotation)
_EXCLUDED_CATEGORIES = {
    "casa inteligente",
    "apple e celulares",
}

# Categories prioritized for universal appeal alongside camera-brand matches
_ACCESSORY_CATEGORIES = {
    "cartões e armazenamento",
    "áudio",
    "iluminação",
    "baterias e energia",
    "estabilizadores",
    "monitores e transmissão",
    "tripés",
    "filtros",
    "bolsas e cases",
    "cages e acessórios",
}

_BRAND_PATTERNS: list[tuple[str, str, tuple[str, ...]]] = [
    ("sony", "SONY", ("sony", "ilce", "ilme", "zv-e", "fx3", "fx30", "a7", "a6700", "a6400", "a1", "a9")),
    ("canon", "CANON", ("canon", "eos", "r5", "r6", "r7", "r8", "r10", "r50", "5d", "6d", "c70")),
    ("nikon", "NIKON", ("nikon", "z6", "z7", "z8", "z9", "zf", "z50", "d750", "d850")),
    ("fuji", "FUJI", ("fuji", "fujifilm", "x-t", "x-h", "x-s", "gfx")),
    ("dji", "DJI", ("dji", "mavic", "mini ", "air ", "osmo", "pocket", "ronin")),
    ("panasonic", "LUMIX", ("panasonic", "lumix", "gh5", "gh6", "gh7", "s5")),
]

# Built-in fallback (real products from www.ederimports.com) used only if offline on first launch
_FALLBACK_RAW: list[dict[str, Any]] = [
    {
        "id": "sony-fe-70-200-mm-f-2-8-gm-oss",
        "nome": "Sony FE 70-200 mm f/2.8 GM OSS",
        "marca": "Sony",
        "categoria": "Lentes",
        "preco": 11800,
        "imagem": "img/produtos/sony-fe-70-200-mm-f-2-8-gm-oss-f1.jpg",
        "destaque": True,
    },
    {
        "id": "hollyland-lark-m2-combo",
        "nome": "Hollyland Lark M2 Combo",
        "marca": "Hollyland",
        "categoria": "Áudio",
        "preco": 770,
        "imagem": "img/produtos/hollyland-lark-m2-combo-1.jpg",
        "destaque": True,
    },
    {
        "id": "dji-mini-5-pro-combo-plus",
        "nome": "DJI Mini 5 Pro Combo Plus",
        "marca": "DJI",
        "categoria": "Drones",
        "preco": 9150,
        "imagem": "img/produtos/dji-mini-5-pro-combo-plus-1.jpg",
        "destaque": True,
    },
    {
        "id": "sony-alpha-a7-iv-corpo",
        "nome": "Sony Alpha A7 IV (corpo)",
        "marca": "Sony",
        "categoria": "Câmeras",
        "preco": 13500,
        "imagem": "img/produtos/sony-alpha-a7-iv-corpo-1.jpg",
        "destaque": True,
    },
    {
        "id": "canon-eos-r6-mark-ii-corpo",
        "nome": "Canon EOS R6 Mark II (corpo)",
        "marca": "Canon",
        "categoria": "Câmeras",
        "preco": 12400,
        "imagem": "img/produtos/canon-eos-r6-mark-ii-corpo-1.jpg",
        "destaque": True,
    },
    {
        "id": "tamron-17-70-mm-f-2-8-canon-rf-aps-c",
        "nome": "Tamron 17-70 mm f/2.8 (Canon RF APS-C)",
        "marca": "Tamron",
        "categoria": "Lentes",
        "preco": 3800,
        "imagem": "img/produtos/tamron-17-70-mm-f-2-8-canon-rf-aps-c-1.jpg",
        "destaque": True,
    },
]


def format_brl(value: float | int) -> str:
    """Format numeric BRL price as `R$ 11.800,00`."""
    try:
        num = float(value)
    except Exception:
        return "Consulte"
    if num <= 0:
        return "Consulte"
    formatted = f"{num:,.2f}"
    # Swap US separators to PT-BR
    formatted = formatted.replace(",", "_").replace(".", ",").replace("_", ".")
    return f"R$ {formatted}"


def detect_camera_brand(camera_hint: str) -> tuple[str, str]:
    """Return `(brand_key, display_label)` from EXIF camera model or drive label."""
    low = (camera_hint or "").strip().lower()
    if not low:
        return "", ""
    for key, label, needles in _BRAND_PATTERNS:
        if any(n in low for n in needles):
            return key, label
    return "", ""


def parse_produtos_js(js_text: str) -> list[dict[str, Any]]:
    """Extract and normalize visible products from `www.ederimports.com/produtos.js`."""
    match = re.search(r"window\.PRODUTOS\s*=\s*(\[.*\])\s*;", js_text, re.S)
    if not match:
        return []
    raw_list = json.loads(match.group(1))
    if not isinstance(raw_list, list):
        return []
    return normalize_products(raw_list)


def normalize_products(raw_list: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Filter out hidden/invalid entries and normalize fields for the UI."""
    out: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for p in raw_list:
        if not isinstance(p, dict):
            continue
        if p.get("oculto"):
            continue
        pid = str(p.get("id") or "").strip()
        nome = str(p.get("nome") or "").strip()
        imagem = str(p.get("imagem") or "").strip()
        if not pid or not nome or not imagem or pid in seen_ids:
            continue

        preco = p.get("preco")
        try:
            preco_num = float(preco) if preco is not None else 0.0
        except Exception:
            preco_num = 0.0
        if preco_num <= 0:
            # Try lowest variant price if available
            variantes = p.get("variantes") or []
            var_prices = []
            for v in variantes:
                if isinstance(v, dict) and v.get("preco"):
                    try:
                        vp = float(v["preco"])
                        if vp > 0:
                            var_prices.append(vp)
                    except Exception:
                        pass
            preco_num = min(var_prices) if var_prices else 0.0
        if preco_num <= 0:
            continue

        seen_ids.add(pid)
        img_url = imagem if imagem.startswith(("http://", "https://")) else f"{SITE_BASE_URL}/{imagem.lstrip('/')}"
        prod_url = f"{SITE_BASE_URL}/#/produto/{urllib.parse.quote(pid)}"
        preco_fmt = format_brl(preco_num)
        wa_text = (
            f"Olá Eder! Vi o produto {nome} ({preco_fmt}) no aplicativo "
            f"Eder Imports Descarga e gostaria de mais informações."
        )
        wa_url = f"https://wa.me/{WHATSAPP_NUMBER}?text={urllib.parse.quote(wa_text)}"

        out.append(
            {
                "id": pid,
                "nome": nome,
                "marca": str(p.get("marca") or "").strip(),
                "categoria": str(p.get("categoria") or "Equipamentos").strip(),
                "preco": preco_num,
                "preco_fmt": preco_fmt,
                "imagem_url": img_url,
                "produto_url": prod_url,
                "whatsapp_url": wa_url,
                "destaque": bool(p.get("destaque", False)),
                "seminovo": bool(p.get("seminovo", False)),
                "encomenda": bool(p.get("encomenda", False)),
            }
        )
    return out


class StoreOffersManager:
    """Thread-safe catalog cache + smart offer selector for Eder Imports."""

    def __init__(self, cache_file: Path | None = None) -> None:
        self._cache_file = cache_file
        self._lock = threading.Lock()
        self._products: list[dict[str, Any]] = normalize_products(_FALLBACK_RAW)
        self._source: str = "fallback"
        self._fetched_at: float = 0.0
        self._refreshing: bool = False
        self._load_disk_cache()

    def _load_disk_cache(self) -> None:
        if not self._cache_file or not self._cache_file.exists():
            return
        try:
            data = json.loads(self._cache_file.read_text(encoding="utf-8"))
            items = data.get("products")
            if isinstance(items, list) and len(items) >= 3:
                with self._lock:
                    self._products = items
                    self._source = "cache"
                    self._fetched_at = float(data.get("fetched_at") or 0.0)
        except Exception:
            pass

    def _save_disk_cache(self, products: list[dict[str, Any]], fetched_at: float) -> None:
        if not self._cache_file:
            return
        try:
            self._cache_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._cache_file.with_suffix(".tmp")
            payload = {"fetched_at": fetched_at, "products": products}
            tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            tmp.replace(self._cache_file)
        except Exception:
            pass

    def refresh_sync(self, timeout: float = 10.0) -> bool:
        """Fetch fresh catalog synchronously from www.ederimports.com/produtos.js."""
        try:
            req = urllib.request.Request(
                CATALOG_URL,
                headers={
                    "User-Agent": USER_AGENT,
                    "Accept": "application/javascript, text/javascript, */*;q=0.8",
                },
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw_bytes = resp.read()
            js_text = raw_bytes.decode("utf-8", errors="replace")
            parsed = parse_produtos_js(js_text)
            if len(parsed) >= 3:
                now = time.time()
                with self._lock:
                    self._products = parsed
                    self._source = "live"
                    self._fetched_at = now
                self._save_disk_cache(parsed, now)
                return True
        except Exception:
            pass
        return False

    def refresh_async(self) -> None:
        """Refresh catalog in a background daemon thread without blocking UI or I/O."""
        with self._lock:
            if self._refreshing:
                return
            self._refreshing = True

        def _worker() -> None:
            try:
                self.refresh_sync(timeout=10.0)
            finally:
                with self._lock:
                    self._refreshing = False

        threading.Thread(target=_worker, name="EderStoreOffersFetch", daemon=True).start()

    def _matches_brand(self, prod: dict[str, Any], brand_key: str) -> bool:
        if not brand_key:
            return False
        hay = f"{prod.get('marca', '')} {prod.get('nome', '')}".lower()
        if brand_key == "sony":
            return "sony" in hay or " e-mount" in hay or " fe " in hay
        if brand_key == "canon":
            return "canon" in hay or " rf" in hay or " ef " in hay
        if brand_key == "nikon":
            return "nikon" in hay or " z " in hay
        if brand_key == "fuji":
            return "fuji" in hay
        if brand_key == "dji":
            return "dji" in hay
        if brand_key == "panasonic":
            return "panasonic" in hay or "lumix" in hay or "l-mount" in hay
        return brand_key in hay

    def get_offers(self, camera_hint: str = "", limit: int = 18) -> dict[str, Any]:
        """Return a diverse, smartly ranked rotation of Eder Imports store offers."""
        with self._lock:
            all_items = list(self._products)
            source = self._source
            fetched_at = self._fetched_at

        # Trigger quiet refresh if cache is stale (> 2 hours) or still on fallback
        if source != "live" or (time.time() - fetched_at) > 7200:
            self.refresh_async()

        limit = max(3, min(36, int(limit or 18)))
        pool = [
            p for p in all_items
            if str(p.get("categoria") or "").strip().lower() not in _EXCLUDED_CATEGORIES
        ]
        if len(pool) < 6:
            pool = list(all_items)

        brand_key, brand_label = detect_camera_brand(camera_hint)

        # Split into 3 complementary buckets so each 3-card slide looks rich & balanced
        brand_matches: list[dict[str, Any]] = []
        featured_or_gear: list[dict[str, Any]] = []
        accessories_pool: list[dict[str, Any]] = []

        for p in pool:
            cat_low = str(p.get("categoria") or "").strip().lower()
            is_brand = bool(brand_key and self._matches_brand(p, brand_key))
            if is_brand and not p.get("seminovo"):
                brand_matches.append(p)
            elif p.get("destaque"):
                featured_or_gear.append(p)
            elif cat_low in _ACCESSORY_CATEGORIES:
                accessories_pool.append(p)
            else:
                featured_or_gear.append(p)

        # Keep destaques at the front of featured_or_gear, shuffle the rest for variety
        dest_top = [p for p in featured_or_gear if p.get("destaque")]
        gear_rest = [p for p in featured_or_gear if not p.get("destaque")]
        # Prefer cards/audio/lighting in accessories
        card_audio = [
            p for p in accessories_pool
            if str(p.get("categoria") or "").strip().lower() in ("cartões e armazenamento", "áudio", "iluminação")
        ]
        acc_rest = [p for p in accessories_pool if p not in card_audio]

        rng = random.Random()
        rng.shuffle(brand_matches)
        # Put brand destaques first within brand_matches
        brand_matches.sort(key=lambda x: (0 if x.get("destaque") else 1))
        rng.shuffle(dest_top)
        rng.shuffle(gear_rest)
        rng.shuffle(card_audio)
        rng.shuffle(acc_rest)

        bucket_a = brand_matches + dest_top + gear_rest
        bucket_b = card_audio + acc_rest + dest_top
        bucket_c = dest_top + gear_rest + card_audio

        selected: list[dict[str, Any]] = []
        used_ids: set[str] = set()

        def _pop_next(bucket: list[dict[str, Any]]) -> dict[str, Any] | None:
            while bucket:
                item = bucket.pop(0)
                if item["id"] not in used_ids:
                    used_ids.add(item["id"])
                    return item
            return None

        while len(selected) < limit:
            added_any = False
            for slot_idx, bkt in enumerate((bucket_a, bucket_b, bucket_c)):
                if len(selected) >= limit:
                    break
                item = _pop_next(bkt)
                if item is None:
                    continue
                added_any = True
                enriched = dict(item)
                is_smart = bool(brand_key and self._matches_brand(item, brand_key) and slot_idx == 0)
                enriched["is_smart"] = is_smart
                if is_smart and brand_label:
                    enriched["smart_badge"] = f"★ PARA SUA {brand_label}"
                elif item.get("destaque"):
                    enriched["smart_badge"] = "DESTAQUE"
                elif str(item.get("categoria") or "").strip().lower() == "cartões e armazenamento":
                    enriched["smart_badge"] = "ARMAZENAMENTO"
                elif item.get("seminovo"):
                    enriched["smart_badge"] = "SEMINOVO"
                else:
                    enriched["smart_badge"] = ""
                selected.append(enriched)
            if not added_any:
                break

        return {
            "ok": True,
            "source": source,
            "total_catalog": len(all_items),
            "site_url": SITE_BASE_URL,
            "camera_brand": brand_label,
            "offers": selected,
        }
