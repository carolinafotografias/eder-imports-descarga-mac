#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
VERSION="1.9.1"
ARCH="$(uname -m)"
DMG_NAME="EderImports_Descarga_v${VERSION}_Mac_${ARCH}.dmg"

echo "==> 1/4 Gerando ícone macOS (.icns) a partir de assets/eder_imports.png..."
ICONSET="assets/eder_imports.iconset"
rm -rf "$ICONSET"
mkdir -p "$ICONSET"
for sz in 16 32 128 256 512; do
  sips -z "$sz" "$sz" assets/eder_imports.png --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null
  sz2=$((sz * 2))
  sips -z "$sz2" "$sz2" assets/eder_imports.png --out "$ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o assets/eder_imports.icns
rm -rf "$ICONSET"

echo "==> 2/4 Rodando testes..."
python3 -m unittest tests/test_mac_core.py -v

echo "==> 3/4 Compilando Eder Imports - Descarga.app via PyInstaller..."
python3 -m PyInstaller --clean --noconfirm EderImportsDescargaMac.spec

echo "==> 4/4 Empacotando instalador DMG (${DMG_NAME})..."
mkdir -p installer_output
# Limpa versões anteriores do DMG automaticamente
rm -f installer_output/*_Mac*.dmg

STAGE_DIR="build/dmg_stage"
rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR"
cp -R "dist/Eder Imports - Descarga.app" "$STAGE_DIR/"
ln -s /Applications "$STAGE_DIR/Applications"

hdiutil create \
  -volname "Eder Imports - Descarga" \
  -srcfolder "$STAGE_DIR" \
  -ov \
  -format UDZO \
  "installer_output/${DMG_NAME}"

echo "✅ Instalador macOS pronto em: installer_output/${DMG_NAME}"
ls -lh "installer_output/${DMG_NAME}"
