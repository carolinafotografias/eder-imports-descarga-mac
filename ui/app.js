/* Eder Imports — Descarga (Modo Módulos 4 Etapas + Fila Estilo TeraCopy) */

const AppState = {
  version: "1.8.0",
  viewMode: "wizard", // "wizard" | "transfer"
  currentStep: 1,     // 1 | 2 | 3 | 4

  drives: [],
  activeSourcePath: "",
  activeSourceLabel: "",
  activeSourceIsRemovable: false,
  activeSourceDriveLetter: "",
  isScanning: false,
  scan: null,
  selectedExts: new Set(),
  selectedDates: new Set(),
  filterDateFrom: "",
  filterDateTo: "",

  destination: "",
  recentDestinations: [],
  destRestoredFromMemory: false,
  diskSpace: null,

  backupEnabled: false,
  backupDestination: "",
  backupDiskSpace: null,

  autoEject: false,

  renameEnabled: false,
  renamePrefix: "Descarga",
  renamePrefixEditedForDest: false,
  renameStartNumber: 1,
  renameManualOverride: false,
  renameSuggestedStart: 1,
  renameSuggestedReason: "",
  prefixSequences: {},
  voiceEnabled: true,
  history: [],

  // Unified TeraCopy-style Queue state (1 or N transfers)
  queue: {
    running: false,
    paused: false,
    pending_count: 0,
    total_count: 0,
    jobs: [],
    space: { all_ok: true, total_files: 0, total_bytes: 0, drives: [] },
  },
  speedSamples: [],
  speedPoints: [],
  currentPercent: 0,
  currentSpeedMBs: 0,
  peakSpeedMBs: 0,
  lastActiveJobId: "",
  lastProgressData: null,
  lastQueueSummary: null,

  // Minimalist Mode state
  isMinimalMode: false,
  isTogglingMinimal: false,
  // Auto-Updater state
  updateInfo: null,
  isDownloadingUpdate: false,
  miniState: {
    mode: "idle",
    title: "Eder Imports • Descarga",
    subtitle: "Pronto para descarregar",
    percent: 0,
    speedText: "Pronto",
    etaText: "Clique para expandir",
    countText: "Nenhuma transferência ativa",
    paused: false,
    ok: true,
    doneTitle: "",
    doneSub: "",
    ejectDriveId: "",
    ejectLabel: "",
  },
};

const MAX_GRAPH_POINTS = 70;
const $ = (id) => document.getElementById(id);

function api() {
  return window.pywebview && window.pywebview.api;
}

/* ---------------- Formatting Helpers ---------------- */

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || isNaN(bytes)) return "—";
  const sign = bytes < 0 ? "-" : "";
  let b = Math.abs(bytes);
  if (b < 1024) return `${sign}${b} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let u = -1;
  do {
    b /= 1024;
    u++;
  } while (b >= 1024 && u < units.length - 1);
  return `${sign}${b.toFixed(b >= 100 ? 1 : 2).replace(".", ",")} ${units[u]}`;
}

function formatSpeed(bps) {
  const mbs = (bps || 0) / (1024 * 1024);
  if (mbs >= 1) return `${mbs.toFixed(mbs >= 100 ? 0 : 1).replace(".", ",")} MB/s`;
  const kbs = (bps || 0) / 1024;
  return `${kbs.toFixed(0)} KB/s`;
}

function formatEta(seconds) {
  if (seconds === null || seconds === undefined || seconds < 0) return "Calculando...";
  const s = Math.ceil(seconds);
  if (s < 5) return "Quase concluído...";
  if (s < 60) return `Cerca de ${s} s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return remS > 0 ? `${m} min ${remS} s` : `${m} min`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `${h} h ${remM} min`;
}

function formatEtaShort(seconds) {
  if (seconds === null || seconds === undefined || seconds < 0) return "Calculando...";
  const s = Math.ceil(seconds);
  if (s < 5) return "Quase pronto";
  if (s < 60) return `Faltam ~${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return remS > 0 ? `Faltam ~${m}m ${remS}s` : `Faltam ~${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `Faltam ~${h}h ${remM}m`;
}

function formatDuration(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${rem}s`;
}

function sanitizePrefixLive(raw) {
  return String(raw || "")
    .replace(/\s+/g, "_")
    .replace(/[<>:"/\\|?*]/g, "_");
}

function normalizePrefixKey(raw) {
  return sanitizePrefixLive(raw).replace(/_+/g, "_").replace(/^[._]+|[._]+$/g, "").toLowerCase();
}

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function shortFolderName(path) {
  if (!path) return "";
  const parts = String(path).replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function folderNameAsPrefix(path) {
  const leaf = shortFolderName(path).trim();
  if (!leaf || leaf.endsWith(":")) return "Descarga";
  const cleaned = sanitizePrefixLive(leaf).replace(/_+/g, "_").replace(/^[._]+|[._]+$/g, "");
  return cleaned || "Descarga";
}

function isSameFolder(a, b) {
  if (!a || !b) return false;
  return a.trim().replace(/[\\/]+$/, "").toLowerCase() === b.trim().replace(/[\\/]+$/, "").toLowerCase();
}

function showBanner(message, isWarn = false) {
  const banner = $("eventBanner");
  banner.classList.remove("hidden", "warn");
  if (isWarn) banner.classList.add("warn");
  $("eventBannerText").textContent = message;
  $("eventBannerIcon").textContent = isWarn ? "▲" : "●";
}

function hideBanner() {
  $("eventBanner").classList.add("hidden");
}

/* ---------------- Initialization ---------------- */

async function initApp() {
  try {
    const boot = await api().get_initial_state();
    if (boot.version) {
      AppState.version = boot.version;
      $("appVersionBadge").textContent = `v${boot.version}`;
      $("aboutVersionLabel").textContent = `Versão ${boot.version} • Ferramenta para Fotógrafos e Videomakers`;
    }

    applySavedState(boot.state);
    AppState.drives = boot.drives || [];
    if (boot.queue) AppState.queue = boot.queue;

    renderDrives();
    renderDestinationUI();
    renderBackupUI();
    renderHistoryCount();
    renderQueueBadgesAndPreQueue();

    if (AppState.destination) {
      AppState.destRestoredFromMemory = true;
      $("memoryBadge").classList.remove("hidden");
      await refreshDiskSpace();
      await refreshSuggestedStartNumber(true);
    }
    if (AppState.backupDestination) {
      await refreshBackupDiskSpace();
    }

    // Auto-select first removable card on Step 1 (ready to click Avançar)
    const firstCard = AppState.drives.find((d) => d.is_removable);
    if (firstCard) {
      api().play_voice("card_detected");
      await selectSource(firstCard.path, firstCard.label, true, firstCard.path);
    }

    setViewMode("wizard");
    goToStep(1);
    syncMiniIdleState();
    // Silently check for updates in background 2.5s after launch
    setTimeout(() => {
      checkForUpdates(true);
    }, 2500);
  } catch (err) {
    showBanner(`Erro ao inicializar aplicativo: ${err}`, true);
  }
}

function applySavedState(st) {
  if (!st) return;
  AppState.destination = st.last_destination || "";
  AppState.recentDestinations = st.recent_destinations || [];
  AppState.backupEnabled = Boolean(st.backup_enabled);
  AppState.backupDestination = st.backup_destination || "";
  AppState.autoEject = Boolean(st.auto_eject);
  AppState.renameEnabled = Boolean(st.rename_enabled);
  AppState.renamePrefix = AppState.destination
    ? folderNameAsPrefix(AppState.destination)
    : sanitizePrefixLive(st.rename_prefix || "Descarga") || "Descarga";
  AppState.renamePrefixEditedForDest = false;
  AppState.prefixSequences = st.prefix_sequences || {};
  AppState.voiceEnabled = st.voice_enabled !== false;
  AppState.history = st.history || [];

  const key = normalizePrefixKey(AppState.renamePrefix);
  const rememberedSeq = key && AppState.prefixSequences[key];
  AppState.renameStartNumber = rememberedSeq ? Number(rememberedSeq) : Number(st.rename_start_number) || 1;
  AppState.renameManualOverride = false;

  $("chkBackupEnabled").checked = AppState.backupEnabled;
  $("chkRenameEnabled").checked = AppState.renameEnabled;
  $("renamePrefix").value = AppState.renamePrefix;
  $("renameStartNumber").value = AppState.renameStartNumber;
  renderAutoEjectButton();
  renderVoiceButton();
  updateBackupVisibility();
  updateRenameVisibility();
  updateSeqMemoryHint();
}

function renderAutoEjectButton() {
  const btn = $("btnToggleAutoEject");
  if (!btn) return;
  btn.classList.toggle("active", AppState.autoEject);
  $("autoEjectBtnLabel").textContent = AppState.autoEject ? "Auto-ejetar: ON" : "Auto-ejetar";
}

function renderVoiceButton() {
  const btn = $("btnToggleVoice");
  if (!btn) return;
  const on = AppState.voiceEnabled;
  btn.classList.toggle("active", on);
  btn.classList.toggle("muted", !on);
  $("voiceIconOn").classList.toggle("hidden", !on);
  $("voiceIconOff").classList.toggle("hidden", on);
  $("voiceBtnLabel").textContent = on ? "Voz" : "Mudo";
}

async function persistSettings() {
  if (!api()) return;
  await api().save_settings({
    last_destination: AppState.destination,
    backup_enabled: AppState.backupEnabled,
    backup_destination: AppState.backupDestination,
    auto_eject: AppState.autoEject,
    rename_enabled: AppState.renameEnabled,
    rename_prefix: AppState.renamePrefix,
    rename_start_number: Number(AppState.renameStartNumber) || 1,
    voice_enabled: AppState.voiceEnabled,
  });
}

/* ---------------- View Switching & 4-Step Wizard Navigation ---------------- */

function setViewMode(mode) {
  AppState.viewMode = mode;
  const isTransfer = mode === "transfer";
  $("wizardView").classList.toggle("hidden", isTransfer);
  $("transferWorkspaceView").classList.toggle("hidden", !isTransfer);

  // Live strip appears ONLY when in Wizard while a transfer is running in background
  $("liveQueueStrip").classList.toggle("hidden", !(AppState.queue.running && !isTransfer));

  if (isTransfer) {
    renderTransferWorkspace();
    ensureStoreOffersLoadedAndRotate();
    requestAnimationFrame(() => redrawActiveTransferChart());
  } else {
    stopOffersRotation();
    updateWizardNavigation();
  }
}

function canAdvanceFromStep(step) {
  if (step === 1) {
    return Boolean(AppState.activeSourcePath && AppState.scan && !AppState.isScanning && AppState.scan.total_files > 0);
  }
  if (step === 2) {
    const { count } = getSelectedTotals();
    return count > 0;
  }
  if (step === 3) {
    const { primaryOk, backupOk } = checkSpaceStatus();
    if (!AppState.destination || !primaryOk) return false;
    if (AppState.backupEnabled) {
      if (!AppState.backupDestination) return false;
      if (isSameFolder(AppState.destination, AppState.backupDestination)) return false;
      if (!backupOk) return false;
    }
    return true;
  }
  if (step === 4) {
    return canAdvanceFromStep(1) && canAdvanceFromStep(2) && canAdvanceFromStep(3);
  }
  return false;
}

function goToStep(step) {
  const s = Math.max(1, Math.min(4, Number(step) || 1));
  AppState.currentStep = s;

  for (let i = 1; i <= 4; i++) {
    $(`step${i}View`).classList.toggle("hidden", i !== s);
    const pill = $(`stepPill${i}`);
    const num = $(`stepNum${i}`);
    pill.classList.toggle("active", i === s);
    pill.classList.toggle("done", i < s);
    num.textContent = i < s ? "✓" : String(i);
    if (i <= 3) {
      $(`stepArrow${i}`).classList.toggle("done", i < s);
    }
  }

  if (s === 2) {
    syncStep2Context();
  } else if (s === 3) {
    syncStep3Context();
    refreshDiskSpace();
    if (AppState.backupDestination) refreshBackupDiskSpace();
  } else if (s === 4) {
    syncStep4Context();
    refreshSuggestedStartNumber(true);
  }

  updateWizardNavigation();
}

function syncStep2Context() {
  const scan = AppState.scan;
  $("s2OriginPill").textContent = AppState.activeSourceDriveLetter
    ? `ORIGEM: ${AppState.activeSourceDriveLetter}`
    : "ORIGEM";
  $("s2OriginTitle").textContent = AppState.activeSourceLabel || "—";
  if (scan && (scan.camera_model || scan.photographer)) {
    const camTxt = [scan.camera_model, scan.photographer].filter(Boolean).join(" • ");
    $("s2OriginCamera").textContent = `📷 ${camTxt}`;
    $("s2OriginCamera").classList.remove("hidden");
    $("s2CamSep").classList.remove("hidden");
  } else {
    $("s2OriginCamera").classList.add("hidden");
    $("s2CamSep").classList.add("hidden");
  }
  if (scan) {
    $("s2OriginStats").textContent = `${scan.total_files} arquivos • ${formatBytes(scan.total_bytes)}`;
  }
}

function syncStep3Context() {
  const { count, bytes } = getSelectedTotals();
  const exts = Array.from(AppState.selectedExts).slice(0, 4).join(", ");
  $("s3OriginPill").textContent = AppState.activeSourceLabel || "Origem";
  $("s3FilesPill").textContent = `${count} arquivos (${exts}) • ${formatBytes(bytes)}`;
  const camTxt = AppState.scan && AppState.scan.camera_model ? `📷 ${AppState.scan.camera_model}` : "";
  $("s3MetaRight").textContent = camTxt;
}

function syncStep4Context() {
  const { count, bytes } = getSelectedTotals();
  const exts = Array.from(AppState.selectedExts).slice(0, 4).join(", ");
  const bkpTag = AppState.backupEnabled && AppState.backupDestination ? " (+ Backup)" : "";

  $("s4OriginPill").textContent = AppState.activeSourceLabel || "Origem";
  $("s4FilesPill").textContent = `${count} arq • ${formatBytes(bytes)}`;
  $("s4DestPill").textContent = `→ ${shortFolderName(AppState.destination) || "Destino"}${bkpTag}`;
  $("s4MetaRight").textContent = AppState.queue.running
    ? "Será adicionada à fila em execução (TeraCopy)"
    : "Última etapa antes da descarga";

  $("sumOrigin").textContent = AppState.activeSourceLabel
    + (AppState.scan && AppState.scan.camera_model ? ` (${AppState.scan.camera_model})` : "");
  $("sumFiles").textContent = `${count} arquivos (${exts}) • ${formatBytes(bytes)}`;
  $("sumDest").textContent = AppState.destination || "—";
  $("sumDest").title = AppState.destination || "";
  $("sumBackup").textContent = AppState.backupEnabled && AppState.backupDestination
    ? AppState.backupDestination
    : "Desativado";
  $("sumBackup").style.color = AppState.backupEnabled && AppState.backupDestination ? "#86efac" : "#94a3b8";
  $("sumAutoEject").textContent = AppState.autoEject ? "Ativado (após 100% verificado)" : "Desativado";
  $("sumAutoEject").style.color = AppState.autoEject ? "#4ade80" : "#94a3b8";

  // Pre-queue button only makes sense when queue isn't already running (otherwise main button already enqueues!)
  $("btnAddAnotherBeforeStart").classList.toggle("hidden", AppState.queue.running);
  updateRenamePreview();
}

function updateWizardNavigation() {
  const s = AppState.currentStep;
  const btnBack = $("btnWizardBack");
  const btnNext = $("btnWizardNext");
  const titleEl = $("wfCenterTitle");
  const subEl = $("wfCenterSub");

  // Back button: big red "Voltar" on steps 2, 3, 4; hidden on step 1
  btnBack.classList.toggle("hidden", s === 1);
  btnBack.textContent = "Voltar";

  // Next button: big green "Avançar" on steps 1, 2, 3; on step 4 "Iniciar Descarga" (or "Adicionar à Fila")
  const ok = canAdvanceFromStep(s);
  btnNext.disabled = !ok;
  btnNext.classList.remove("queue-mode");

  if (s === 1) {
    btnNext.textContent = "Avançar";
    if (AppState.isScanning) {
      titleEl.textContent = `Lendo ${AppState.activeSourceLabel}...`;
      subEl.textContent = "Aguarde alguns instantes";
    } else if (AppState.scan && AppState.activeSourcePath) {
      titleEl.textContent = `${AppState.activeSourceLabel} selecionado`;
      subEl.textContent = `${AppState.scan.total_files} arquivos • ${formatBytes(AppState.scan.total_bytes)}`;
      subEl.style.color = "#93c5fd";
    } else {
      titleEl.textContent = AppState.queue.running
        ? "Escolha o próximo cartão para entrar na fila"
        : "Selecione um cartão ou câmera para começar";
      subEl.textContent = "Conecte seu cartão SD, CFexpress ou câmera USB";
      subEl.style.color = "";
    }
  } else if (s === 2) {
    btnNext.textContent = "Avançar";
    const { count, bytes } = getSelectedTotals();
    if (count > 0) {
      titleEl.textContent = `${count} ${count === 1 ? "arquivo marcado" : "arquivos marcados"} (${AppState.selectedExts.size} ${AppState.selectedExts.size === 1 ? "tipo" : "tipos"})`;
      subEl.textContent = `Volume total: ${formatBytes(bytes)}`;
      subEl.style.color = "#4ade80";
    } else {
      titleEl.textContent = "Marque ao menos um tipo de arquivo";
      subEl.textContent = "Selecione os formatos que deseja importar";
      subEl.style.color = "#f59e0b";
    }
  } else if (s === 3) {
    btnNext.textContent = "Avançar";
    if (ok) {
      titleEl.textContent = AppState.backupEnabled ? "Destino + Backup configurados" : "Pasta de destino configurada";
      subEl.textContent = AppState.backupEnabled
        ? "✓ Espaço livre confirmado nos 2 discos"
        : `✓ Espaço livre confirmado em ${shortFolderName(AppState.destination)}`;
      subEl.style.color = "#86efac";
    } else {
      titleEl.textContent = !AppState.destination ? "Escolha a pasta de destino" : "Verifique destino / espaço livre";
      subEl.textContent = "Clique em ESCOLHER PASTA DE DESTINO acima";
      subEl.style.color = "#f59e0b";
    }
  } else if (s === 4) {
    const { count, bytes } = getSelectedTotals();
    const bkpTag = AppState.backupEnabled ? " (+ Backup)" : "";
    if (AppState.queue.running) {
      btnNext.textContent = "Adicionar à Fila";
      btnNext.classList.add("queue-mode");
      titleEl.textContent = "Pronto para entrar na fila em execução!";
      subEl.textContent = `${count} arquivos • ${formatBytes(bytes)}${bkpTag}`;
      subEl.style.color = "#93c5fd";
    } else {
      btnNext.textContent = "Iniciar Descarga";
      titleEl.textContent = "Tudo conferido e pronto!";
      subEl.textContent = `${count} arquivos • ${formatBytes(bytes)}${bkpTag}`;
      subEl.style.color = "#86efac";
    }
  }
}

/* ---------------- Drives & Hot-Plug ---------------- */

function getQueueJobForPath(path) {
  if (!path || !AppState.queue || !AppState.queue.jobs) return null;
  const target = path.toLowerCase().replace(/[\\/]+$/, "");
  const idx = AppState.queue.jobs.findIndex(
    (j) =>
      (j.status === "pending" || j.status === "running") &&
      (j.source_path || "").toLowerCase().replace(/[\\/]+$/, "") === target
  );
  if (idx < 0) return null;
  return { pos: idx + 1, job: AppState.queue.jobs[idx] };
}

function renderDrives() {
  const removable = AppState.drives.filter((d) => d.is_removable);
  const fixed = AppState.drives.filter((d) => !d.is_removable);

  $("cardCountBadge").textContent = removable.length === 1 ? "1 cartão" : `${removable.length} cartões`;

  if (!AppState.queue.running) {
    $("monitorStatusText").textContent =
      removable.length > 1
        ? `${removable.length} cartões detectados nos leitores`
        : "Leitor monitorado automaticamente";
    $("monitorPill").classList.remove("running");
  }

  const remContainer = $("removableDriveList");
  remContainer.innerHTML = "";

  if (removable.length === 0) {
    remContainer.innerHTML = `
      <div class="drive-empty-card">
        <h3>Nenhum cartão ou câmera USB detectado</h3>
        <p>Insira seu cartão SD, microSD ou CFexpress no leitor, <strong>ou plugue a câmera direto via cabo USB</strong>. Você também pode escolher uma pasta manualmente abaixo.</p>
      </div>
    `;
  } else {
    removable.forEach((d) => remContainer.appendChild(createDriveCard(d)));
  }

  const fixContainer = $("fixedDriveList");
  fixContainer.innerHTML = "";
  fixed.forEach((d) => fixContainer.appendChild(createDriveCard(d)));
}

function createDriveCard(drive) {
  const el = document.createElement("div");
  const isActive =
    AppState.activeSourcePath &&
    AppState.activeSourcePath.toLowerCase() === drive.path.toLowerCase();
  const isMtp = Boolean(drive.path && drive.path.startsWith("mtp://"));
  const qMatch = getQueueJobForPath(drive.path);

  let badgeHtml = "";
  if (qMatch) {
    const lbl = qMatch.job.status === "running" ? `● EXECUTANDO #${qMatch.pos}` : `NA FILA #${qMatch.pos}`;
    badgeHtml = `<span class="dc-tag queue">${lbl}</span>`;
  } else if (isActive) {
    badgeHtml = `<span class="dc-tag">${drive.has_dcim ? "DCIM • " : ""}SELECIONADO</span>`;
  } else if (isMtp || drive.is_camera) {
    badgeHtml = `<span class="dc-tag usb">CÂMERA USB</span>`;
  } else if (drive.has_dcim) {
    badgeHtml = `<span class="dc-tag">DCIM</span>`;
  }

  const hasCapacity = Number(drive.total_bytes || 0) > 0;
  el.className = `drive-card${isActive ? " active" : ""}`;
  el.innerHTML = `
    <div class="dc-top">
      <span class="dc-letter mono${isMtp ? " usb" : ""}">${escapeHtml(drive.letter)}</span>
      ${badgeHtml}
    </div>
    <div>
      <div class="dc-name truncate" title="${escapeHtml(drive.label)}">${escapeHtml(drive.label)}</div>
      <div class="dc-sub">${isMtp ? "Conexão direta via cabo (MTP/PTP)" : escapeHtml(drive.filesystem || "Unidade")}</div>
    </div>
    ${
      hasCapacity
        ? `
      <div class="bar-track">
        <div class="bar-fill ${drive.used_percent > 85 ? "high" : ""}" style="width:${drive.used_percent}%"></div>
      </div>
      <div class="dc-meta mono">
        <span>${formatBytes(drive.used_bytes)} usados</span>
        <span>${formatBytes(drive.total_bytes)}</span>
      </div>
    `
        : `<div class="dc-meta mono"><span>Conexão USB direta</span><span>Pronta</span></div>`
    }
  `;

  el.addEventListener("click", () => {
    selectSource(drive.path, drive.label, drive.is_removable, drive.path);
  });

  el.addEventListener("dblclick", () => {
    if (isActive && canAdvanceFromStep(1)) {
      goToStep(2);
    }
  });

  return el;
}

