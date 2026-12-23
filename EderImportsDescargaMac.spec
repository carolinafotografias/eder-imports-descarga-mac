# -*- mode: python ; coding: utf-8 -*-
from pathlib import Path
from PyInstaller.utils.hooks import collect_all

datas = [
    ('ui', 'ui'),
    ('sounds', 'sounds'),
]
binaries = []
hiddenimports = [
    'webview',
    'webview.platforms.cocoa',
    'objc',
    'AppKit',
    'Foundation',
    'WebKit',
    'bottle',
    'proxy_tools',
]

for pkg in ('webview',):
    d, b, h = collect_all(pkg)
    datas += d
    binaries += b
    hiddenimports += h

icon_icns = Path('assets/eder_imports.icns')
icon_arg = str(icon_icns) if icon_icns.is_file() else None

a = Analysis(
    ['main.py'],
    pathex=['.'],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=['tkinter', 'unittest', 'pytest'],
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='EderImportsDescarga',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    argv_emulation=False,
    icon=icon_arg,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name='EderImportsDescarga',
)

app = BUNDLE(
    coll,
    name='Eder Imports - Descarga.app',
    icon=icon_arg,
    bundle_identifier='br.com.ederimports.descarga',
    info_plist={
        'CFBundleDisplayName': 'Eder Imports - Descarga',
        'CFBundleName': 'Eder Imports - Descarga',
        'CFBundleShortVersionString': '1.9.2',
        'CFBundleVersion': '1.9.2',
        'NSHighResolutionCapable': True,
        'LSMinimumSystemVersion': '12.0',
        'NSRemovableVolumesUsageDescription': 'O Eder Imports - Descarga precisa acessar cartões de memória inseridos no leitor para listar e copiar seus arquivos.',
    },
)
