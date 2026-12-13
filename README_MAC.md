# Eder Imports — Descarga (Versão macOS `v1.2.0`)

Projeto dedicado e separado para **macOS** (Apple Silicon M1/M2/M3/M4 e Intel), com os mesmos recursos da versão Windows e integração nativa ao Mac:

- Detecção automática de cartões de memória em `/Volumes` via `diskutil`
- Detecção automática do **modelo da câmera** e **nome do fotógrafo** (EXIF)
- Filtro de data (dias do cartão ou período De / Até)
- Cópia simultânea com **Backup (2º local)** lendo o cartão uma única vez
- Renomeação simples (`Nome_0001`), sem espaços, com sequência contínua no 2º cartão
- Gráfico de velocidade em tempo real + conferência 100% + recuperação de arquivos faltantes
- Botão **Ejetar Cartão** e **Auto-ejetar** via `diskutil eject`
- Avisos de voz em Português via `afplay` (nativo do macOS)
- Abrir pastas direto no **Finder**

## Como gerar o instalador `.dmg`

### Opção 1 — Grátis pelo GitHub Actions (sem precisar ter um Mac)

1. Crie um repositório no GitHub (pode ser público ou privado) e suba os arquivos desta pasta `lightcard-mac/`.
2. Abra a aba **Actions** no GitHub → clique em **Build macOS DMG (Eder Imports - Descarga)** → **Run workflow**.
3. Em cerca de 3 minutos o GitHub compila automaticamente dois instaladores prontos:
   - `EderImports_Descarga_v1.2.0_Mac_arm64.dmg` (Macs M1 / M2 / M3 / M4)
   - `EderImports_Descarga_v1.2.0_Mac_x86_64.dmg` (Macs Intel)
4. Baixe o `.dmg` na seção **Artifacts** da execução.

### Opção 2 — Compilando direto em um Mac

No Terminal do Mac, dentro da pasta `lightcard-mac/`:

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
chmod +x build_mac.sh
./build_mac.sh
```

O instalador pronto será criado em `installer_output/EderImports_Descarga_v1.2.0_Mac_<arch>.dmg`.

## Dica para os usuários na primeira abertura (macOS Gatekeeper)

Ao arrastar `Eder Imports - Descarga` para a pasta **Aplicativos**, na primeira vez que abrir, clique com o **botão direito → Abrir** (ou libere em *Ajustes do Sistema → Privacidade e Segurança → Abrir Mesmo Assim*).