window.onDrivesChanged = async function (payload) {
  AppState.drives = payload.drives || [];
  const added = payload.added || [];
  const removed = payload.removed || [];

  renderDrives();

  const removedActive = removed.find(
    (d) => AppState.activeSourcePath && d.path.toLowerCase() === AppState.activeSourcePath.toLowerCase()
  );
  if (removedActive && !AppState.queue.running) {
    AppState.activeSourcePath = "";
    AppState.activeSourceLabel = "";
    AppState.activeSourceDriveLetter = "";
    AppState.activeSourceIsRemovable = false;
    AppState.scan = null;
    AppState.selectedExts.clear();
    renderScanUI();
    if (AppState.viewMode === "wizard") goToStep(1);
    showBanner(`Cartão ${removedActive.letter} (${removedActive.label}) removido. Pasta de destino mantida.`, true);
  }

  const newCard = added.find((d) => d.is_removable) || added.find((d) => d.has_dcim);
  if (newCard) {
    const isMtp = Boolean(newCard.path && newCard.path.startsWith("mtp://"));
    const dispLabel = isMtp ? `📷 ${newCard.label}` : `${newCard.letter} ${newCard.label}`;
    const kindText = isMtp || newCard.is_camera ? "Nova câmera USB detectada" : "Novo cartão detectado";

    if (AppState.queue.running) {
      if (AppState.viewMode === "wizard" && AppState.currentStep === 1) {
        showBanner(`${kindText}: ${dispLabel} — selecione e avance para adicionar à fila!`);
        await selectSource(newCard.path, newCard.label, newCard.is_removable, newCard.path);
      } else {
        showBanner(`${kindText}: ${dispLabel}! Clique em "＋ Adicionar nova descarga na fila" para enfileirar.`);
      }
    } else {
      $("resultModal").classList.add("hidden");
      showBanner(`${kindText}: ${dispLabel}`);
      if (AppState.destination) $("memoryBadge").classList.remove("hidden");
      AppState.renameManualOverride = false;
      await refreshSuggestedStartNumber(true);
      await selectSource(newCard.path, newCard.label, newCard.is_removable, newCard.path);
      if (AppState.viewMode === "wizard" && AppState.currentStep !== 1) {
        goToStep(1);
      }
    }
  }
};

/* ---------------- Source Scanning & File Type Selection ---------------- */

async function selectSource(path, label, isRemovable = false, driveLetter = "") {
  AppState.activeSourcePath = path;
  AppState.activeSourceLabel = label || path;
  AppState.activeSourceIsRemovable = Boolean(isRemovable);
  AppState.activeSourceDriveLetter = driveLetter || "";
  AppState.isScanning = true;
  AppState.scan = null;
  renderDrives();

  $("activeSourceBox").classList.add("hidden");
  $("step1ScanningBar").classList.remove("hidden");
  $("step1ScanningText").textContent = path.startsWith("mtp://")
    ? "Lendo arquivos da câmera conectada via cabo USB..."
    : `Escaneando ${AppState.activeSourceLabel}...`;

  $("scanningState").classList.remove("hidden");
  $("fileTypeList").classList.add("hidden");
  $("emptyFilesBox").classList.add("hidden");
  $("dateFilterBar").classList.add("hidden");

  AppState.selectedDates.clear();
  AppState.filterDateFrom = "";
  AppState.filterDateTo = "";
  if ($("filterDateFrom")) $("filterDateFrom").value = "";
  if ($("filterDateTo")) $("filterDateTo").value = "";

  updateWizardNavigation();

  try {
    const res = await api().scan_source(path);
    if (!res.ok) throw new Error(res.error || "Falha ao ler origem.");
    AppState.scan = res.scan;

    AppState.selectedExts.clear();
    const groups = AppState.scan.groups || [];
    const defaultMedia = groups.filter((g) => g.default_selected);
    const toSelect = defaultMedia.length > 0 ? defaultMedia : groups;
    toSelect.forEach((g) => AppState.selectedExts.add(g.ext));

    AppState.isScanning = false;
    $("step1ScanningBar").classList.add("hidden");

    renderDateFilterUI();
    renderScanUI();
    AppState.renameManualOverride = false;
    await refreshSuggestedStartNumber(true);
    updateRenamePreview();
    updateSpaceCalculation();
    syncMiniIdleState();
    updateWizardNavigation();
  } catch (err) {
    AppState.isScanning = false;
    $("step1ScanningBar").classList.add("hidden");
    $("scanningState").classList.add("hidden");
    showBanner(`Não foi possível ler a origem: ${err.message || err}`, true);
    updateWizardNavigation();
  }
}

function hasActiveDateFilter() {
  return (
    AppState.selectedDates.size > 0 ||
    Boolean(AppState.filterDateFrom) ||
    Boolean(AppState.filterDateTo)
  );
}

function renderDateFilterUI() {
  const bar = $("dateFilterBar");
  const container = $("dateChipsContainer");
  if (!bar || !container) return;

  if (!AppState.scan || !AppState.scan.dates || AppState.scan.dates.length === 0) {
    bar.classList.add("hidden");
    return;
  }

  bar.classList.remove("hidden");
  container.innerHTML = "";

  const isFiltered = hasActiveDateFilter();
  $("btnClearDateFilter").classList.toggle("hidden", !isFiltered);

  const allBtn = document.createElement("button");
  allBtn.className = `date-chip${!isFiltered ? " active" : ""}`;
  allBtn.textContent = "Todas as datas";
  allBtn.addEventListener("click", () => clearDateFilter());
  container.appendChild(allBtn);

  AppState.scan.dates.forEach((d) => {
    const active = AppState.selectedDates.has(d.date);
    const btn = document.createElement("button");
    btn.className = `date-chip mono${active ? " active" : ""}`;
    btn.title = `${d.label} — ${d.count} arquivos (${formatBytes(d.total_bytes)})`;
    btn.innerHTML = `<span>${d.label}</span><span class="date-chip-count">${d.count}</span>`;
    btn.addEventListener("click", () => {
      AppState.filterDateFrom = "";
      AppState.filterDateTo = "";
      $("filterDateFrom").value = "";
      $("filterDateTo").value = "";
      if (AppState.selectedDates.has(d.date)) AppState.selectedDates.delete(d.date);
      else AppState.selectedDates.add(d.date);
      applyDateFilter();
    });
    container.appendChild(btn);
  });
}

