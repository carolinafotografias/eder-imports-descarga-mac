"""Offline macOS voice announcement engine for Eder Imports — Descarga (PT-BR via afplay / say)."""

from __future__ import annotations

import os
import subprocess
import threading
from pathlib import Path

VOICE_PHRASES: dict[str, tuple[str, str]] = {
    "card_detected": ("cartao_detectado.wav", "Cartão de memória detectado"),
    "transfer_complete": ("descarga_finalizada.wav", "Descarga finalizada"),
}


class VoiceManager:
    """Plays bundled PT-BR WAV prompts via macOS `afplay`, with native `say` fallback."""

    def __init__(self, sounds_dir: Path, cache_dir: Path | None = None, enabled: bool = True) -> None:
        self.sounds_dir = sounds_dir
        self.cache_dir = cache_dir or sounds_dir
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.enabled = enabled

    def ensure_all_async(self) -> None:
        """No synthesis needed on macOS when WAVs are bundled; kept for API parity."""
        return

    def play(self, event_key: str) -> bool:
        if not self.enabled:
            return False
        entry = VOICE_PHRASES.get(event_key)
        if not entry:
            return False
        filename, phrase = entry

        def _worker() -> None:
            wav = self.sounds_dir / filename
            if wav.is_file() and os.path.getsize(wav) > 100:
                try:
                    subprocess.Popen(
                        ["afplay", str(wav)],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
                    return
                except Exception:
                    pass
            # Fallback to built-in macOS PT-BR speech (`say -v Luciana`)
            try:
                subprocess.Popen(
                    ["say", "-v", "Luciana", phrase],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
            except Exception:
                try:
                    subprocess.Popen(
                        ["say", phrase],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
                except Exception:
                    pass

        threading.Thread(target=_worker, daemon=True, name=f"MacVoice-{event_key}").start()
        return True