async function clearDateFilter() {
  AppState.selectedDates.clear();
  AppState.filterDateFrom = "";
  AppState.filterDateTo = "";
  if ($("filterDateFrom")) $("filterDateFrom").value = "";
  if ($("filterDateTo")) $("filterDateTo").value = "";
  await applyDateFilter();
}

async function applyDateFilter() {
  if (!AppState.scan || !api()) return;
  const res = await api().filter_scan_by_date(
    AppState.filterDateFrom,
    AppState.filterDateTo,
    Array.from(AppState.selectedDates)
  );
  if (!res || !res.ok) return;

  const prevSelected = new Set(AppState.selectedExts);
  AppState.scan = res.scan;

  const available = new Set((AppState.scan.groups || []).map((g) => g.ext));
  const kept = new Set([...prevSelected].filter((e) => available.has(e)));
  if (kept.size === 0 && prevSelected.size > 0 && (AppState.scan.groups || []).length > 0) {
    const defaults = AppState.scan.groups.filter((g) => g.default_selected);
    (defaults.length > 0 ? defaults : AppState.scan.groups).forEach((g) => kept.add(g.ext));
  }
  AppState.selectedExts = kept;

  renderDateFilterUI();
  renderScanUI();
  updateRenamePreview();
  updateSpaceCalculation();
  updateWizardNavigation();
}

function renderScanUI() {
  $("scanningState").classList.add("hidden");

  if (!AppState.scan) {
    $("activeSourceBox").classList.add("hidden");
    $("fileTypeList").classList.add("hidden");
    $("dateFilterBar").classList.add("hidden");
    $("emptyFilesBox").classList.remove("hidden");
    updateWizardNavigation();
    return;
  }

  const scan = AppState.scan;
  const isFiltered = hasActiveDateFilter();
  const isMtpSrc = Boolean(scan.source_path && scan.source_path.startsWith("mtp://"));
  const srcPretty = isMtpSrc ? "Câmera USB (MTP/PTP)" : scan.source_path;

  // Step 1 Selected Card Box
  $("activeSourceBox").classList.remove("hidden");
  $("activeSourceTitle").textContent = AppState.activeSourceLabel;
  $("activeSourceMeta").textContent = `${srcPretty} • ${scan.total_files} arquivos em ${scan.folder_count} pastas (${formatBytes(scan.total_bytes)})`;
  $("btnEjectSource").classList.toggle("hidden", !AppState.activeSourceIsRemovable);
  if (AppState.activeSourceIsRemovable) {
    $("btnEjectSourceText").textContent = `Ejetar Cartão (${shortFolderName(AppState.activeSourceDriveLetter) || AppState.activeSourceLabel})`;
  }

  if (scan.camera_model || scan.photographer) {
    $("activeCameraModel").textContent = `📷 ${scan.camera_model || "Câmera detectada"}`;
    const phEl = $("activePhotographer");
    if (scan.photographer) {
      phEl.textContent = scan.photographer;
      phEl.classList.remove("hidden");
    } else {
      phEl.classList.add("hidden");
    }
    $("activeCameraBox").classList.remove("hidden");
  } else {
    $("activeCameraBox").classList.add("hidden");
  }

  // Step 2 File Type Rows
  syncStep2Context();
  const list = $("fileTypeList");
  list.innerHTML = "";

  if (!scan.groups || scan.groups.length === 0) {
    $("emptyFilesBox").classList.remove("hidden");
    $("emptyFilesTitle").textContent = isFiltered ? "Nenhum arquivo nesta data" : "Cartão vazio";
    $("emptyFilesSub").textContent = isFiltered
      ? "Não há arquivos para o período selecionado. Limpe o filtro de data acima."
      : "Nenhum arquivo encontrado nesta unidade/pasta.";
    list.classList.add("hidden");
    updateWizardNavigation();
    return;
  }

  $("emptyFilesBox").classList.add("hidden");
  list.classList.remove("hidden");

  const catLabelMap = {
    video: "VÍDEO",
    raw: "RAW",
    photo: "FOTO",
    audio: "ÁUDIO",
    other: "ARQUIVO",
  };

  scan.groups.forEach((grp) => {
    const isSelected = AppState.selectedExts.has(grp.ext);
    const pct = scan.total_bytes > 0 ? Math.round((grp.total_bytes / scan.total_bytes) * 100) : 0;
    const catLbl = catLabelMap[grp.category] || "ARQUIVO";

    const row = document.createElement("div");
    row.className = `type-row${isSelected ? " selected" : ""}`;
    row.innerHTML = `
      <div class="tr-left">
        <div class="chk-btn${isSelected ? " on" : ""}" role="checkbox" aria-checked="${isSelected ? "true" : "false"}">${isSelected ? "✓" : ""}</div>
        <div class="ext-badge-box cat-${grp.category}">
          <span class="ext-badge-ext mono">${escapeHtml(grp.ext)}</span>
          <span class="ext-badge-cat">${catLbl}</span>
        </div>
        <div class="tr-info">
          <div class="tr-desc truncate" title="${escapeHtml(grp.description)}">${escapeHtml(grp.description)}</div>
          <div class="tr-samples mono truncate" title="${escapeHtml((grp.sample_names || []).join(", "))}">
            Ex: ${escapeHtml((grp.sample_names || []).slice(0, 3).join(", "))}${grp.count > 3 ? " ..." : ""}
          </div>
        </div>
      </div>
      <div class="tr-right">
        <div class="tr-count-big">
          <span class="tr-count-num mono">${grp.count}</span>
          <span class="tr-count-lbl">${grp.count === 1 ? "arquivo" : "arquivos"}</span>
        </div>
        <div class="tr-size-big">
          <span class="tr-size-val mono">${formatBytes(grp.total_bytes)}</span>
          <span class="tr-size-pct mono">${pct}% do cartão</span>
        </div>
      </div>
    `;

    const chkBtn = row.querySelector(".chk-btn");
    const toggle = (checked) => {
      if (checked) AppState.selectedExts.add(grp.ext);
      else AppState.selectedExts.delete(grp.ext);
      row.classList.toggle("selected", checked);
      chkBtn.classList.toggle("on", checked);
      chkBtn.textContent = checked ? "✓" : "";
      chkBtn.setAttribute("aria-checked", checked ? "true" : "false");
      updateRenamePreview();
      updateSpaceCalculation();
      updateWizardNavigation();
    };

    chkBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggle(!AppState.selectedExts.has(grp.ext));
    });
    row.addEventListener("click", () => toggle(!AppState.selectedExts.has(grp.ext)));

    list.appendChild(row);
  });

  updateWizardNavigation();
}

function getSelectedTotals() {
  if (!AppState.scan || !AppState.scan.groups) return { count: 0, bytes: 0 };
  let count = 0;
  let bytes = 0;
  for (const g of AppState.scan.groups) {
    if (AppState.selectedExts.has(g.ext)) {
      count += g.count;
      bytes += g.total_bytes;
    }
  }
  return { count, bytes };
}

/* ---------------- Destination, Backup & Space ---------------- */

function renderDestinationUI() {
  const box = $("destPathDisplay");
  if (AppState.destination) {
    box.textContent = AppState.destination;
    $("btnOpenDestExplorer").classList.remove("hidden");
  } else {
    box.textContent = "Nenhuma pasta selecionada";
    $("btnOpenDestExplorer").classList.add("hidden");
  }
}

function renderBackupUI() {
  const box = $("backupPathDisplay");
  if (AppState.backupDestination) {
    box.textContent = AppState.backupDestination;
    $("btnOpenBackupExplorer").classList.remove("hidden");
  } else {
    box.textContent = "Nenhuma pasta de backup selecionada";
    $("btnOpenBackupExplorer").classList.add("hidden");
  }
}

function updateBackupVisibility() {
  $("backupFields").classList.toggle("hidden", !AppState.backupEnabled);
  $("backupOffHint").classList.toggle("hidden", AppState.backupEnabled);
  updateSpaceCalculation();
  updateWizardNavigation();
}

async function setDestination(path) {
  if (!path) return;
  const changed = !isSameFolder(AppState.destination, path);
  AppState.destination = path;
  AppState.destRestoredFromMemory = false;

  if (changed) {
    AppState.prefixSequences = {};
    AppState.renameManualOverride = false;
    AppState.renamePrefixEditedForDest = false;
    AppState.renamePrefix = folderNameAsPrefix(path);
    AppState.renameStartNumber = 1;
    $("renamePrefix").value = AppState.renamePrefix;
    $("renameStartNumber").value = 1;
  }

  await persistSettings();
  renderDestinationUI();
  await refreshDiskSpace();
  await refreshSuggestedStartNumber(true);
  updateWizardNavigation();
}

async function setBackupDestination(path) {
  if (!path) return;
  AppState.backupDestination = path;
  await persistSettings();
  renderBackupUI();
  await refreshBackupDiskSpace();
  updateWizardNavigation();
}

async function refreshDiskSpace() {
  if (!AppState.destination || !api()) {
    AppState.diskSpace = null;
    updateSpaceCalculation();
    return;
  }
  AppState.diskSpace = await api().get_disk_space(AppState.destination);
  updateSpaceCalculation();
}

async function refreshBackupDiskSpace() {
  if (!AppState.backupDestination || !api()) {
    AppState.backupDiskSpace = null;
    updateSpaceCalculation();
    return;
  }
  AppState.backupDiskSpace = await api().get_disk_space(AppState.backupDestination);
  updateSpaceCalculation();
}

function checkSpaceStatus() {
  const { bytes: needed } = getSelectedTotals();
  const ds = AppState.diskSpace;
  const bds = AppState.backupDiskSpace;

  const sameDrive = Boolean(
    AppState.backupEnabled &&
      ds && ds.valid && bds && bds.valid &&
      (ds.drive || "").toUpperCase() === (bds.drive || "").toUpperCase()
  );
  const required = sameDrive ? needed * 2 : needed;

  const primaryOk = Boolean(ds && ds.valid && ds.free_bytes >= required);
  const backupOk = !AppState.backupEnabled
    ? true
    : Boolean(
        AppState.backupDestination &&
          !isSameFolder(AppState.destination, AppState.backupDestination) &&
          bds && bds.valid &&
          bds.free_bytes >= required
      );

  return { needed, required, primaryOk, backupOk };
}

function updateSpaceCalculation() {
  const { required } = checkSpaceStatus();
  const ds = AppState.diskSpace;
  const verdict = $("spaceVerdict");

  if (!AppState.destination || !ds || !ds.valid) {
    verdict.className = "space-verdict lg neutral";
    verdict.textContent = "Escolha a pasta de destino";
  } else if (ds.free_bytes >= required) {
    verdict.className = "space-verdict lg ok";
    verdict.textContent = `✓ Há espaço no destino (${formatBytes(ds.free_bytes)} livres em ${ds.drive || "disco"})`;
  } else {
    verdict.className = "space-verdict lg danger";
    verdict.textContent = `✕ Espaço insuficiente (${formatBytes(ds.free_bytes)} livres, precisa ${formatBytes(required)})`;
  }

  const bVerdict = $("backupSpaceVerdict");
  if (bVerdict) {
    const bds = AppState.backupDiskSpace;
    if (!AppState.backupDestination) {
      bVerdict.className = "space-verdict lg neutral";
      bVerdict.textContent = "Escolha a pasta de backup";
    } else if (isSameFolder(AppState.destination, AppState.backupDestination)) {
      bVerdict.className = "space-verdict lg danger";
      bVerdict.textContent = "✕ Backup deve ser diferente do destino principal";
    } else if (!bds || !bds.valid) {
      bVerdict.className = "space-verdict lg danger";
      bVerdict.textContent = "✕ Pasta de backup inacessível";
    } else if (bds.free_bytes >= required) {
      bVerdict.className = "space-verdict lg ok";
      bVerdict.textContent = `✓ Há espaço no backup (${formatBytes(bds.free_bytes)} livres em ${bds.drive || "disco"})`;
    } else {
      bVerdict.className = "space-verdict lg danger";
      bVerdict.textContent = `✕ Espaço insuficiente no backup (${formatBytes(bds.free_bytes)} livres)`;
    }
  }

  updateWizardNavigation();
}

/* ---------------- Rename & Sequence Memory ---------------- */

function updateRenameVisibility() {
  $("renameFields").classList.toggle("hidden", !AppState.renameEnabled);
  updateRenamePreview();
}

async function refreshSuggestedStartNumber(applyIfNotManual = false) {
  if (!api()) return;
  try {
    const res = await api().queue_suggest_start_number(
      AppState.destination || "",
      AppState.renamePrefix || "Descarga"
    );
    if (res) {
      AppState.renameSuggestedStart = Number(res.suggested_start) || 1;
      AppState.renameSuggestedReason = res.reason || "";
      if (applyIfNotManual && !AppState.renameManualOverride) {
        AppState.renameStartNumber = AppState.renameSuggestedStart;
        $("renameStartNumber").value = AppState.renameStartNumber;
      }
    }
  } catch (_) {}
  updateSeqMemoryHint();
  updateRenamePreview();
}

function updateSeqMemoryHint() {
  const hint = $("seqMemoryHint");
  if (!hint) return;
  if (AppState.renameManualOverride) {
    hint.textContent = `Número inicial manual fixado em ${String(AppState.renameStartNumber).padStart(4, "0")}`;
    hint.classList.remove("hidden");
  } else if (AppState.renameSuggestedReason) {
    hint.textContent = AppState.renameSuggestedReason;
    hint.classList.remove("hidden");
  } else {
    hint.classList.add("hidden");
  }
}

function updateRenamePreview() {
  let sample = "IMG_0001.ARW";
  if (AppState.scan && AppState.scan.groups) {
    const firstSelected = AppState.scan.groups.find((g) => AppState.selectedExts.has(g.ext));
    if (firstSelected && firstSelected.sample_names && firstSelected.sample_names.length > 0) {
      sample = firstSelected.sample_names[0];
    }
  }

  if (!AppState.renameEnabled) {
    $("renamePreviewText").textContent = `${sample} (nome original mantido)`;
    return;
  }

  const dotIdx = sample.lastIndexOf(".");
  const ext = dotIdx > 0 ? sample.slice(dotIdx) : "";
  const prefix =
    sanitizePrefixLive(AppState.renamePrefix).replace(/_+/g, "_").replace(/^[._]+|[._]+$/g, "") || "Descarga";
  const num = String(Math.max(1, Number(AppState.renameStartNumber) || 1)).padStart(4, "0");
  $("renamePreviewText").textContent = `${sample} → ${prefix}_${num}${ext}`;
}

function buildCurrentTransferConfig() {
  return {
    destination: AppState.destination,
    backup_enabled: AppState.backupEnabled,
    backup_destination: AppState.backupEnabled ? AppState.backupDestination : "",
    auto_eject: AppState.autoEject,
    selected_extensions: Array.from(AppState.selectedExts),
    rename_enabled: AppState.renameEnabled,
    rename_prefix: AppState.renamePrefix,
    rename_start_number: Number(AppState.renameStartNumber) || 1,
    manual_start_number: Boolean(AppState.renameManualOverride),
    source_label: AppState.activeSourceLabel,
    date_from: AppState.filterDateFrom,
    date_to: AppState.filterDateTo,
    selected_dates: Array.from(AppState.selectedDates),
  };
}

/* ---------------- TeraCopy Unified Queue & Live Transfer UI ---------------- */

function renderQueueBadgesAndPreQueue() {
  const jobs = (AppState.queue && AppState.queue.jobs) || [];
  const activeCount = jobs.filter((j) => j.status === "pending" || j.status === "running").length;

  $("queueCountChip").textContent = String(activeCount);
  $("btnToggleQueueView").classList.toggle("has-items", activeCount > 0 || AppState.queue.running);

  // Pre-queue box on Step 1 when user added cards before starting
  const preBox = $("preQueueBox");
  const pendingNotRunning = !AppState.queue.running ? jobs.filter((j) => j.status === "pending") : [];
  if (pendingNotRunning.length > 0) {
    preBox.classList.remove("hidden");
    $("preQueueTitle").textContent = `Fila programada (${pendingNotRunning.length} ${pendingNotRunning.length === 1 ? "cartão" : "cartões"} aguardando início)`;
    const list = $("preQueueList");
    list.innerHTML = "";
    pendingNotRunning.forEach((j, idx) => {
      const div = document.createElement("div");
      div.className = "prequeue-item";
      div.innerHTML = `
        <div class="truncate">
          <strong>#${idx + 1} ${escapeHtml(j.source_label)}</strong>
          <span class="mono muted"> → ${escapeHtml(shortFolderName(j.destination))} (${j.file_count} arq • ${formatBytes(j.total_bytes)})</span>
        </div>
        <button class="tc-sm-btn del" title="Remover">✕</button>
      `;
      div.querySelector("button").addEventListener("click", () => removeQueueJob(j.id));
      list.appendChild(div);
    });
  } else {
    preBox.classList.add("hidden");
  }
}

async function startOrEnqueueCurrent() {
  if (!canAdvanceFromStep(4)) return;
  await persistSettings();

  const res = await api().queue_enqueue_and_start(buildCurrentTransferConfig());
  if (!res || !res.ok) {
    showBanner((res && res.error) || "Não foi possível iniciar a descarga.", true);
    return;
  }

  AppState.queue = res.queue || AppState.queue;
  if (res.started_now) {
    AppState.speedSamples = [];
    AppState.speedPoints = [];
    AppState.currentPercent = 0;
    AppState.currentSpeedMBs = 0;
    AppState.peakSpeedMBs = 0;
    AppState.lastActiveJobId = "";
    AppState.lastProgressData = null;
  } else if (res.queued_while_running) {
    showBanner(`✓ ${res.job.source_label} adicionado à fila! Iniciará automaticamente após a descarga atual.`);
  }

  renderQueueBadgesAndPreQueue();
  renderDrives();
  $("resultModal").classList.add("hidden");
  setViewMode("transfer");
  renderTransferWorkspace();
}

async function addCurrentBeforeStart() {
  if (!canAdvanceFromStep(4)) return;
  await persistSettings();
  const res = await api().queue_add_current(buildCurrentTransferConfig());
  if (!res || !res.ok) {
    showBanner((res && res.error) || "Não foi possível adicionar à fila.", true);
    return;
  }
  AppState.queue = res.queue;
  renderQueueBadgesAndPreQueue();
  // Return to Step 1 so user can select the next card
  AppState.activeSourcePath = "";
  AppState.activeSourceLabel = "";
  AppState.activeSourceDriveLetter = "";
  AppState.activeSourceIsRemovable = false;
  AppState.scan = null;
  AppState.selectedExts.clear();
  renderDrives();
  renderScanUI();
  goToStep(1);
  showBanner(`✓ ${res.job.source_label} programado na fila! Selecione outro cartão ou clique em "Iniciar Fila Agora".`);
}

function openWizardForAdditionalQueueItem() {
  // Keep transfer running in background, open Step 1 cleanly for the new card!
  AppState.activeSourcePath = "";
  AppState.activeSourceLabel = "";
  AppState.activeSourceDriveLetter = "";
  AppState.activeSourceIsRemovable = false;
  AppState.scan = null;
  AppState.selectedExts.clear();
  renderDrives();
  renderScanUI();
  setViewMode("wizard");
  goToStep(1);
  showBanner("Selecione o novo cartão para adicionar à fila — a descarga atual continua rodando em segundo plano!");
}

function renderTransferWorkspace() {
  const jobs = (AppState.queue && AppState.queue.jobs) || [];
  const isMulti = jobs.length >= 2;

  $("txSingleLayout").classList.toggle("hidden", isMulti);
  $("txQueueLayout").classList.toggle("hidden", !isMulti);

  if (isMulti) {
    renderTeraCopyQueueList(jobs);
    const nextIdx = jobs.length + 1;
    $("btnAddQueueFromMultiText").textContent = `Adicionar ${nextIdx}ª descarga na fila (Etapa 1)`;
    renderQueueOfferSlide();
  } else {
    renderSingleOffersPage();
  }

  if (AppState.lastProgressData) {
    applyProgressToTransferUI(AppState.lastProgressData, isMulti);
  } else if (jobs.length > 0) {
    const first = jobs.find((j) => j.status === "running") || jobs[0];
    $("txSingleTitle").textContent = `${first.source_label} → ${shortFolderName(first.destination)}`;
    $("txSingleSub").textContent = `Destino: ${first.destination}${first.backup_enabled ? `  •  Backup: ${first.backup_destination}` : ""}`;
  }
}

function renderTeraCopyQueueList(jobs) {
  const list = $("txQueueJobsList");
  if (!list) return;
  list.innerHTML = "";

  const activeRunning = jobs.filter((j) => j.status === "running").length;
  const waitingCount = jobs.filter((j) => j.status === "pending").length;
  $("txQueueCountPill").textContent = `${jobs.length} ${jobs.length === 1 ? "descarga" : "descargas"} (${activeRunning} ativa • ${waitingCount} na fila)`;

  jobs.forEach((j, idx) => {
    const card = document.createElement("div");
    card.className = `tc-job-card ${j.status}`;

    let statusText = "◷ NA FILA";
    if (j.status === "running") statusText = `● EXECUTANDO • ${Math.round(j.progress_percent || 0)}%`;
    else if (j.status === "done") statusText = j.auto_ejected ? "✓ CONCLUÍDO • ⏏ EJETADO" : "✓ CONCLUÍDO";
    else if (j.status === "error") statusText = `⚠ FALTAM ${j.missing_count}`;
    else if (j.status === "skipped") statusText = "PULADO";
    else if (j.status === "cancelled") statusText = "CANCELADO";

    const extsLbl = (j.selected_extensions || []).slice(0, 3).join(", ");
    const bkpLbl = j.backup_enabled ? ` (+ Backup)` : "";
    const isPending = j.status === "pending";
    const canUp = isPending && idx > 0 && jobs[idx - 1].status === "pending";
    const canDown = isPending && idx < jobs.length - 1 && jobs[idx + 1].status === "pending";

    card.innerHTML = `
      <div class="tc-top">
        <span class="tc-num mono">${idx + 1}</span>
        <span class="tc-name truncate" title="${escapeHtml(j.source_label)}">${escapeHtml(j.source_label)}</span>
        <span class="tc-status ${j.status} mono">${statusText}</span>
      </div>
      <div class="tc-route mono truncate" title="${escapeHtml(j.destination)}">→ ${escapeHtml(j.destination)}${bkpLbl}</div>
      ${
        j.status === "running"
          ? `
        <div class="tc-mini-track"><div class="tc-mini-fill" style="width:${Math.min(100, j.progress_percent || 0)}%"></div></div>
        <div class="tc-meta mono">
          <span>${j.files_completed} / ${j.file_count} arq (${escapeHtml(extsLbl)}) • ${formatBytes(j.bytes_copied)} / ${formatBytes(j.total_bytes)}</span>
          <span style="color:#4ade80;font-weight:800">${formatSpeed(j.current_speed_bps || 0)}</span>
        </div>
      `
          : `
        <div class="tc-meta mono">
          <span>${j.file_count} arquivos (${escapeHtml(extsLbl)}) • ${formatBytes(j.total_bytes)}</span>
          <span style="color:${j.status === "pending" ? "#fde68a" : "#86efac"}">
            ${j.status === "pending" ? "Inicia automaticamente" : `${j.verified_count}/${j.expected_count} OK`}
          </span>
        </div>
      `
      }
      ${
        isPending
          ? `
        <div class="tc-queued-actions">
          <span class="mono truncate" style="font-size:11.5px;color:#93c5fd;">
            ${j.rename_enabled && j.predicted_range_label ? `Renomear: ${escapeHtml(j.predicted_range_label)}` : "Nome original"}
          </span>
          <div class="tc-sm-btns">
            <button class="tc-sm-btn btn-up" title="Subir na fila" ${canUp ? "" : "disabled"}>↑</button>
            <button class="tc-sm-btn btn-down" title="Descer na fila" ${canDown ? "" : "disabled"}>↓</button>
            <button class="tc-sm-btn del btn-del" title="Remover da fila">✕ Remover</button>
          </div>
        </div>
      `
          : ""
      }
    `;

    if (isPending) {
      card.querySelector(".btn-up").addEventListener("click", () => moveQueueJob(j.id, -1));
      card.querySelector(".btn-down").addEventListener("click", () => moveQueueJob(j.id, 1));
      card.querySelector(".btn-del").addEventListener("click", () => removeQueueJob(j.id));
    }

    list.appendChild(card);
  });
}

async function moveQueueJob(jobId, dir) {
  const res = await api().queue_move_job(jobId, dir);
  if (res && res.ok && res.queue) {
    AppState.queue = res.queue;
    renderQueueBadgesAndPreQueue();
    if (AppState.viewMode === "transfer") renderTransferWorkspace();
  }
}

async function removeQueueJob(jobId) {
  const res = await api().queue_remove_job(jobId);
  if (res && res.ok && res.queue) {
    AppState.queue = res.queue;
    renderQueueBadgesAndPreQueue();
    renderDrives();
    if (AppState.viewMode === "transfer") renderTransferWorkspace();
  }
}

window.onQueueUpdated = async function (snapshot) {
  AppState.queue = snapshot;
  renderQueueBadgesAndPreQueue();
  renderDrives();
  if (AppState.viewMode === "transfer") {
    renderTransferWorkspace();
  }
  await refreshSuggestedStartNumber(true);
};

window.onQueueProgress = function (data) {
  AppState.queue.running = true;
  AppState.queue.paused = Boolean(data.paused);
  if (data.queue_jobs) AppState.queue.jobs = data.queue_jobs;
  AppState.lastProgressData = data;

  if (data.job_id && data.job_id !== AppState.lastActiveJobId) {
    AppState.lastActiveJobId = data.job_id;
    AppState.speedSamples = [];
    AppState.speedPoints = [];
    AppState.currentPercent = 0;
    AppState.currentSpeedMBs = 0;
    AppState.peakSpeedMBs = 0;
    if (AppState.viewMode === "transfer" && !AppState.isMinimalMode) {
      ensureStoreOffersLoadedAndRotate();
    }
  }

  const speedMBs = (data.speed_bps || 0) / (1024 * 1024);
  const peakMBs = (data.peak_speed_bps || 0) / (1024 * 1024);
  const curPct = Math.max(0, Math.min(100, Number(data.percent) || 0));
  AppState.currentPercent = curPct;
  AppState.currentSpeedMBs = speedMBs;
  AppState.speedSamples.push(speedMBs);
  if (AppState.speedSamples.length > MAX_GRAPH_POINTS) AppState.speedSamples.shift();
  AppState.peakSpeedMBs = Math.max(AppState.peakSpeedMBs, peakMBs);

  if (!Array.isArray(AppState.speedPoints)) AppState.speedPoints = [];
  if (AppState.speedPoints.length === 0 && curPct > 0) {
    AppState.speedPoints.push({ pct: 0, speed: speedMBs });
  }
  const lastPt = AppState.speedPoints[AppState.speedPoints.length - 1];
  if (lastPt && Math.abs(curPct - lastPt.pct) < 0.35) {
    lastPt.pct = Math.max(lastPt.pct, curPct);
    lastPt.speed = speedMBs;
  } else {
    AppState.speedPoints.push({ pct: curPct, speed: speedMBs });
    if (AppState.speedPoints.length > 260) AppState.speedPoints.shift();
  }

  const jobs = AppState.queue.jobs || [];
  const isMulti = jobs.length >= 2;
  const pctRound = Math.round(data.percent || 0);

  // Topbar live pill
  $("monitorPill").classList.add("running");
  $("monitorStatusText").textContent = isMulti
    ? `Fila ativa • Descarga ${data.queue_index}/${data.queue_total} (${pctRound}%)`
    : `Transferência em andamento • ${pctRound}%`;
  $("queueCountChip").textContent = String(jobs.filter((j) => j.status === "pending" || j.status === "running").length);

  // Background live strip if user is currently on Wizard adding next card
  if (AppState.viewMode === "wizard") {
    $("liveQueueStrip").classList.remove("hidden");
    $("lbsTitle").textContent = isMulti
      ? `Fila rodando (#${data.queue_index}/${data.queue_total}): ${data.job_source_label}`
      : `Copiando agora: ${data.job_source_label} → ${shortFolderName(data.job_destination)}`;
    $("lbsMeta").textContent = `${pctRound}% • ${data.paused ? "Pausado" : formatSpeed(data.speed_bps)} • ${formatEtaShort(data.eta_seconds)}`;
  }

  // Update active transfer workspace only when visible and NOT in Minimalist Mode
  if (AppState.viewMode === "transfer" && !AppState.isMinimalMode) {
    $("txSingleLayout").classList.toggle("hidden", isMulti);
    $("txQueueLayout").classList.toggle("hidden", !isMulti);
    applyProgressToTransferUI(data, isMulti);
    if (isMulti) renderTeraCopyQueueList(jobs);
    redrawActiveTransferChart();
  }

  // Update Minimalist Mode widget
  const bkpNote = data.job_backup_destination ? " + Backup" : "";
  AppState.miniState = {
    mode: "queue",
    title: isMulti
      ? `Fila ${data.queue_index}/${data.queue_total} • ${data.job_source_label}`
      : `${data.job_source_label} → ${shortFolderName(data.job_destination)}`,
    subtitle: isMulti ? `→ ${shortFolderName(data.job_destination)}${bkpNote}` : `Eder Imports • Descarga${bkpNote}`,
    percent: data.percent || 0,
    speedText: data.paused ? "Pausado" : formatSpeed(data.speed_bps),
    etaText: data.paused ? "Em pausa" : formatEtaShort(data.eta_seconds),
    countText: isMulti
      ? `Fila: ${Math.round(data.queue_percent || 0)}% • ${data.files_completed}/${data.total_files} arq`
      : `${data.files_completed}/${data.total_files} arq (${formatBytes(data.bytes_copied)})`,
    paused: Boolean(data.paused),
    ok: true,
    doneTitle: "",
    doneSub: "",
    ejectDriveId: "",
    ejectLabel: "",
  };
  if (AppState.isMinimalMode) renderMiniModeUI();
};

function applyProgressToTransferUI(data, isMulti) {
  const bkpNote = data.job_backup_destination ? " + Backup" : "";
  const pct = Math.round(data.percent || 0);
  const pauseText = data.paused ? "▶ Continuar" : "⏸ Pausar";

  if (!isMulti) {
    $("txSingleKicker").textContent = data.job_backup_destination
      ? "TRANSFERÊNCIA EM ANDAMENTO + BACKUP SIMULTÂNEO"
      : "TRANSFERÊNCIA EM ANDAMENTO";
    $("txSingleTitle").textContent = `${data.job_source_label} → ${shortFolderName(data.job_destination)}`;
    $("txSingleSub").textContent = `Destino: ${data.job_destination}${data.job_backup_destination ? `  •  Backup: ${data.job_backup_destination}` : ""}`;
    $("txSinglePct").textContent = `${pct}%`;
    $("txSingleSpeed").textContent = data.paused ? "Pausado" : formatSpeed(data.speed_bps);
    $("txSingleEta").textContent = data.paused ? "Em pausa" : formatEta(data.eta_seconds);
    $("txSingleItems").textContent = `${data.files_completed} / ${data.total_files}`;
    $("txSingleVolume").textContent = `${formatBytes(data.bytes_copied)} / ${formatBytes(data.total_bytes)}`;
    $("txSinglePeak").textContent = `Média: ${formatSpeed(data.avg_speed_bps)} • Pico: ${formatSpeed(data.peak_speed_bps)}`;
    $("txSingleCurFile").textContent = data.current_file || "—";
    $("txSingleCurDest").textContent = data.current_dest || "—";
    $("btnSinglePause").textContent = pauseText;
  } else {
    $("txQueueOverallHeading").textContent = `Descarga ${data.queue_index} de ${data.queue_total} em andamento — próxima inicia automaticamente após conferência 100%`;
    $("txQueueOverallPct").textContent = `${Math.round(data.queue_percent || 0)}% geral`;
    $("txQueueOverallMeta").textContent = `${formatBytes(data.queue_bytes_done)} de ${formatBytes(data.queue_bytes_total)} • ${data.paused ? "Em pausa" : formatEtaShort(data.queue_eta_seconds)}`;
    $("txQueueOverallBar").style.width = `${Math.min(100, data.queue_percent || 0)}%`;

    $("txActiveKicker").textContent = `EXECUTANDO AGORA (#${data.queue_index} DE ${data.queue_total})`;
    $("txActiveTitle").textContent = `${data.job_source_label} → ${shortFolderName(data.job_destination)}${bkpNote}`;
    $("txActivePct").textContent = `${pct}%`;
    $("txActiveSpeed").textContent = data.paused ? "Pausado" : formatSpeed(data.speed_bps);
    $("txActiveEta").textContent = data.paused ? "Em pausa" : formatEta(data.eta_seconds);
    $("txActiveItems").textContent = `${data.files_completed} / ${data.total_files}`;
    $("txActiveVolume").textContent = formatBytes(data.bytes_copied);
    $("txActiveGraphLabel").textContent = `Gráfico de velocidade (Descarga #${data.queue_index})`;
    $("txActivePeak").textContent = `Pico: ${formatSpeed(data.peak_speed_bps)}`;
    $("txActiveCurFile").textContent = data.current_file || "—";
    $("txActiveCurDest").textContent = data.current_dest || "—";
    $("btnMultiPause").textContent = pauseText;
    $("btnMultiSkip").textContent = `⏭ Pular #${data.queue_index}`;
  }
}

function redrawActiveTransferChart() {
  const jobs = (AppState.queue && AppState.queue.jobs) || [];
  const canvasId = jobs.length >= 2 ? "txQueueSpeedCanvas" : "txSingleSpeedCanvas";
  drawSpeedChart(
    canvasId,
    AppState.speedPoints || [],
    AppState.peakSpeedMBs,
    AppState.queue.paused,
    AppState.currentPercent || 0,
    AppState.currentSpeedMBs || 0
  );
}

window.onQueueComplete = async function (summary) {
  AppState.queue.running = false;
  AppState.queue.paused = false;
  AppState.lastQueueSummary = summary;
  AppState.lastProgressData = null;
  stopOffersRotation();

  $("liveQueueStrip").classList.add("hidden");
  $("monitorPill").classList.remove("running");

  // Refresh drives, history and state
  AppState.drives = await api().list_drives();
  const st = await api().get_state();
  AppState.history = st.history || [];
  AppState.prefixSequences = st.prefix_sequences || {};
  AppState.queue = await api().queue_get_state();
  renderHistoryCount();
  renderDrives();
  renderQueueBadgesAndPreQueue();
  await refreshSuggestedStartNumber(true);

  // Sync Minimalist Mode completed state
  const jobs = summary.jobs || [];
  const mountedDrives = jobs.filter(
    (j) =>
      j.source_drive_id &&
      !j.auto_ejected &&
      AppState.drives.some(
        (d) =>
          d.path === j.source_drive_id ||
          d.letter.toUpperCase() === j.source_drive_id.toUpperCase()
      )
  );
  AppState.miniState = {
    mode: "done_queue",
    title: jobs.length === 1 ? jobs[0].source_label : `Eder Imports • Fila (${summary.done_jobs}/${summary.total_jobs})`,
    subtitle: summary.all_ok ? "Conferência 100% OK" : "Verifique os arquivos",
    percent: 100,
    speedText: "",
    etaText: "",
    countText: "",
    paused: false,
    ok: Boolean(summary.all_ok),
    doneTitle: summary.all_ok ? "Descarga concluída!" : "Descarga com pendências",
    doneSub: `${summary.verified_count}/${summary.expected_count} arquivos • ${formatBytes(summary.total_bytes_verified)}`,
    ejectDriveId: mountedDrives.length === 1 ? mountedDrives[0].source_drive_id : "",
    ejectLabel: mountedDrives.length === 1 ? mountedDrives[0].source_drive_id : "",
  };
  if (AppState.isMinimalMode) renderMiniModeUI();

  // If user is currently in the Wizard configuring another card, notify politely instead of stealing screen
  if (AppState.viewMode === "wizard" && AppState.activeSourcePath) {
    updateWizardNavigation();
    showBanner(
      summary.all_ok
        ? `✓ Descarga anterior concluída e verificada (${summary.verified_count}/${summary.expected_count} arquivos OK)!`
        : `⚠ Descarga anterior finalizada com ${summary.missing_count} pendências. Clique em "Fila" para ver.`,
      !summary.all_ok
    );
    return;
  }

  openResultModal(summary);
};

function openResultModal(summary) {
  if (!summary) return;
  const jobs = summary.jobs || [];
  const banner = $("resBanner");
  const icon = $("resIcon");

  if (summary.all_ok) {
    banner.className = "result-banner success";
    icon.textContent = "✓";
    $("resTitle").textContent =
      jobs.length > 1
        ? `Fila concluída e verificada! (${summary.done_jobs}/${summary.total_jobs} cartões)`
        : "Descarga finalizada e verificada!";
    $("resSubtitle").textContent = `Conferência 100% OK: ${summary.verified_count}/${summary.expected_count} arquivos confirmados (${formatBytes(summary.total_bytes_verified)}).`;
  } else {
    banner.className = "result-banner mismatch";
    icon.textContent = "!";
    $("resTitle").textContent = summary.cancelled ? "Descarga cancelada pelo usuário" : "Divergência detectada na conferência!";
    $("resSubtitle").textContent = `${summary.verified_count} de ${summary.expected_count} arquivos confirmados. Faltam ${summary.missing_count}.`;
  }

  $("resPerfStats").textContent = `Tempo total: ${formatDuration(summary.elapsed_seconds)} • Velocidade média: ${formatSpeed(summary.avg_speed_bps)} • ${formatBytes(summary.total_bytes_verified)}`;

  renderResultJobsList(jobs);

  // Missing items list across jobs
  const allMissing = [];
  jobs.forEach((j) => {
    (j.missing_items || []).forEach((m) => allMissing.push({ ...m, card: j.source_label }));
  });
  if (allMissing.length > 0) {
    $("resMissingPanel").classList.remove("hidden");
    $("resMissingTitle").textContent = `${allMissing.length} ${allMissing.length === 1 ? "arquivo faltante" : "arquivos faltantes"}`;
    const ml = $("resMissingList");
    ml.innerHTML = "";
    allMissing.slice(0, 60).forEach((m) => {
      const div = document.createElement("div");
      div.className = "missing-item mono";
      div.innerHTML = `<span class="truncate">${escapeHtml(m.source_name)}</span><span style="color:#fca5a5">${escapeHtml(m.reason)}</span>`;
      ml.appendChild(div);
    });
    $("btnResRetryMissing").classList.remove("hidden");
    $("btnResRetryMissing").textContent = `Refazer cópia dos arquivos faltantes (${allMissing.length})`;
  } else {
    $("resMissingPanel").classList.add("hidden");
    $("btnResRetryMissing").classList.add("hidden");
  }

  $("resultModal").classList.remove("hidden");
}

function renderResultJobsList(jobs) {
  const list = $("resJobsList");
  list.innerHTML = "";
  const mountedDrives = [];

  jobs.forEach((j, idx) => {
    const isOk = j.status === "done" && j.missing_count === 0;
    const stillMounted = Boolean(
      j.source_drive_id &&
        !j.auto_ejected &&
        AppState.drives.some(
          (d) =>
            d.path === j.source_drive_id ||
            d.letter.toUpperCase() === j.source_drive_id.toUpperCase()
        )
    );
    if (stillMounted) mountedDrives.push(j.source_drive_id);

    const ejectShort = shortFolderName(j.source_drive_id) || j.source_label;
    const row = document.createElement("div");
    row.className = `qres-row ${isOk ? "ok" : "err"}`;
    const ejectHtml = j.auto_ejected
      ? `<span style="color:#4ade80;font-weight:700;font-size:12.5px;">✓ Ejetado</span>`
      : stillMounted
      ? `<button class="btn-eject-sm">⏏ Ejetar ${escapeHtml(ejectShort)}</button>`
      : "";

    row.innerHTML = `
      <div style="min-width:0;flex:1;">
        <div style="font-size:14px;font-weight:800;color:#fff;">
          ${jobs.length > 1 ? `${idx + 1}. ` : ""}${escapeHtml(j.source_label)}
          <span class="mono" style="font-size:12px;color:${isOk ? "#4ade80" : "#fca5a5"};margin-left:8px;">
            ${isOk ? `✓ ${j.verified_count}/${j.expected_count} OK` : `${j.verified_count}/${j.expected_count} (${j.status})`}
          </span>
        </div>
        <div class="mono truncate" style="font-size:12px;color:var(--text-secondary);margin-top:3px;">
          ${escapeHtml(j.destination)}${j.backup_destination ? `  +  Backup` : ""}
        </div>
      </div>
      <div class="qres-row-actions">
        ${ejectHtml}
        <button class="btn-sec-sm btn-open-dest">Abrir Pasta</button>
        ${j.backup_destination ? `<button class="btn-sec-sm btn-open-bkp">Backup</button>` : ""}
      </div>
    `;

    row.querySelector(".btn-open-dest").addEventListener("click", () => api().open_in_explorer(j.destination));
    const bkpBtn = row.querySelector(".btn-open-bkp");
    if (bkpBtn) bkpBtn.addEventListener("click", () => api().open_in_explorer(j.backup_destination));

    const ejBtn = row.querySelector(".btn-eject-sm");
    if (ejBtn) {
      ejBtn.addEventListener("click", async () => {
        ejBtn.disabled = true;
        ejBtn.textContent = "Ejetando...";
        const res = await api().eject_drive(j.source_drive_id);
        showBanner(res.message, !res.ok);
        if (res.ok) {
          j.auto_ejected = true;
          AppState.drives = await api().list_drives();
          renderDrives();
          renderResultJobsList(jobs);
        } else {
          ejBtn.disabled = false;
          ejBtn.textContent = `⏏ Ejetar ${j.source_drive_id}`;
        }
      });
    }

    list.appendChild(row);
  });

  const btnAll = $("btnResEjectAll");
  if (mountedDrives.length > 0) {
    btnAll.classList.remove("hidden");
    btnAll.disabled = false;
    $("btnResEjectAllText").textContent =
      mountedDrives.length === 1
        ? `Ejetar Cartão (${shortFolderName(mountedDrives[0]) || mountedDrives[0]}) com Segurança`
        : `Ejetar Todos os ${mountedDrives.length} Cartões Restantes`;
  } else {
    btnAll.classList.add("hidden");
  }
}

/* ---------------- Windows-Style Progressive Speed Chart Renderer ---------------- */

function drawSpeedChart(canvasId, points, peakMBs, isPaused, percent, currentSpeedMBs) {
  const canvas = $(canvasId);
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(280, Math.floor(rect.width));
  const h = Math.max(106, Math.floor(rect.height));

  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.scale(dpr, dpr);

  ctx.fillStyle = "#0d0f16";
  ctx.fillRect(0, 0, w, h);

  const pct = Math.max(0, Math.min(100, Number(percent) || 0));
  const progX = (pct / 100) * w;
  const padTop = 18;
  const padBottom = 10;
  const plotH = Math.max(40, h - padTop - padBottom);

  const speeds = (points || []).map((p) => Number(p.speed) || 0);
  const maxObserved = Math.max(10, peakMBs || 0, currentSpeedMBs || 0, ...speeds);
  const yMax = Math.ceil((maxObserved * 1.18) / 10) * 10;

  ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
  ctx.lineWidth = 1;
  for (let i = 1; i <= 3; i++) {
    const y = Math.round((h * i) / 4) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.05)";
  for (let q = 1; q <= 3; q++) {
    const x = Math.round((w * q) / 4) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  ctx.restore();

  const accentStroke = isPaused ? "#f59e0b" : "#4ade80";
  const accentBar = isPaused ? "#f59e0b" : "#22c55e";

  if (progX > 1) {
    const bgGrad = ctx.createLinearGradient(0, 0, progX, 0);
    if (isPaused) {
      bgGrad.addColorStop(0, "rgba(245, 158, 11, 0.11)");
      bgGrad.addColorStop(1, "rgba(245, 158, 11, 0.20)");
    } else {
      bgGrad.addColorStop(0, "rgba(22, 163, 74, 0.13)");
      bgGrad.addColorStop(1, "rgba(34, 197, 94, 0.22)");
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, progX, h);

    const pts = [];
    if (points && points.length > 0) {
      for (const pt of points) {
        const px = Math.min(progX, Math.max(0, (Number(pt.pct) / 100) * w));
        const clamped = Math.max(0, Math.min(yMax, Number(pt.speed) || 0));
        const py = padTop + plotH - (clamped / yMax) * plotH;
        pts.push({ x: px, y: py });
      }
    }
    const tipSpeed = Math.max(0, Math.min(yMax, Number(currentSpeedMBs) || 0));
    const tipY = padTop + plotH - (tipSpeed / yMax) * plotH;
    if (pts.length === 0) {
      pts.push({ x: 0, y: tipY }, { x: progX, y: tipY });
    } else {
      if (pts[0].x > 1) pts.unshift({ x: 0, y: pts[0].y });
      if (pts[pts.length - 1].x < progX - 0.5) pts.push({ x: progX, y: tipY });
    }

    ctx.beginPath();
    ctx.moveTo(pts[0].x, h);
    for (const p of pts) ctx.lineTo(p.x, p.y);
    ctx.lineTo(progX, h);
    ctx.closePath();

    const curveGrad = ctx.createLinearGradient(0, padTop, 0, h);
    if (isPaused) {
      curveGrad.addColorStop(0, "rgba(245, 158, 11, 0.48)");
      curveGrad.addColorStop(1, "rgba(245, 158, 11, 0.08)");
    } else {
      curveGrad.addColorStop(0, "rgba(34, 197, 94, 0.52)");
      curveGrad.addColorStop(1, "rgba(22, 163, 74, 0.10)");
    }
    ctx.fillStyle = curveGrad;
    ctx.fill();

    ctx.beginPath();
    pts.forEach((p, idx) => {
      if (idx === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.strokeStyle = accentStroke;
    ctx.lineWidth = 2.6;
    ctx.lineJoin = "round";
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, progX, h);
    ctx.clip();
    const wmFontSize = Math.round(Math.max(36, Math.min(82, h * 0.62)));
    ctx.font = `900 ${wmFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = isPaused ? "rgba(253, 230, 138, 0.28)" : "rgba(187, 247, 208, 0.26)";
    ctx.fillText(`${Math.round(pct)}%`, progX / 2, h * 0.56);
    ctx.restore();

    ctx.fillStyle = accentBar;
    ctx.fillRect(0, h - 4, progX, 4);

    const lineX = Math.min(w - 1.5, Math.max(1.5, progX));
    ctx.strokeStyle = accentStroke;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(lineX, 0);
    ctx.lineTo(lineX, h);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(lineX, tipY, 5, 0, Math.PI * 2);
    ctx.fillStyle = isPaused ? "#fde68a" : "#86efac";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = isPaused ? "#451a03" : "#052e16";
    ctx.stroke();

    const badgeTxt = isPaused ? "Pausado" : `${Math.round(currentSpeedMBs || 0)} MB/s`;
    ctx.font = '800 11.5px Menlo, Consolas, monospace';
    const txtW = ctx.measureText(badgeTxt).width;
    const badgeW = Math.ceil(txtW + 18);
    const badgeH = 22;
    const placeLeft = lineX + 10 + badgeW > w - 8;
    const bx = placeLeft ? Math.max(8, lineX - 10 - badgeW) : Math.min(w - badgeW - 8, lineX + 10);
    const by = 10;

    ctx.fillStyle = isPaused ? "rgba(45, 28, 8, 0.92)" : "rgba(14, 34, 24, 0.92)";
    ctx.strokeStyle = accentBar;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(bx, by, badgeW, badgeH, 6);
    else ctx.rect(bx, by, badgeW, badgeH);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isPaused ? "#fde68a" : "#86efac";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(badgeTxt, bx + badgeW / 2, by + badgeH / 2 + 0.5);
  }

  ctx.font = '700 11px Menlo, Consolas, monospace';
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillStyle = "#7c879f";
  ctx.fillText(`${yMax} MB/s`, 10, 16);
  ctx.fillText("0 MB/s", 10, h - 10);
  ctx.textAlign = "right";
  ctx.fillStyle = "#525d75";
  ctx.fillText("100%", w - 10, h - 10);

  ctx.restore();
}

/* ---------------- Minimalist Mode ---------------- */

function syncMiniIdleState() {
  if (AppState.queue.running) return;
  const pend = AppState.queue.pending_count || 0;
  AppState.miniState = {
    mode: "idle",
    title: AppState.activeSourceLabel || "Eder Imports • Descarga",
    subtitle: pend > 0 ? `${pend} ${pend === 1 ? "cartão" : "cartões"} na fila` : "Pronto para descarregar",
    percent: 0,
    speedText: pend > 0 ? `Fila: ${pend}` : "Pronto",
    etaText: "Clique para expandir",
    countText: AppState.activeSourceLabel ? "Aguardando início" : "Nenhum cartão selecionado",
    paused: false,
    ok: true,
    doneTitle: "",
    doneSub: "",
    ejectDriveId: "",
    ejectLabel: "",
  };
  renderMiniModeUI();
}

function renderMiniModeUI() {
  const shell = $("miniModeShell");
  if (!shell) return;
  const ms = AppState.miniState;

  $("miniTitle").textContent = ms.title || "Eder Imports • Descarga";
  $("miniSubtitle").textContent = ms.subtitle || "";

  const isDone = ms.mode === "done_queue";
  shell.classList.toggle("done", isDone && ms.ok);
  shell.classList.toggle("warn", isDone && !ms.ok);

  $("miniProgressView").classList.toggle("hidden", isDone);
  $("miniDoneView").classList.toggle("hidden", !isDone);

  if (!isDone) {
    $("miniPct").textContent = `${Math.round(ms.percent || 0)}%`;
    $("miniSpeed").textContent = ms.speedText || "Pronto";
    $("miniEta").textContent = ms.etaText || "";
    const fill = $("miniProgressFill");
    fill.style.width = `${Math.min(100, Math.max(0, ms.percent || 0))}%`;
    fill.classList.toggle("paused", Boolean(ms.paused));
    $("miniCountText").textContent = ms.countText || "";
  } else {
    const chk = $("miniDoneIcon");
    chk.textContent = ms.ok ? "✓" : "!";
    chk.classList.toggle("warn", !ms.ok);
    $("miniDoneTitle").textContent = ms.doneTitle || "Descarga concluída!";
    $("miniDoneSub").textContent = ms.doneSub || "";

    const btnEj = $("btnMiniEject");
    if (ms.ejectDriveId) {
      btnEj.classList.remove("hidden");
      btnEj.disabled = false;
      $("btnMiniEjectText").textContent = `Ejetar ${ms.ejectLabel || ms.ejectDriveId}`;
    } else {
      btnEj.classList.add("hidden");
    }
  }
}

async function enterMinimalMode() {
  if (AppState.isTogglingMinimal || AppState.isMinimalMode || !api()) return;
  AppState.isTogglingMinimal = true;
  try {
    AppState.isMinimalMode = true;
    stopOffersRotation();
    document.body.classList.add("minimal-mode");
    $("miniModeShell").classList.remove("hidden");
    renderMiniModeUI();
    await api().set_minimal_mode(true);
  } catch (_) {
  } finally {
    AppState.isTogglingMinimal = false;
  }
}

async function exitMinimalMode() {
  if (AppState.isTogglingMinimal || !api()) return;
  if (!AppState.isMinimalMode && !document.body.classList.contains("minimal-mode")) return;
  AppState.isTogglingMinimal = true;
  try {
    AppState.isMinimalMode = false;
    $("miniModeShell").classList.add("hidden");
    document.body.classList.remove("minimal-mode");
    await api().set_minimal_mode(false);
    const redraw = () => {
      if (AppState.viewMode === "transfer") {
        renderTransferWorkspace();
        ensureStoreOffersLoadedAndRotate();
        redrawActiveTransferChart();
      }
    };
    requestAnimationFrame(redraw);
    setTimeout(redraw, 140);
  } catch (_) {
    AppState.isMinimalMode = false;
    $("miniModeShell").classList.add("hidden");
    document.body.classList.remove("minimal-mode");
  } finally {
    AppState.isTogglingMinimal = false;
  }
}

/* ---------------- Live Store Offers Showcase (www.ederimports.com) ---------------- */

const StoreOffersState = {
  offers: [],
  siteUrl: "https://www.ederimports.com",
  lastCameraHint: null,
  singlePage: 0,
  queueIndex: 0,
  timerId: null,
  elapsedMs: 0,
  hovered: false,
  ROTATE_MS: 9000,
  TICK_MS: 150,
};

function getActiveCameraHintForOffers() {
  const jobs = (AppState.queue && AppState.queue.jobs) || [];
  const running = jobs.find((j) => j.status === "running") || jobs[0];
  if (running) {
    return [running.camera_model || "", running.source_label || ""].filter(Boolean).join(" ");
  }
  if (AppState.scan && AppState.scan.camera_model) {
    return AppState.scan.camera_model;
  }
  return AppState.activeSourceLabel || "";
}

async function ensureStoreOffersLoadedAndRotate() {
  if (!api() || !api().get_store_offers) return;
  const hint = getActiveCameraHintForOffers();
  if (StoreOffersState.offers.length === 0 || StoreOffersState.lastCameraHint !== hint) {
    try {
      const res = await api().get_store_offers(hint, 18);
      if (res && res.ok && Array.isArray(res.offers) && res.offers.length > 0) {
        StoreOffersState.offers = res.offers;
        StoreOffersState.siteUrl = res.site_url || "https://www.ederimports.com";
        StoreOffersState.lastCameraHint = hint;
        StoreOffersState.singlePage = 0;
        StoreOffersState.queueIndex = 0;
      }
    } catch (_) {}
  }

  const hasOffers = StoreOffersState.offers.length > 0;
  if ($("txSingleOffersPanel")) $("txSingleOffersPanel").classList.toggle("hidden", !hasOffers);
  if ($("txQueueOffersPanel")) $("txQueueOffersPanel").classList.toggle("hidden", !hasOffers);

  if (hasOffers) {
    renderSingleOffersPage();
    renderQueueOfferSlide();
    startOffersRotation();
  }
}

function startOffersRotation() {
  stopOffersRotation();
  if (AppState.viewMode !== "transfer" || AppState.isMinimalMode || StoreOffersState.offers.length <= 1) {
    return;
  }
  StoreOffersState.elapsedMs = 0;
  StoreOffersState.timerId = setInterval(() => {
    if (AppState.viewMode !== "transfer" || AppState.isMinimalMode) {
      stopOffersRotation();
      return;
    }
    if (StoreOffersState.hovered) return;
    StoreOffersState.elapsedMs += StoreOffersState.TICK_MS;
    if (StoreOffersState.elapsedMs >= StoreOffersState.ROTATE_MS) {
      StoreOffersState.elapsedMs = 0;
      advanceOffers(1);
    }
  }, StoreOffersState.TICK_MS);
}

function stopOffersRotation() {
  if (StoreOffersState.timerId) {
    clearInterval(StoreOffersState.timerId);
    StoreOffersState.timerId = null;
  }
}

function advanceOffers(delta) {
  const total = StoreOffersState.offers.length;
  if (total === 0) return;
  const jobs = (AppState.queue && AppState.queue.jobs) || [];
  const isMulti = jobs.length >= 2;
  if (isMulti) {
    StoreOffersState.queueIndex = (StoreOffersState.queueIndex + delta + total) % total;
    renderQueueOfferSlide();
  } else {
    const pages = Math.max(1, Math.ceil(total / 3));
    StoreOffersState.singlePage = (StoreOffersState.singlePage + delta + pages) % pages;
    renderSingleOffersPage();
  }
  StoreOffersState.elapsedMs = 0;
}

function openOfferUrl(url) {
  if (!url || !api()) return;
  api().open_external_url(url);
}

function renderSingleOffersPage() {
  const grid = $("txSingleOffersGrid");
  const dotsWrap = $("txSingleOffersDots");
  if (!grid) return;

  const offers = StoreOffersState.offers;
  if (!offers.length) {
    grid.innerHTML = "";
    return;
  }

  const perPage = 3;
  const totalPages = Math.max(1, Math.ceil(offers.length / perPage));
  StoreOffersState.singlePage = Math.max(0, Math.min(totalPages - 1, StoreOffersState.singlePage));

  if (dotsWrap) {
    dotsWrap.innerHTML = "";
    const maxDots = Math.min(totalPages, 6);
    for (let i = 0; i < maxDots; i++) {
      const dot = document.createElement("span");
      dot.className = `offers-dot${i === StoreOffersState.singlePage % maxDots ? " active" : ""}`;
      dot.addEventListener("click", () => {
        StoreOffersState.singlePage = i;
        StoreOffersState.elapsedMs = 0;
        renderSingleOffersPage();
      });
      dotsWrap.appendChild(dot);
    }
  }

  const startIdx = StoreOffersState.singlePage * perPage;
  const slice = [];
  for (let i = 0; i < Math.min(perPage, offers.length); i++) {
    slice.push(offers[(startIdx + i) % offers.length]);
  }

  grid.innerHTML = "";
  slice.forEach((p) => {
    const card = document.createElement("div");
    card.className = `offer-card${p.is_smart ? " smart" : ""}`;
    const badgeHtml = p.smart_badge
      ? `<span class="offer-smart-tag${p.is_smart ? "" : " subtle"}">${escapeHtml(p.smart_badge)}</span>`
      : "";
    card.innerHTML = `
      <div class="offer-img-box" title="Abrir ${escapeHtml(p.nome)} em www.ederimports.com">
        <img src="${escapeHtml(p.imagem_url)}" alt="${escapeHtml(p.nome)}" loading="eager" />
      </div>
      <div class="offer-info">
        <div class="offer-tags">
          ${badgeHtml}
          <span class="offer-cat-tag">${escapeHtml(p.categoria)}</span>
        </div>
        <div class="offer-name" title="${escapeHtml(p.nome)}">${escapeHtml(p.nome)}</div>
        <div class="offer-bottom-row">
          <div class="offer-price mono">${escapeHtml(p.preco_fmt)}</div>
          <div class="offer-actions">
            <button class="offer-btn-site">Ver ↗</button>
            <button class="offer-btn-wa">WhatsApp</button>
          </div>
        </div>
      </div>
    `;

    const img = card.querySelector("img");
    img.addEventListener("error", () => {
      const box = card.querySelector(".offer-img-box");
      if (box) box.innerHTML = `<div class="offer-img-fallback">${escapeHtml(p.marca || "Eder Imports")}</div>`;
    });

    card.querySelector(".offer-img-box").addEventListener("click", () => openOfferUrl(p.produto_url));
    card.querySelector(".offer-name").addEventListener("click", () => openOfferUrl(p.produto_url));
    card.querySelector(".offer-btn-site").addEventListener("click", () => openOfferUrl(p.produto_url));
    card.querySelector(".offer-btn-wa").addEventListener("click", () => openOfferUrl(p.whatsapp_url));
    grid.appendChild(card);
  });
}

function renderQueueOfferSlide() {
  const body = $("txQueueOfferBody");
  const counter = $("txQueueOffersCounter");
  if (!body) return;

  const offers = StoreOffersState.offers;
  if (!offers.length) {
    body.innerHTML = "";
    return;
  }

  const idx = ((StoreOffersState.queueIndex % offers.length) + offers.length) % offers.length;
  StoreOffersState.queueIndex = idx;
  const p = offers[idx];

  if (counter) counter.textContent = `${idx + 1}/${offers.length}`;

  const badgeText = p.smart_badge
    ? `${p.smart_badge} • ${p.categoria}`
    : `OFERTA EM DESTAQUE • ${p.categoria}`;

  body.innerHTML = `
    <div class="os-img" title="Abrir ${escapeHtml(p.nome)} em www.ederimports.com">
      <img src="${escapeHtml(p.imagem_url)}" alt="${escapeHtml(p.nome)}" loading="eager" />
    </div>
    <div class="os-info">
      <span class="os-badge">${escapeHtml(badgeText)}</span>
      <div class="os-name" title="${escapeHtml(p.nome)}">${escapeHtml(p.nome)}</div>
    </div>
    <div class="os-cta-col">
      <div class="os-price mono">${escapeHtml(p.preco_fmt)}</div>
      <div class="os-btns">
        <button class="offer-btn-site">Ver ↗</button>
        <button class="offer-btn-wa">WhatsApp</button>
      </div>
    </div>
  `;

  const img = body.querySelector("img");
  img.addEventListener("error", () => {
    const box = body.querySelector(".os-img");
    if (box) box.innerHTML = `<div class="offer-img-fallback">${escapeHtml(p.marca || "Eder Imports")}</div>`;
  });

  body.querySelector(".os-img").addEventListener("click", () => openOfferUrl(p.produto_url));
  body.querySelector(".os-name").addEventListener("click", () => openOfferUrl(p.produto_url));
  body.querySelector(".offer-btn-site").addEventListener("click", () => openOfferUrl(p.produto_url));
  body.querySelector(".offer-btn-wa").addEventListener("click", () => openOfferUrl(p.whatsapp_url));
}

function bindStoreOffersEvents() {
  if ($("btnSingleOffersPrev")) $("btnSingleOffersPrev").addEventListener("click", () => advanceOffers(-1));
  if ($("btnSingleOffersNext")) $("btnSingleOffersNext").addEventListener("click", () => advanceOffers(1));
  if ($("btnSingleOffersSite")) $("btnSingleOffersSite").addEventListener("click", () => openOfferUrl(StoreOffersState.siteUrl));

  if ($("btnQueueOffersPrev")) $("btnQueueOffersPrev").addEventListener("click", () => advanceOffers(-1));
  if ($("btnQueueOffersNext")) $("btnQueueOffersNext").addEventListener("click", () => advanceOffers(1));
  if ($("btnQueueOffersSite")) $("btnQueueOffersSite").addEventListener("click", () => openOfferUrl(StoreOffersState.siteUrl));

  [$("txSingleOffersPanel"), $("txQueueOffersPanel")].forEach((panel) => {
    if (!panel) return;
    panel.addEventListener("mouseenter", () => {
      StoreOffersState.hovered = true;
    });
    panel.addEventListener("mouseleave", () => {
      StoreOffersState.hovered = false;
    });
  });
}

function bindWindowResizeHandles() {
  const handles = document.querySelectorAll(".resize-handle[data-resize]");
  if (!handles.length) return;

  let activeEdge = null;
  let activeEl = null;
  let activePointerId = null;
  let rafId = null;

  const scheduleUpdate = () => {
    if (rafId || !activeEdge) return;
    rafId = requestAnimationFrame(async () => {
      rafId = null;
      if (!activeEdge || !api() || !api().update_window_resize) return;
      try {
        await api().update_window_resize();
      } catch (_) {}
    });
  };

  const finishResize = async () => {
    if (!activeEdge) return;
    activeEdge = null;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (activeEl && activePointerId !== null) {
      try {
        activeEl.releasePointerCapture(activePointerId);
      } catch (_) {}
    }
    activeEl = null;
    activePointerId = null;
    document.body.style.userSelect = "";
    try {
      if (api() && api().end_window_resize) await api().end_window_resize();
    } catch (_) {}
    if (AppState.viewMode === "transfer" && !AppState.isMinimalMode) {
      redrawActiveTransferChart();
    }
  };

  handles.forEach((el) => {
    el.addEventListener("pointerdown", async (e) => {
      if (e.button !== 0 || AppState.isMinimalMode || document.body.classList.contains("is-maximized")) return;
      if (!api() || !api().start_window_resize) return;
      e.preventDefault();
      e.stopPropagation();
      const edge = el.dataset.resize;
      const res = await api().start_window_resize(edge);
      if (!res || !res.ok) return;
      activeEdge = edge;
      activeEl = el;
      activePointerId = e.pointerId;
      document.body.style.userSelect = "none";
      try {
        el.setPointerCapture(e.pointerId);
      } catch (_) {}
    });

    el.addEventListener("pointermove", (e) => {
      if (!activeEdge || activeEl !== el) return;
      e.preventDefault();
      scheduleUpdate();
    });

    el.addEventListener("pointerup", () => finishResize());
    el.addEventListener("pointercancel", () => finishResize());
  });

  window.addEventListener("blur", () => finishResize());
}

/* ---------------- Built-in Auto-Updater ---------------- */

function openUpdateModal(info) {
  if (!info) return;
  AppState.updateInfo = info;
  $("aboutModal").classList.add("hidden");
  $("updateModalTitle").textContent = `Nova versão v${info.latest_version} disponível!`;
  $("updateVersionDiff").textContent = `v${AppState.version.split(" ")[0]} → v${info.latest_version}`;

  const notesList = $("updateNotesList");
  notesList.innerHTML = "";
  const notes = info.release_notes && info.release_notes.length > 0
    ? info.release_notes
    : ["Melhorias de desempenho, estabilidade e novos recursos."];
  notes.forEach((n) => {
    const li = document.createElement("li");
    li.textContent = n;
    notesList.appendChild(li);
  });

  $("updateProgressWrap").classList.add("hidden");
  $("updateStatusMsg").classList.add("hidden");
  $("btnDownloadAndInstallUpdate").disabled = false;
  $("btnDownloadAndInstallUpdate").textContent = "⬇ Atualizar agora";
  $("btnCloseUpdateModal").textContent = "Depois";
  $("updateModal").classList.remove("hidden");
}

async function checkForUpdates(silent = false) {
  if (!api() || !api().check_for_updates) return;
  const statusEl = $("aboutUpdateStatus");
  const checkBtn = $("btnCheckUpdatesNow");
  if (!silent) {
    if (checkBtn) checkBtn.disabled = true;
    if (statusEl) statusEl.textContent = "Verificando atualizações...";
  }
  try {
    const info = await api().check_for_updates(Boolean(silent));
    if (!info || !info.ok) {
      if (!silent && statusEl) {
        statusEl.textContent = (info && info.error) || "Sem conexão com a internet no momento.";
      }
      return;
    }
    AppState.updateInfo = info;
    if (info.has_update) {
      const topBtn = $("btnUpdateAvailable");
      if (topBtn) {
        $("btnUpdateAvailableText").textContent = `Nova v${info.latest_version}`;
        topBtn.classList.remove("hidden");
      }
      if (statusEl) {
        statusEl.textContent = `⬆ Nova versão v${info.latest_version} disponível!`;
      }
      if (!silent) openUpdateModal(info);
    } else if (!silent && statusEl) {
      statusEl.textContent = `✓ Você já está na versão mais recente (v${AppState.version.split(" ")[0]}).`;
    }
  } catch (_) {
    if (!silent && statusEl) {
      statusEl.textContent = "Não foi possível verificar atualizações agora.";
    }
  } finally {
    if (!silent && checkBtn) checkBtn.disabled = false;
  }
}

window.onUpdateProgress = function (data) {
  $("updateProgressWrap").classList.remove("hidden");
  const pct = Math.round(data.percent || 0);
  $("updateProgressPct").textContent = `${pct}%`;
  $("updateProgressBar").style.width = `${Math.min(100, pct)}%`;
  const dl = formatBytes(data.bytes_downloaded || 0);
  const tot = data.total_bytes ? formatBytes(data.total_bytes) : "calculando...";
  $("updateProgressBytes").textContent = `${dl} / ${tot}`;
};

window.onUpdateDone = function (data) {
  AppState.isDownloadingUpdate = false;
  const msg = $("updateStatusMsg");
  msg.classList.remove("hidden", "err");
  if (data && data.ok) {
    $("updateProgressLabel").textContent = "Download concluído!";
    $("updateProgressPct").textContent = "100%";
    $("updateProgressBar").style.width = "100%";
    msg.textContent = "✓ Instalador aberto! Siga a tela de instalação para concluir a atualização.";
    $("btnCloseUpdateModal").textContent = "Fechar";
  } else {
    msg.classList.add("err");
    msg.textContent = (data && data.error) || "Falha ao baixar atualização. Use 'Abrir página de download'.";
    $("btnDownloadAndInstallUpdate").disabled = false;
    $("btnDownloadAndInstallUpdate").textContent = "⬇ Tentar novamente";
    $("btnCloseUpdateModal").textContent = "Fechar";
  }
};

/* ---------------- History Modal ---------------- */

function renderHistoryCount() {
  $("historyCountChip").textContent = String((AppState.history || []).length);
}

function openHistoryModal() {
  const list = $("historyList");
  list.innerHTML = "";
  const items = AppState.history || [];
  if (items.length === 0) {
    list.innerHTML = `<div style="text-align:center;padding:24px;color:var(--text-secondary);">Nenhuma descarga registrada ainda.</div>`;
  } else {
    items.forEach((h) => {
      const div = document.createElement("div");
      div.className = "history-item";
      const bkpNote = h.backup_destination ? ` + Backup` : "";
      div.innerHTML = `
        <div style="min-width:0;">
          <div class="history-title truncate">${escapeHtml(h.source_label)} → ${escapeHtml(h.destination)}${bkpNote}</div>
          <div class="history-sub mono">${escapeHtml(h.timestamp)} • ${h.copied_count}/${h.expected_count} arquivos • ${formatBytes(h.total_bytes)}</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
          <span class="${h.verified ? "history-status-ok" : "history-status-warn"}">
            ${h.verified ? "✓ Verificado" : "⚠ Parcial"}
          </span>
          <button class="btn-sec-sm">Usar destino</button>
        </div>
      `;
      div.querySelector("button").addEventListener("click", async () => {
        await setDestination(h.destination);
        $("historyModal").classList.add("hidden");
        showBanner(`Pasta de destino restaurada: ${h.destination}`);
      });
      list.appendChild(div);
    });
  }
  $("historyModal").classList.remove("hidden");
}

/* ---------------- Event Wiring ---------------- */

function bindEvents() {
  // Custom titlebar
  const doToggleMaximize = async () => {
    const res = await api().window_toggle_maximize();
    if (res && typeof res.maximized === "boolean") {
      document.body.classList.toggle("is-maximized", res.maximized);
    }
  };
  $("btnWinMinimal").addEventListener("click", enterMinimalMode);
  $("btnWinMinimize").addEventListener("click", () => api().window_minimize());
  $("btnWinMaximize").addEventListener("click", doToggleMaximize);
  $("btnWinClose").addEventListener("click", () => api().window_close());
  $("winTitlebarDrag").addEventListener("dblclick", doToggleMaximize);

  // Minimalist Mode controls
  $("btnMiniExpand").addEventListener("mousedown", (e) => e.stopPropagation());
  $("btnMiniExpand").addEventListener("click", (e) => { e.stopPropagation(); exitMinimalMode(); });
  $("miniDragHeader").addEventListener("dblclick", (e) => { e.stopPropagation(); exitMinimalMode(); });
  $("miniClickBody").addEventListener("click", exitMinimalMode);
  $("btnMiniDoneExpand").addEventListener("click", (e) => { e.stopPropagation(); exitMinimalMode(); });
  $("btnMiniEject").addEventListener("click", async (e) => {
    e.stopPropagation();
    const driveId = AppState.miniState.ejectDriveId;
    if (!driveId) return;
    $("btnMiniEject").disabled = true;
    $("btnMiniEjectText").textContent = "Ejetando...";
    const res = await api().eject_drive(driveId);
    if (res.ok) {
      AppState.miniState.ejectDriveId = "";
      AppState.miniState.doneSub = `✓ Cartão ${driveId} ejetado com segurança!`;
      AppState.drives = await api().list_drives();
      renderDrives();
      renderMiniModeUI();
    } else {
      $("btnMiniEject").disabled = false;
      $("btnMiniEjectText").textContent = `Ejetar ${driveId}`;
    }
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && AppState.isMinimalMode) exitMinimalMode();
  });

  $("btnCloseBanner").addEventListener("click", hideBanner);

  // Topbar actions
  $("btnToggleQueueView").addEventListener("click", () => {
    if (AppState.queue.running) {
      setViewMode(AppState.viewMode === "transfer" ? "wizard" : "transfer");
    } else if (AppState.lastQueueSummary) {
      openResultModal(AppState.lastQueueSummary);
    } else {
      showBanner("Nenhuma fila em andamento. Avance pelas etapas para iniciar ou programar cartões!");
    }
  });
  $("btnReturnToTransfer").addEventListener("click", () => setViewMode("transfer"));

  $("btnToggleAutoEject").addEventListener("click", async () => {
    AppState.autoEject = !AppState.autoEject;
    renderAutoEjectButton();
    await persistSettings();
    if (AppState.currentStep === 4) syncStep4Context();
    showBanner(
      AppState.autoEject
        ? "Auto-ejetar ativado: cada cartão será ejetado automaticamente ao finalizar 100%."
        : "Auto-ejetar desativado."
    );
  });

  $("btnToggleVoice").addEventListener("click", async () => {
    AppState.voiceEnabled = !AppState.voiceEnabled;
    renderVoiceButton();
    await persistSettings();
    showBanner(AppState.voiceEnabled ? "Avisos de voz ativados." : "Avisos de voz silenciados.");
  });

  const refreshDrivesFn = async () => {
    AppState.drives = await api().list_drives();
    renderDrives();
    showBanner("Lista de cartões e câmeras atualizada.");
  };
  $("btnRefreshDrives").addEventListener("click", refreshDrivesFn);
  $("btnStep1Refresh").addEventListener("click", refreshDrivesFn);

  // Stepper pills click (allow jumping back or forward if valid)
  [1, 2, 3, 4].forEach((n) => {
    $(`stepPill${n}`).addEventListener("click", () => {
      if (n < AppState.currentStep) {
        goToStep(n);
      } else if (n > AppState.currentStep) {
        let ok = true;
        for (let k = 1; k < n; k++) {
          if (!canAdvanceFromStep(k)) { ok = false; break; }
        }
        if (ok) goToStep(n);
      }
    });
  });

  // BIG RED VOLTAR / BIG GREEN AVANÇAR BUTTONS
  $("btnWizardBack").addEventListener("click", () => {
    if (AppState.currentStep > 1) goToStep(AppState.currentStep - 1);
  });

  $("btnWizardNext").addEventListener("click", async () => {
    if (!canAdvanceFromStep(AppState.currentStep)) return;
    if (AppState.currentStep < 4) {
      goToStep(AppState.currentStep + 1);
    } else {
      await startOrEnqueueCurrent();
    }
  });

  // Step 1 controls
  $("btnPickSourceFolder").addEventListener("click", async () => {
    const res = await api().pick_folder("Selecionar pasta de origem (cartão ou diretório)");
    if (res && res.path) {
      const name = res.path.split(/[\\/]/).filter(Boolean).pop() || res.path;
      const driveMatch = AppState.drives.find(
        (d) => d.is_removable && res.path.toUpperCase().startsWith(d.letter.toUpperCase())
      );
      await selectSource(res.path, name, Boolean(driveMatch), driveMatch ? driveMatch.letter : "");
    }
  });

  $("btnRescanSource").addEventListener("click", async () => {
    AppState.drives = await api().list_drives();
    renderDrives();
    if (AppState.activeSourcePath) {
      await selectSource(
        AppState.activeSourcePath,
        AppState.activeSourceLabel,
        AppState.activeSourceIsRemovable,
        AppState.activeSourceDriveLetter
      );
    }
  });

  $("btnEjectSource").addEventListener("click", async () => {
    if (!AppState.activeSourceDriveLetter) return;
    const letter = AppState.activeSourceDriveLetter;
    $("btnEjectSource").disabled = true;
    try {
      const res = await api().eject_drive(letter);
      showBanner(res.message, !res.ok);
      if (res.ok) {
        AppState.drives = await api().list_drives();
        AppState.activeSourcePath = "";
        AppState.activeSourceLabel = "";
        AppState.activeSourceDriveLetter = "";
        AppState.activeSourceIsRemovable = false;
        AppState.scan = null;
        AppState.selectedExts.clear();
        renderDrives();
        renderScanUI();
      }
    } finally {
      $("btnEjectSource").disabled = false;
    }
  });

  $("btnClearPreQueue").addEventListener("click", async () => {
    const res = await api().queue_clear();
    if (res && res.ok) {
      AppState.queue = res.queue;
      renderQueueBadgesAndPreQueue();
      renderDrives();
      showBanner("Fila programada limpa.");
    }
  });

  $("btnStartPreQueue").addEventListener("click", async () => {
    const res = await api().queue_start();
    if (!res || !res.ok) {
      showBanner((res && res.error) || "Não foi possível iniciar a fila.", true);
      return;
    }
    AppState.queue = res.queue;
    AppState.speedSamples = [];
    AppState.speedPoints = [];
    AppState.currentPercent = 0;
    AppState.currentSpeedMBs = 0;
    AppState.peakSpeedMBs = 0;
    AppState.lastActiveJobId = "";
    AppState.lastProgressData = null;
    setViewMode("transfer");
    renderTransferWorkspace();
  });

  // Step 2 controls
  $("btnSelectAllTypes").addEventListener("click", () => {
    if (!AppState.scan || !AppState.scan.groups) return;
    AppState.scan.groups.forEach((g) => AppState.selectedExts.add(g.ext));
    renderScanUI();
    updateSpaceCalculation();
  });
  $("btnClearAllTypes").addEventListener("click", () => {
    AppState.selectedExts.clear();
    renderScanUI();
    updateSpaceCalculation();
  });
  const onDateRangeChange = () => {
    AppState.selectedDates.clear();
    AppState.filterDateFrom = $("filterDateFrom").value || "";
    AppState.filterDateTo = $("filterDateTo").value || "";
    applyDateFilter();
  };
  $("filterDateFrom").addEventListener("change", onDateRangeChange);
  $("filterDateTo").addEventListener("change", onDateRangeChange);
  $("btnClearDateFilter").addEventListener("click", clearDateFilter);

  // Step 3 controls (Destination & Backup)
  $("btnChooseDest").addEventListener("click", async () => {
    const res = await api().pick_folder("Escolher pasta de destino para a descarga", AppState.destination);
    if (res && res.path) await setDestination(res.path);
  });
  $("btnOpenDestExplorer").addEventListener("click", () => {
    if (AppState.destination) api().open_in_explorer(AppState.destination);
  });
  $("chkBackupEnabled").addEventListener("change", async (e) => {
    AppState.backupEnabled = e.target.checked;
    updateBackupVisibility();
    if (AppState.backupEnabled && AppState.backupDestination) await refreshBackupDiskSpace();
    await persistSettings();
  });
  $("btnChooseBackup").addEventListener("click", async () => {
    const res = await api().pick_folder(
      "Escolher pasta de backup (2º HD)",
      AppState.backupDestination || AppState.destination
    );
    if (res && res.path) await setBackupDestination(res.path);
  });
  $("btnOpenBackupExplorer").addEventListener("click", () => {
    if (AppState.backupDestination) api().open_in_explorer(AppState.backupDestination);
  });

  // Step 4 controls (Rename + Pre-Queue)
  $("chkRenameEnabled").addEventListener("change", async (e) => {
    AppState.renameEnabled = e.target.checked;
    if (AppState.renameEnabled && AppState.destination && !AppState.renamePrefixEditedForDest) {
      AppState.renamePrefix = folderNameAsPrefix(AppState.destination);
      $("renamePrefix").value = AppState.renamePrefix;
    }
    updateRenameVisibility();
    if (AppState.renameEnabled) {
      AppState.renameManualOverride = false;
      await refreshSuggestedStartNumber(true);
    }
    await persistSettings();
  });
  $("renamePrefix").addEventListener("input", async (e) => {
    const input = e.target;
    const caret = input.selectionStart;
    const cleaned = sanitizePrefixLive(input.value);
    if (input.value !== cleaned) {
      input.value = cleaned;
      if (caret !== null) input.setSelectionRange(caret, caret);
    }
    AppState.renamePrefix = cleaned;
    AppState.renamePrefixEditedForDest = true;
    AppState.renameManualOverride = false;
    await refreshSuggestedStartNumber(true);
    await persistSettings();
  });
  $("renameStartNumber").addEventListener("input", async (e) => {
    const val = Math.max(1, parseInt(e.target.value, 10) || 1);
    AppState.renameStartNumber = val;
    AppState.renameManualOverride = val !== AppState.renameSuggestedStart;
    updateSeqMemoryHint();
    updateRenamePreview();
    await persistSettings();
  });
  $("btnAddAnotherBeforeStart").addEventListener("click", addCurrentBeforeStart);

  // Transfer Workspace controls (Single + TeraCopy Multi)
  $("btnAddQueueFromSingle").addEventListener("click", openWizardForAdditionalQueueItem);
  $("btnAddQueueFromMulti").addEventListener("click", openWizardForAdditionalQueueItem);
  $("btnSingleMinimal").addEventListener("click", enterMinimalMode);
  $("btnMultiMinimal").addEventListener("click", enterMinimalMode);

  const togglePause = async () => {
    if (AppState.queue.paused) await api().queue_resume();
    else await api().queue_pause();
  };
  $("btnSinglePause").addEventListener("click", togglePause);
  $("btnMultiPause").addEventListener("click", togglePause);

  $("btnMultiSkip").addEventListener("click", async () => {
    await api().queue_skip_current();
  });

  const cancelQueue = async () => {
    $("btnSingleCancel").disabled = true;
    $("btnMultiCancel").disabled = true;
    await api().queue_cancel();
    setTimeout(() => {
      $("btnSingleCancel").disabled = false;
      $("btnMultiCancel").disabled = false;
    }, 1000);
  };
  $("btnSingleCancel").addEventListener("click", cancelQueue);
  $("btnMultiCancel").addEventListener("click", cancelQueue);

  // Result Modal controls
  $("btnResRetryMissing").addEventListener("click", async () => {
    const res = await api().queue_retry_missing();
    if (!res || !res.ok) {
      showBanner((res && res.error) || "Não foi possível refazer os faltantes.", true);
      return;
    }
    $("resultModal").classList.add("hidden");
    setViewMode("transfer");
  });

  $("btnResEjectAll").addEventListener("click", async () => {
    const jobs = (AppState.lastQueueSummary && AppState.lastQueueSummary.jobs) || [];
    const toEject = jobs.filter(
      (j) =>
        j.source_drive_id &&
        !j.auto_ejected &&
        AppState.drives.some(
          (d) =>
            d.path === j.source_drive_id ||
            d.letter.toUpperCase() === j.source_drive_id.toUpperCase()
        )
    );
    $("btnResEjectAll").disabled = true;
    for (const j of toEject) {
      const res = await api().eject_drive(j.source_drive_id);
      if (res.ok) j.auto_ejected = true;
    }
    AppState.drives = await api().list_drives();
    renderDrives();
    renderResultJobsList(jobs);
    showBanner("Cartões ejetados com segurança!");
  });

  $("btnResDone").addEventListener("click", async () => {
    $("resultModal").classList.add("hidden");
    await api().queue_clear();
    AppState.queue = await api().queue_get_state();
    AppState.lastQueueSummary = null;
    AppState.activeSourcePath = "";
    AppState.activeSourceLabel = "";
    AppState.activeSourceDriveLetter = "";
    AppState.activeSourceIsRemovable = false;
    AppState.scan = null;
    AppState.selectedExts.clear();
    renderQueueBadgesAndPreQueue();
    renderDrives();
    renderScanUI();
    syncMiniIdleState();
    setViewMode("wizard");
    goToStep(1);
    showBanner(`Destino mantido (${AppState.destination || "pronto"}). Pode inserir o próximo cartão!`);
  });

  // History & About & Auto-Updater & WhatsApp (only Eder Imports + WhatsApp)
  $("btnOpenHistory").addEventListener("click", openHistoryModal);
  $("btnCloseHistory").addEventListener("click", () => $("historyModal").classList.add("hidden"));
  $("btnOpenAbout").addEventListener("click", () => $("aboutModal").classList.remove("hidden"));
  $("btnCloseAbout").addEventListener("click", () => $("aboutModal").classList.add("hidden"));
  const openWhatsApp = () => api().open_external_url("https://wa.me/5565981439896");
  const openStoreSite = () => api().open_external_url("https://www.ederimports.com");
  $("btnFooterWhatsApp").addEventListener("click", openWhatsApp);
  $("btnAboutWhatsApp").addEventListener("click", openWhatsApp);
  if ($("btnFooterSite")) $("btnFooterSite").addEventListener("click", openStoreSite);
  bindStoreOffersEvents();
  bindWindowResizeHandles();

  $("btnUpdateAvailable").addEventListener("click", () => {
    if (AppState.updateInfo) openUpdateModal(AppState.updateInfo);
    else checkForUpdates(false);
  });
  $("btnCheckUpdatesNow").addEventListener("click", () => checkForUpdates(false));
  $("btnDownloadAndInstallUpdate").addEventListener("click", async () => {
    if (AppState.isDownloadingUpdate) return;
    AppState.isDownloadingUpdate = true;
    $("btnDownloadAndInstallUpdate").disabled = true;
    $("btnDownloadAndInstallUpdate").textContent = "Baixando atualização...";
    $("updateProgressWrap").classList.remove("hidden");
    $("updateProgressLabel").textContent = "Baixando instalador...";
    $("updateProgressPct").textContent = "0%";
    $("updateProgressBar").style.width = "0%";
    $("updateStatusMsg").classList.add("hidden");
    $("btnCloseUpdateModal").textContent = "Cancelar download";

    const res = await api().start_update_download();
    if (!res || !res.ok) {
      AppState.isDownloadingUpdate = false;
      const msg = $("updateStatusMsg");
      msg.classList.remove("hidden");
      msg.classList.add("err");
      msg.textContent = (res && res.error) || "Não foi possível iniciar o download.";
      $("btnDownloadAndInstallUpdate").disabled = false;
      $("btnDownloadAndInstallUpdate").textContent = "⬇ Atualizar agora";
      $("btnCloseUpdateModal").textContent = "Fechar";
    }
  });
  $("btnOpenUpdatePage").addEventListener("click", () => {
    const url = (AppState.updateInfo && AppState.updateInfo.page_url) || "https://www.carolinafotografias.com.br/descarga";
    api().open_external_url(url);
  });
  $("btnCloseUpdateModal").addEventListener("click", async () => {
    if (AppState.isDownloadingUpdate) {
      await api().cancel_update_download();
      AppState.isDownloadingUpdate = false;
    }
    $("updateModal").classList.add("hidden");
  });

  window.addEventListener("resize", () => {
    if (AppState.viewMode === "transfer" && !AppState.isMinimalMode) {
      redrawActiveTransferChart();
    }
  });
}

window.addEventListener("pywebviewready", () => {
  bindEvents();
  initApp();
});
