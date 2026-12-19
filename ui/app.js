/* Eder Imports — Descarga Frontend Controller v1.3.0 (pywebview bridge) */

const AppState = {
  version: "1.7.0",
  drives: [],
  activeSourcePath: "",
  activeSourceLabel: "",
  activeSourceIsRemovable: false,
  activeSourceDriveLetter: "",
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

  // Single-card transfer state
  speedSamples: [],
  peakSpeedMBs: 0,
  isTransferring: false,
  isPaused: false,
  lastResultDriveLetter: "",
  lastResultSourceLabel: "",

  // Multi-card queue state
  queue: {
    running: false,
    paused: false,
    pending_count: 0,
    total_count: 0,
    jobs: [],
    space: { all_ok: true, total_files: 0, total_bytes: 0, drives: [] },
  },
  queueDrawerOpen: false,
  queueModalMinimizedForAdd: false,
  queueSpeedSamples: [],
  queuePeakSpeedMBs: 0,
  lastQueueJobId: "",
  lastQueueSummary: null,

  // Minimalist Mode state
  isMinimalMode: false,
  isTogglingMinimal: false,
  // Auto-updater state
  updateInfo: null,
  isDownloadingUpdate: false,
  miniState: {
    mode: "idle", // idle | single | queue | done_single | done_queue
    title: "Eder Imports • Descarga",
    subtitle: "Aguardando transferência...",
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
  if (mbs >= 1) {
    return `${mbs.toFixed(mbs >= 100 ? 0 : 1).replace(".", ",")} MB/s`;
  }
  const kbs = (bps || 0) / 1024;
  return `${kbs.toFixed(0)} KB/s`;
}

function formatEta(seconds) {
  if (seconds === null || seconds === undefined || seconds < 0) return "Calculando...";
  const s = Math.ceil(seconds);
  if (s < 5) return "Quase concluído...";
  if (s < 60) return `Cerca de ${s} segundos`;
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
  const cleaned = sanitizePrefixLive(leaf)
    .replace(/_+/g, "_")
    .replace(/^[._]+|[._]+$/g, "");
  return cleaned || "Descarga";
}

/* ---------------- DOM Shortcuts ---------------- */

const $ = (id) => document.getElementById(id);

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

/* ---------------- API Bridge ---------------- */

function api() {
  return window.pywebview && window.pywebview.api;
}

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
    if (boot.queue) {
      AppState.queue = boot.queue;
    }

    renderDrives();
    renderDestinationUI();
    renderBackupUI();
    renderHistoryCount();
    renderQueueUI();

    if (AppState.destination) {
      AppState.destRestoredFromMemory = true;
      $("memoryBadge").classList.remove("hidden");
      await refreshDiskSpace();
      await refreshSuggestedStartNumber(true);
    }
    if (AppState.backupDestination) {
      await refreshBackupDiskSpace();
    }

    // Automatically select the first detected removable memory card or USB camera
    const firstCard = AppState.drives.find((d) => d.is_removable);
    if (firstCard) {
      api().play_voice("card_detected");
      const isMtp = Boolean(firstCard.path && firstCard.path.startsWith("mtp://"));
      await selectSource(firstCard.path, firstCard.label, true, firstCard.path);
    }
    syncMiniIdleState();
    // Silently check for updates in background 2.5s after launch (zero offline delay!)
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
  // Always default rename prefix to the current destination folder name so old job names never leak in!
  AppState.renamePrefix = AppState.destination
    ? folderNameAsPrefix(AppState.destination)
    : sanitizePrefixLive(st.rename_prefix || "Descarga") || "Descarga";
  AppState.renamePrefixEditedForDest = false;
  AppState.prefixSequences = st.prefix_sequences || {};
  AppState.voiceEnabled = st.voice_enabled !== false;
  AppState.history = st.history || [];

  const key = normalizePrefixKey(AppState.renamePrefix);
  const rememberedSeq = key && AppState.prefixSequences[key];
  AppState.renameStartNumber = rememberedSeq
    ? Number(rememberedSeq)
    : Number(st.rename_start_number) || 1;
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
  const on = AppState.autoEject;
  btn.classList.toggle("active", on);
  $("autoEjectBtnLabel").textContent = on ? "Auto-ejetar: ON" : "Auto-ejetar";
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

/* ---------------- Minimalist Mode (Floating Corner Window) ---------------- */

function syncMiniIdleState() {
  if (AppState.isTransferring || AppState.queue.running) return;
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

  const isDone = ms.mode === "done_single" || ms.mode === "done_queue";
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
    document.body.classList.add("minimal-mode");
    $("miniModeShell").classList.remove("hidden");
    renderMiniModeUI();
    await api().set_minimal_mode(true);
  } catch (_) {
    // Keep UI consistent if bridge call fails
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
      if (AppState.isTransferring) {
        drawSpeedChart("speedChartCanvas", AppState.speedSamples, AppState.peakSpeedMBs, AppState.isPaused);
      }
      if (AppState.queue.running && !AppState.queueModalMinimizedForAdd) {
        renderQueueExecJobsList(AppState.queue.jobs || []);
        drawSpeedChart("queueSpeedChartCanvas", AppState.queueSpeedSamples, AppState.queuePeakSpeedMBs, AppState.queue.paused);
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

/* ---------------- Drives & Hot-Plug ---------------- */

function getQueuePositionForPath(path) {
  if (!path || !AppState.queue || !AppState.queue.jobs) return 0;
  const target = path.toLowerCase().replace(/[\\/]+$/, "");
  const idx = AppState.queue.jobs.findIndex(
    (j) =>
      (j.status === "pending" || j.status === "running") &&
      (j.source_path || "").toLowerCase().replace(/[\\/]+$/, "") === target
  );
  return idx >= 0 ? idx + 1 : 0;
}

function renderDrives() {
  const removable = AppState.drives.filter((d) => d.is_removable);
  const fixed = AppState.drives.filter((d) => !d.is_removable);

  $("cardCountBadge").textContent =
    removable.length === 1 ? "1 cartão" : `${removable.length} cartões`;

  if (removable.length > 1) {
    $("monitorStatusText").textContent = `${removable.length} cartões detectados nos leitores`;
  } else {
    $("monitorStatusText").textContent = "Leitor monitorado automaticamente";
  }

  const remContainer = $("removableDriveList");
  remContainer.innerHTML = "";

  if (removable.length === 0) {
    remContainer.innerHTML = `
      <div class="drive-empty-hint">
        Nenhum cartão ou câmera USB detectado.<br/>Insira o cartão no leitor, plugue a câmera via cabo USB ou escolha uma pasta abaixo.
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
  const qPos = getQueuePositionForPath(drive.path);
  const badgeHtml =
    qPos > 0
      ? `<span class="drive-queue-tag">Na fila #${qPos}</span>`
      : isMtp || drive.is_camera
      ? `<span class="camera-usb-tag">CÂMERA USB</span>`
      : drive.has_dcim
      ? `<span class="dcim-tag">DCIM</span>`
      : "";
  const hasCapacity = Number(drive.total_bytes || 0) > 0;
  el.className = `drive-card${isActive ? " active" : ""}`;
  el.innerHTML = `
    <div class="drive-card-top">
      <div class="drive-name-wrap">
        <span class="drive-letter-pill mono${isMtp ? " usb-pill" : ""}">${escapeHtml(drive.letter)}</span>
        <span class="drive-label" title="${escapeHtml(drive.label)}">${escapeHtml(drive.label)}</span>
      </div>
      ${badgeHtml}
    </div>
    ${
      hasCapacity
        ? `
      <div class="drive-mini-bar">
        <div class="drive-mini-fill ${drive.used_percent > 85 ? "high" : ""}" style="width:${drive.used_percent}%"></div>
      </div>
      <div class="drive-meta-row mono">
        <span>${formatBytes(drive.used_bytes)} usados</span>
        <span>${formatBytes(drive.total_bytes)}</span>
      </div>
    `
        : `<div class="drive-meta-row mono"><span>Conexão direta via cabo USB</span><span>MTP/PTP</span></div>`
    }
  `;
  el.addEventListener("click", () => {
    selectSource(drive.path, drive.label, drive.is_removable, drive.path);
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
  if (removedActive && !AppState.isTransferring && !AppState.queue.running) {
    AppState.activeSourcePath = "";
    AppState.scan = null;
    AppState.selectedExts.clear();
    renderScanUI();
    showBanner(`Cartão ${removedActive.letter} (${removedActive.label}) removido. Pasta de destino mantida.`, true);
  }

  const newCard = added.find((d) => d.is_removable) || added.find((d) => d.has_dcim);
  if (newCard) {
    const isMtp = Boolean(newCard.path && newCard.path.startsWith("mtp://"));
    const dispLabel = newCard.label;
    const kindText = isMtp || newCard.is_camera ? "Nova câmera USB detectada" : "Novo cartão detectado";
    if (AppState.queue.running) {
      showBanner(`${kindText}: ${dispLabel}. Você pode adicioná-lo à fila em andamento!`);
    } else if (!AppState.isTransferring) {
      $("resultModal").classList.add("hidden");
      const destNote = AppState.destination
        ? ` — pasta de destino mantida (${AppState.destination})`
        : "";
      showBanner(`${kindText}: ${dispLabel}${destNote}`);
      if (AppState.destination) {
        $("memoryBadge").classList.remove("hidden");
      }
      AppState.renameManualOverride = false;
      await refreshSuggestedStartNumber(true);
      await selectSource(newCard.path, dispLabel, newCard.is_removable, newCard.path);
    }
  }
};

/* ---------------- Source Scanning & File Type Selection ---------------- */

async function selectSource(path, label, isRemovable = false, driveLetter = "") {
  AppState.activeSourcePath = path;
  AppState.activeSourceLabel = label || path;
  AppState.activeSourceIsRemovable = Boolean(isRemovable);
  AppState.activeSourceDriveLetter = driveLetter || "";
  renderDrives();

  $("activeSourceBox").classList.remove("hidden");
  $("activeSourceTitle").textContent = AppState.activeSourceLabel;
  $("activeSourceMeta").textContent = path.startsWith("mtp://")
    ? "Lendo arquivos da câmera conectada via USB..."
    : `Escaneando ${path}...`;
  $("activeCameraBox").classList.add("hidden");
  $("emptyState").classList.add("hidden");
  $("fileTypeList").classList.add("hidden");
  $("dateFilterBar").classList.add("hidden");
  $("scanningState").classList.remove("hidden");
  $("btnEjectSource").classList.toggle("hidden", !AppState.activeSourceIsRemovable);
  if (AppState.activeSourceIsRemovable && $("btnEjectSourceText")) {
    $("btnEjectSourceText").textContent = `Ejetar Cartão (${AppState.activeSourceLabel})`;
  }

  AppState.selectedDates.clear();
  AppState.filterDateFrom = "";
  AppState.filterDateTo = "";
  if ($("filterDateFrom")) $("filterDateFrom").value = "";
  if ($("filterDateTo")) $("filterDateTo").value = "";

  try {
    const res = await api().scan_source(path);
    if (!res.ok) {
      throw new Error(res.error || "Falha ao ler origem.");
    }
    AppState.scan = res.scan;

    AppState.selectedExts.clear();
    const groups = AppState.scan.groups || [];
    const defaultMedia = groups.filter((g) => g.default_selected);
    const toSelect = defaultMedia.length > 0 ? defaultMedia : groups;
    toSelect.forEach((g) => AppState.selectedExts.add(g.ext));

    renderDateFilterUI();
    renderScanUI();
    AppState.renameManualOverride = false;
    await refreshSuggestedStartNumber(true);
    updateRenamePreview();
    updateSpaceCalculation();
    syncMiniIdleState();
  } catch (err) {
    $("scanningState").classList.add("hidden");
    $("emptyState").classList.remove("hidden");
    showBanner(`Não foi possível ler a origem: ${err.message || err}`, true);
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
      if (AppState.selectedDates.has(d.date)) {
        AppState.selectedDates.delete(d.date);
      } else {
        AppState.selectedDates.add(d.date);
      }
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
}

function renderScanUI() {
  $("scanningState").classList.add("hidden");

  if (!AppState.scan) {
    $("activeSourceBox").classList.add("hidden");
    $("activeCameraBox").classList.add("hidden");
    $("activeSourceTitle").textContent = "Nenhum cartão selecionado";
    $("activeSourceMeta").textContent = "";
    $("emptyState").classList.remove("hidden");
    $("emptyState").querySelector("h2").textContent = "Aguardando Cartão de Memória";
    $("emptyState").querySelector("p").textContent = "Conecte seu cartão SD, microSD ou CFexpress no leitor. O aplicativo identificará automaticamente os tipos de arquivo e a quantidade de cada um.";
    $("fileTypeList").classList.add("hidden");
    $("dateFilterBar").classList.add("hidden");
    $("btnEjectSource").classList.add("hidden");
    updateSelectionSummary();
    return;
  }

  const scan = AppState.scan;
  const isFiltered = hasActiveDateFilter();
  $("activeSourceBox").classList.remove("hidden");
  $("activeSourceTitle").textContent = AppState.activeSourceLabel;
  const filterNote = isFiltered ? " (filtrado por data)" : "";
  const isMtpSrc = Boolean(scan.source_path && scan.source_path.startsWith("mtp://"));
  const srcPretty = isMtpSrc ? "Câmera USB (MTP/PTP)" : scan.source_path;
  $("activeSourceMeta").textContent = `${srcPretty} • ${scan.total_files} arquivos${filterNote} em ${scan.folder_count} pastas (${formatBytes(scan.total_bytes)})`;

  if (scan.camera_model || scan.photographer) {
    $("activeCameraModel").textContent = scan.camera_model || "Câmera não identificada";
    const phEl = $("activePhotographer");
    if (scan.photographer) {
      phEl.textContent = scan.photographer;
      phEl.classList.remove("hidden");
    } else {
      phEl.textContent = "";
      phEl.classList.add("hidden");
    }
    $("activeCameraBox").classList.remove("hidden");
  } else {
    $("activeCameraBox").classList.add("hidden");
  }

  const list = $("fileTypeList");
  list.innerHTML = "";

  if (!scan.groups || scan.groups.length === 0) {
    $("emptyState").classList.remove("hidden");
    if (isFiltered) {
      $("emptyState").querySelector("h2").textContent = "Nenhum arquivo nesta data";
      $("emptyState").querySelector("p").textContent = "Não há arquivos no cartão para o período selecionado. Clique em \"Limpar filtro de data\" ou escolha outra data acima.";
    } else {
      $("emptyState").querySelector("h2").textContent = "Cartão vazio";
      $("emptyState").querySelector("p").textContent = "Nenhum arquivo foi encontrado dentro desta unidade/pasta.";
    }
    $("fileTypeList").classList.add("hidden");
    updateSelectionSummary();
    return;
  }

  $("emptyState").classList.add("hidden");
  list.classList.remove("hidden");

  scan.groups.forEach((grp) => {
    const isSelected = AppState.selectedExts.has(grp.ext);
    const pct = scan.total_bytes > 0 ? Math.round((grp.total_bytes / scan.total_bytes) * 100) : 0;

    const row = document.createElement("div");
    row.className = `type-row${isSelected ? " selected" : ""}`;
    row.innerHTML = `
      <div class="type-row-main">
        <div class="type-left">
          <input type="checkbox" class="type-checkbox" ${isSelected ? "checked" : ""} />
          <span class="ext-badge cat-${grp.category} mono">${escapeHtml(grp.ext)}</span>
          <div class="type-info">
            <div class="type-desc" title="${escapeHtml(grp.description)}">${escapeHtml(grp.description)}</div>
            <div class="type-samples mono" title="${escapeHtml((grp.sample_names || []).join(", "))}">
              Ex: ${escapeHtml((grp.sample_names || []).slice(0, 3).join(", "))}${grp.count > 3 ? " ..." : ""}
            </div>
          </div>
        </div>
        <div class="type-right">
          <div class="type-count-pill mono">${grp.count} ${grp.count === 1 ? "arquivo" : "arquivos"}</div>
          <div class="type-size-meta mono"><strong>${formatBytes(grp.total_bytes)}</strong> • ${pct}%</div>
        </div>
      </div>
    `;

    const cb = row.querySelector(".type-checkbox");
    const toggle = (checked) => {
      if (checked) AppState.selectedExts.add(grp.ext);
      else AppState.selectedExts.delete(grp.ext);
      row.classList.toggle("selected", checked);
      cb.checked = checked;
      updateSelectionSummary();
      updateRenamePreview();
      updateSpaceCalculation();
    };

    cb.addEventListener("click", (e) => {
      e.stopPropagation();
      toggle(cb.checked);
    });

    row.querySelector(".type-row-main").addEventListener("click", () => {
      toggle(!cb.checked);
    });

    list.appendChild(row);
  });

  updateSelectionSummary();
}

function getSelectedTotals() {
  if (!AppState.scan || !AppState.scan.groups) {
    return { count: 0, bytes: 0 };
  }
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

function updateSelectionSummary() {
  const { count, bytes } = getSelectedTotals();
  const dot = $("selectionDot");
  if (count > 0) {
    dot.classList.add("active");
    $("selectionSummaryText").textContent = `Marcados para cópia: ${count} ${count === 1 ? "arquivo" : "arquivos"} (${AppState.selectedExts.size} ${AppState.selectedExts.size === 1 ? "tipo" : "tipos"})`;
  } else {
    dot.classList.remove("active");
    $("selectionSummaryText").textContent = "Nenhum tipo de arquivo marcado";
  }
  $("selectionSummaryBytes").textContent = formatBytes(bytes);
  updateStartButtonState();
}

/* ---------------- Destination, Backup & Space Verdict ---------------- */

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
  updateSpaceCalculation();
}

async function setDestination(path) {
  if (!path) return;
  const changed = !isSameFolder(AppState.destination, path);
  AppState.destination = path;
  AppState.destRestoredFromMemory = false;

  if (changed) {
    // New destination folder -> force rename prefix to match folder name and reset sequence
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
}

async function setBackupDestination(path) {
  if (!path) return;
  AppState.backupDestination = path;
  await persistSettings();
  renderBackupUI();
  await refreshBackupDiskSpace();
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

function isSameFolder(a, b) {
  if (!a || !b) return false;
  return a.trim().replace(/[\\/]+$/, "").toLowerCase() === b.trim().replace(/[\\/]+$/, "").toLowerCase();
}

function checkSpaceStatus() {
  const { bytes: needed } = getSelectedTotals();
  const ds = AppState.diskSpace;
  const bds = AppState.backupDiskSpace;

  const sameDrive = Boolean(
    AppState.backupEnabled &&
      ds &&
      ds.valid &&
      bds &&
      bds.valid &&
      (ds.drive || "").toUpperCase() === (bds.drive || "").toUpperCase()
  );
  const required = sameDrive ? needed * 2 : needed;

  const primaryOk = Boolean(ds && ds.valid && ds.free_bytes >= required);
  const backupOk = !AppState.backupEnabled
    ? true
    : Boolean(
        AppState.backupDestination &&
          !isSameFolder(AppState.destination, AppState.backupDestination) &&
          bds &&
          bds.valid &&
          bds.free_bytes >= required
      );

  return { needed, required, primaryOk, backupOk };
}

function updateSpaceCalculation() {
  const { required } = checkSpaceStatus();
  const ds = AppState.diskSpace;
  const verdict = $("spaceVerdict");

  if (!AppState.destination || !ds || !ds.valid) {
    verdict.className = "space-verdict neutral compact-verdict";
    verdict.textContent = "Escolha a pasta de destino";
  } else if (ds.free_bytes >= required) {
    verdict.className = "space-verdict ok compact-verdict";
    verdict.textContent = "✓ Há espaço no destino";
  } else {
    verdict.className = "space-verdict danger compact-verdict";
    verdict.textContent = "✕ Não há espaço no destino";
  }

  const bVerdict = $("backupSpaceVerdict");
  if (bVerdict) {
    const bds = AppState.backupDiskSpace;
    if (!AppState.backupDestination) {
      bVerdict.className = "space-verdict neutral compact-verdict";
      bVerdict.textContent = "Escolha a pasta de backup";
    } else if (isSameFolder(AppState.destination, AppState.backupDestination)) {
      bVerdict.className = "space-verdict danger compact-verdict";
      bVerdict.textContent = "✕ Backup deve ser diferente do destino principal";
    } else if (!bds || !bds.valid) {
      bVerdict.className = "space-verdict danger compact-verdict";
      bVerdict.textContent = "✕ Pasta de backup inacessível";
    } else if (bds.free_bytes >= required) {
      bVerdict.className = "space-verdict ok compact-verdict";
      bVerdict.textContent = "✓ Há espaço no backup";
    } else {
      bVerdict.className = "space-verdict danger compact-verdict";
      bVerdict.textContent = "✕ Não há espaço no backup";
    }
  }

  updateStartButtonState();
}

function updateStartButtonState() {
  const btn = $("btnStartTransfer");
  const btnQueue = $("btnAddToQueue");
  const lbl = $("btnStartLabel");
  const sub = $("btnStartSub");
  const { count, bytes } = getSelectedTotals();
  const { primaryOk, backupOk } = checkSpaceStatus();

  const alreadyQueued = getQueuePositionForPath(AppState.activeSourcePath) > 0;
  const nextQueuePos = (AppState.queue.total_count || 0) + 1;

  const disableBoth = (label, subtitle) => {
    btn.disabled = true;
    btnQueue.disabled = true;
    lbl.textContent = label;
    sub.textContent = subtitle;
  };

  if (!AppState.activeSourcePath || !AppState.scan) {
    disableBoth("Iniciar Descarga", "Selecione um cartão ou pasta de origem");
    return;
  }
  if (count === 0) {
    disableBoth("Iniciar Descarga", "Marque ao menos um tipo de arquivo");
    return;
  }
  if (!AppState.destination) {
    disableBoth("Iniciar Descarga", "Escolha a pasta de destino");
    return;
  }
  if (!primaryOk) {
    disableBoth("Sem Espaço no Destino", "Não há espaço no destino");
    return;
  }
  if (AppState.backupEnabled && !AppState.backupDestination) {
    disableBoth("Escolha a Pasta de Backup", "Backup ativado — selecione o 2º local");
    return;
  }
  if (AppState.backupEnabled && isSameFolder(AppState.destination, AppState.backupDestination)) {
    disableBoth("Pasta de Backup Igual", "Use uma pasta diferente para backup");
    return;
  }
  if (AppState.backupEnabled && !backupOk) {
    disableBoth("Sem Espaço no Backup", "Não há espaço no backup");
    return;
  }

  btn.disabled = AppState.queue.running || AppState.isTransferring;
  lbl.textContent = AppState.queue.running ? "Fila em Andamento..." : "Iniciar Descarga";
  const bTag = AppState.backupEnabled ? " (+ Backup)" : "";
  sub.textContent = `${count} ${count === 1 ? "arquivo" : "arquivos"} • ${formatBytes(bytes)}${bTag}`;

  btnQueue.disabled = alreadyQueued;
  btnQueue.innerHTML = alreadyQueued
    ? `<span>✓ Já está na Fila (#${getQueuePositionForPath(AppState.activeSourcePath)})</span>`
    : `<span>＋ Adicionar à Fila (${AppState.queue.pending_count > 0 || AppState.queue.running ? `#${nextQueuePos}` : "vários cartões"})</span>`;
}

/* ---------------- Smart Rename + Queue-Aware Sequence Preview ---------------- */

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
    sanitizePrefixLive(AppState.renamePrefix).replace(/_+/g, "_").replace(/^[._]+|[._]+$/g, "") ||
    "Descarga";
  const num = String(Math.max(1, Number(AppState.renameStartNumber) || 1)).padStart(4, "0");

  $("renamePreviewText").textContent = `${sample} → ${prefix}_${num}${ext}`;
}

/* ---------------- Multi-Card Queue UI & Controls ---------------- */

function renderQueueUI() {
  const q = AppState.queue || { jobs: [], pending_count: 0, running: false, space: { all_ok: true, total_bytes: 0 } };
  const activeCount = (q.jobs || []).filter((j) => j.status === "pending" || j.status === "running").length;

  $("queueCountChip").textContent = String(activeCount);
  $("btnToggleQueuePanel").classList.toggle("has-items", activeCount > 0);

  const shouldShowDrawer = AppState.queueDrawerOpen || activeCount > 0;
  $("queueDrawer").classList.toggle("hidden", !shouldShowDrawer);

  // Space badge
  const spBadge = $("queueSpaceBadge");
  const sp = q.space || { all_ok: true, total_bytes: 0, total_files: 0 };
  if (activeCount === 0) {
    spBadge.className = "queue-space-badge mono neutral";
    spBadge.textContent = "Nenhum cartão na fila";
  } else if (sp.all_ok) {
    spBadge.className = "queue-space-badge mono";
    spBadge.textContent = `✓ Espaço OK p/ toda a fila (${formatBytes(sp.total_bytes)})`;
  } else {
    spBadge.className = "queue-space-badge mono danger";
    spBadge.textContent = `✕ Espaço insuficiente p/ a fila (${formatBytes(sp.total_bytes)})`;
  }

  const list = $("queueList");
  list.innerHTML = "";
  const visibleJobs = (q.jobs || []).filter((j) => j.status === "pending" || j.status === "running");

  if (visibleJobs.length === 0) {
    list.innerHTML = `<div class="queue-empty-msg">Selecione um cartão à esquerda, configure o destino à direita e clique em <strong>"＋ Adicionar à Fila"</strong>.</div>`;
  } else {
    visibleJobs.forEach((job, idx) => {
      const row = document.createElement("div");
      row.className = "queue-row";
      const extsLabel = (job.selected_extensions || []).slice(0, 3).join(", ");
      const bkpChip = job.backup_enabled ? `<span class="queue-meta-chip">+ Backup</span>` : "";
      const seqChip =
        job.rename_enabled && job.predicted_range_label
          ? `<span class="queue-seq-chip mono" title="${job.manual_start_number ? "Início manual" : "Sequência automática prevista"}">${escapeHtml(job.predicted_range_label)}</span>`
          : "";
      const isPending = job.status === "pending";

      row.innerHTML = `
        <div class="queue-num mono">${idx + 1}</div>
        <div class="queue-row-main">
          <div class="queue-row-top">
            <span>${escapeHtml(job.source_label)}</span>
            <span class="queue-meta-chip mono">${job.file_count} arq (${escapeHtml(extsLabel)}) • ${formatBytes(job.total_bytes)}</span>
            ${bkpChip}
            ${seqChip}
          </div>
          <div class="queue-row-sub mono" title="${escapeHtml(job.destination)}">
            Destino: ${escapeHtml(job.destination)}${job.backup_enabled ? ` • Backup: ${escapeHtml(job.backup_destination)}` : ""}
          </div>
        </div>
        <div class="queue-row-ctrl">
          ${
            isPending
              ? `
            <button class="q-mini-btn btn-q-up" title="Mover para cima" ${idx === 0 || visibleJobs[idx - 1]?.status !== "pending" ? "disabled" : ""}>↑</button>
            <button class="q-mini-btn btn-q-down" title="Mover para baixo" ${idx === visibleJobs.length - 1 ? "disabled" : ""}>↓</button>
            <button class="q-mini-btn del btn-q-del" title="Remover da fila">✕</button>
          `
              : `<span class="qstep-badge running">Copiando</span>`
          }
        </div>
      `;

      if (isPending) {
        row.querySelector(".btn-q-up").addEventListener("click", () => moveQueueJob(job.id, -1));
        row.querySelector(".btn-q-down").addEventListener("click", () => moveQueueJob(job.id, 1));
        row.querySelector(".btn-q-del").addEventListener("click", () => removeQueueJob(job.id));
      }

      list.appendChild(row);
    });
  }

  const btnStartQ = $("btnStartQueue");
  const pendingJobs = visibleJobs.filter((j) => j.status === "pending");
  btnStartQ.disabled = q.running || pendingJobs.length === 0 || !sp.all_ok;
  btnStartQ.textContent = q.running
    ? "Fila em andamento..."
    : pendingJobs.length > 0
    ? `▶ Iniciar Fila (${pendingJobs.length} ${pendingJobs.length === 1 ? "cartão" : "cartões"} • ${formatBytes(sp.total_bytes)})`
    : "▶ Iniciar Fila";

  $("btnClearQueue").classList.toggle("hidden", q.running || visibleJobs.length === 0);
  renderDrives();
  updateStartButtonState();
}

async function moveQueueJob(jobId, dir) {
  const res = await api().queue_move_job(jobId, dir);
  if (res && res.ok && res.queue) {
    AppState.queue = res.queue;
    renderQueueUI();
    await refreshSuggestedStartNumber(true);
  }
}

async function removeQueueJob(jobId) {
  const res = await api().queue_remove_job(jobId);
  if (res && res.ok && res.queue) {
    AppState.queue = res.queue;
    renderQueueUI();
    await refreshSuggestedStartNumber(true);
  }
}

window.onQueueUpdated = async function (snapshot) {
  AppState.queue = snapshot;
  renderQueueUI();
  await refreshSuggestedStartNumber(true);
};

function renderQueueExecJobsList(jobs) {
  const container = $("qExecJobsList");
  if (!container) return;
  container.innerHTML = "";
  (jobs || []).forEach((j, idx) => {
    const div = document.createElement("div");
    div.className = `qstep-card ${j.status}`;
    let badgeText = "Aguardando";
    if (j.status === "done") badgeText = "✓ Verificado";
    else if (j.status === "running") badgeText = `● ${Math.round(j.progress_percent || 0)}%`;
    else if (j.status === "error") badgeText = `⚠ Faltam ${j.missing_count}`;
    else if (j.status === "skipped") badgeText = "Pulado";
    else if (j.status === "cancelled") badgeText = "Cancelado";

    let extraLine = `Destino: ${shortFolderName(j.destination)}${j.backup_enabled ? " + Backup" : ""}`;
    if (j.status === "done" && j.auto_ejected) {
      extraLine = `<span style="color:#4ade80;font-weight:700;">⏏ Cartão ejetado automaticamente!</span>`;
    } else if (j.rename_enabled && j.predicted_range_label) {
      extraLine += ` • <span class="mono">${escapeHtml(j.predicted_range_label)}</span>`;
    }

    div.innerHTML = `
      <div class="qstep-top">
        <span class="qstep-name truncate">${idx + 1}. ${escapeHtml(j.source_label)}</span>
        <span class="qstep-badge ${j.status}">${badgeText}</span>
      </div>
      <div class="qstep-meta">
        ${j.status === "done" ? `${j.verified_count}/${j.expected_count} arquivos OK` : `${j.file_count} arquivos`} (${formatBytes(j.total_bytes)})<br/>
        ${extraLine}
      </div>
      ${
        j.status === "running"
          ? `<div class="qstep-mini-bar"><div style="width:${Math.min(100, j.progress_percent || 0)}%"></div></div>`
          : ""
      }
    `;
    container.appendChild(div);
  });
}

window.onQueueProgress = function (data) {
  AppState.queue.running = true;
  AppState.queue.paused = Boolean(data.paused);
  if (data.queue_jobs) {
    AppState.queue.jobs = data.queue_jobs;
  }

  if (data.job_id && data.job_id !== AppState.lastQueueJobId) {
    AppState.lastQueueJobId = data.job_id;
    AppState.queueSpeedSamples = [];
    AppState.queuePeakSpeedMBs = 0;
  }

  const speedMBs = (data.speed_bps || 0) / (1024 * 1024);
  const peakMBs = (data.peak_speed_bps || 0) / (1024 * 1024);
  AppState.queueSpeedSamples.push(speedMBs);
  if (AppState.queueSpeedSamples.length > MAX_GRAPH_POINTS) {
    AppState.queueSpeedSamples.shift();
  }
  AppState.queuePeakSpeedMBs = Math.max(AppState.queuePeakSpeedMBs, peakMBs);

  // Update modal UI
  const bkpNote = data.job_backup_destination ? " + Backup" : "";
  $("qExecHeading").textContent = `Cartão ${data.queue_index} de ${data.queue_total} — ${data.job_source_label}${bkpNote}`;
  $("qExecOverallPct").textContent = `${Math.round(data.queue_percent || 0)}% da fila`;
  $("qExecOverallEta").textContent = `${formatBytes(data.queue_bytes_done)} de ${formatBytes(data.queue_bytes_total)} • ${data.paused ? "Em pausa" : formatEtaShort(data.queue_eta_seconds)}`;
  $("qExecOverallBar").style.width = `${Math.min(100, data.queue_percent || 0)}%`;

  $("qCardKicker").textContent = `CARTÃO ATUAL (#${data.queue_index})`;
  $("qCardTitle").textContent = `${data.job_source_label} → ${data.job_destination}`;
  $("qCardPct").textContent = `${Math.round(data.percent || 0)}%`;

  $("qKpiSpeed").textContent = data.paused ? "Pausado" : formatSpeed(data.speed_bps);
  $("qKpiEta").textContent = data.paused ? "Em pausa" : formatEta(data.eta_seconds);
  $("qKpiItems").textContent = `${data.files_completed} / ${data.total_files}`;
  $("qKpiVolume").textContent = `${formatBytes(data.bytes_copied)} / ${formatBytes(data.total_bytes)}`;
  $("qGraphPeakLabel").textContent = `Pico: ${formatSpeed(data.peak_speed_bps)}`;
  $("qCurrentFile").textContent = data.current_file || "—";
  $("qCurrentDest").textContent = data.current_dest || "—";
  $("btnQueuePauseResume").textContent = data.paused ? "Continuar" : "Pausar";

  if (!AppState.isMinimalMode) {
    renderQueueExecJobsList(data.queue_jobs || []);
    if (!AppState.queueModalMinimizedForAdd) {
      drawSpeedChart("queueSpeedChartCanvas", AppState.queueSpeedSamples, AppState.queuePeakSpeedMBs, AppState.queue.paused);
    }
  }

  // Update live top banner when user minimized queue modal to add another card
  if (AppState.queueModalMinimizedForAdd) {
    $("queueRunningBanner").classList.remove("hidden");
    $("qrbText").textContent = `Fila rodando: Cartão ${data.queue_index}/${data.queue_total} (${data.job_source_label})`;
    $("qrbMeta").textContent = `Geral ${Math.round(data.queue_percent || 0)}% • ${formatSpeed(data.speed_bps)}`;
  }

  // Update floating Minimalist Mode state
  AppState.miniState = {
    mode: "queue",
    title: `Fila ${data.queue_index}/${data.queue_total} • ${data.job_source_label}`,
    subtitle: `→ ${shortFolderName(data.job_destination)}${bkpNote}`,
    percent: data.percent || 0,
    speedText: data.paused ? "Pausado" : formatSpeed(data.speed_bps),
    etaText: data.paused ? "Em pausa" : formatEtaShort(data.eta_seconds),
    countText: `Fila: ${Math.round(data.queue_percent || 0)}% • ${data.files_completed}/${data.total_files} arq`,
    paused: Boolean(data.paused),
    ok: true,
    doneTitle: "",
    doneSub: "",
    ejectDriveId: "",
    ejectLabel: "",
  };
  if (AppState.isMinimalMode) renderMiniModeUI();
};

window.onQueueComplete = async function (summary) {
  AppState.queue.running = false;
  AppState.queue.paused = false;
  AppState.queueModalMinimizedForAdd = false;
  AppState.lastQueueSummary = summary;

  $("queueExecModal").classList.add("hidden");
  $("queueRunningBanner").classList.add("hidden");
  $("queueResultModal").classList.remove("hidden");

  const banner = $("qResBanner");
  const icon = $("qResIcon");
  if (summary.all_ok) {
    banner.className = "result-banner success";
    icon.textContent = "✓";
    $("qResTitle").textContent = `Fila concluída! (${summary.done_jobs}/${summary.total_jobs} cartões verificados)`;
    $("qResSubtitle").textContent = `${summary.verified_count}/${summary.expected_count} arquivos confirmados (${formatBytes(summary.total_bytes_verified)}).`;
  } else {
    banner.className = "result-banner mismatch";
    icon.textContent = "!";
    $("qResTitle").textContent = summary.cancelled ? "Fila cancelada pelo usuário" : "Fila finalizada com pendências";
    $("qResSubtitle").textContent = `${summary.verified_count} de ${summary.expected_count} arquivos confirmados. Faltam ${summary.missing_count}.`;
  }

  $("qResPerfStats").textContent = `Tempo total: ${formatDuration(summary.elapsed_seconds)} • Média: ${formatSpeed(summary.avg_speed_bps)} • ${formatBytes(summary.total_bytes_verified)}`;

  renderQueueResultJobsList(summary.jobs || []);

  $("btnQueueRetryMissing").classList.toggle("hidden", !(summary.missing_count > 0));
  $("btnQueueRetryMissing").textContent = `Refazer cópia dos arquivos faltantes da fila (${summary.missing_count})`;

  // Refresh drives, state, and queue snapshot
  AppState.drives = await api().list_drives();
  const st = await api().get_state();
  AppState.history = st.history || [];
  AppState.prefixSequences = st.prefix_sequences || {};
  AppState.queue = await api().queue_get_state();
  renderHistoryCount();
  renderQueueUI();
  await refreshSuggestedStartNumber(true);

  // Sync Minimalist Mode completed card
  const mountedDrives = (summary.jobs || []).filter((j) => j.source_drive_id && !j.auto_ejected);
  AppState.miniState = {
    mode: "done_queue",
    title: "Eder Imports • Fila",
    subtitle: `${summary.done_jobs}/${summary.total_jobs} cartões`,
    percent: 100,
    speedText: "",
    etaText: "",
    countText: "",
    paused: false,
    ok: Boolean(summary.all_ok),
    doneTitle: summary.all_ok ? "Fila concluída!" : "Fila com pendências",
    doneSub: `${summary.verified_count}/${summary.expected_count} arquivos • ${formatBytes(summary.total_bytes_verified)}`,
    ejectDriveId: mountedDrives.length === 1 ? mountedDrives[0].source_drive_id : "",
    ejectLabel: mountedDrives.length === 1 ? mountedDrives[0].source_label : "",
  };
  if (AppState.isMinimalMode) renderMiniModeUI();
};

function renderQueueResultJobsList(jobs) {
  const list = $("qResJobsList");
  list.innerHTML = "";
  const mountedDrives = [];

  jobs.forEach((j, idx) => {
    const isOk = j.status === "done" && j.missing_count === 0;
    const stillMounted = Boolean(
      j.source_drive_id &&
        !j.auto_ejected &&
        AppState.drives.some((d) => d.path === j.source_drive_id)
    );
    if (stillMounted) mountedDrives.push(j.source_drive_id);

    const row = document.createElement("div");
    row.className = `qres-row ${isOk ? "ok" : "err"}`;
    const ejectStatus = j.auto_ejected
      ? `<span style="color:#4ade80;font-weight:700;">✓ Ejetado</span>`
      : stillMounted
      ? `<button class="btn-eject-sm" data-drive="${escapeHtml(j.source_drive_id)}">⏏ Ejetar ${escapeHtml(j.source_label)}</button>`
      : "";

    row.innerHTML = `
      <div style="min-width:0;flex:1;">
        <div style="font-size:14px;font-weight:800;color:#fff;">
          ${idx + 1}. ${escapeHtml(j.source_label)}
          <span class="mono" style="font-size:12px;color:${isOk ? "#4ade80" : "#fca5a5"};margin-left:8px;">
            ${isOk ? `✓ ${j.verified_count}/${j.expected_count} OK` : `${j.verified_count}/${j.expected_count} (${j.status})`}
          </span>
        </div>
        <div class="mono truncate" style="font-size:12px;color:var(--text-secondary);margin-top:3px;">
          ${escapeHtml(j.destination)}${j.predicted_range_label ? ` • ${escapeHtml(j.predicted_range_label)}` : ""}
        </div>
      </div>
      <div class="qres-row-actions">
        ${ejectStatus}
        <button class="btn-secondary btn-open-dest">Abrir</button>
      </div>
    `;

    row.querySelector(".btn-open-dest").addEventListener("click", () => {
      api().open_in_explorer(j.destination);
    });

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
          renderQueueResultJobsList(jobs);
        } else {
          ejBtn.disabled = false;
          ejBtn.textContent = `⏏ Ejetar ${j.source_drive_id}`;
        }
      });
    }

    list.appendChild(row);
  });

  const btnAll = $("btnQueueEjectAll");
  if (mountedDrives.length > 0) {
    btnAll.classList.remove("hidden");
    btnAll.disabled = false;
    $("btnQueueEjectAllText").textContent =
      mountedDrives.length === 1
        ? `Ejetar Cartão (${mountedDrives[0]}) com Segurança`
        : `Ejetar Todos os ${mountedDrives.length} Cartões Restantes`;
  } else {
    btnAll.classList.add("hidden");
  }
}

/* ---------------- Transfer Execution & Windows Speed Graph ---------------- */

function drawSpeedChart(canvasId, samples, peakMBs, isPaused) {
  const canvas = $(canvasId);
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(280, Math.floor(rect.width));
  const h = Math.max(110, Math.floor(rect.height));

  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }

  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.scale(dpr, dpr);

  ctx.fillStyle = "#111216";
  ctx.fillRect(0, 0, w, h);

  const padTop = 18;
  const padBottom = 18;
  const padLeft = 8;
  const padRight = 8;
  const plotW = w - padLeft - padRight;
  const plotH = h - padTop - padBottom;

  const maxObserved = Math.max(10, peakMBs || 0, ...(samples || []));
  const yMax = Math.ceil((maxObserved * 1.18) / 10) * 10;

  ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = padTop + (plotH * i) / 4;
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(w - padRight, y);
    ctx.stroke();
  }
  for (let i = 0; i <= 6; i++) {
    const x = padLeft + (plotW * i) / 6;
    ctx.beginPath();
    ctx.moveTo(x, padTop);
    ctx.lineTo(x, padTop + plotH);
    ctx.stroke();
  }

  ctx.fillStyle = "#858594";
  ctx.font = '11px "Cascadia Mono", Consolas, monospace';
  ctx.fillText(`${yMax} MB/s`, padLeft + 4, 13);
  ctx.fillText("0 MB/s", padLeft + 4, h - 5);

  if (samples && samples.length > 0) {
    const stepX = plotW / (MAX_GRAPH_POINTS - 1);
    const startIdx = MAX_GRAPH_POINTS - samples.length;

    ctx.beginPath();
    samples.forEach((val, idx) => {
      const x = padLeft + (startIdx + idx) * stepX;
      const clamped = Math.max(0, Math.min(yMax, val));
      const y = padTop + plotH - (clamped / yMax) * plotH;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });

    ctx.strokeStyle = isPaused ? "#f59e0b" : "#22c55e";
    ctx.lineWidth = 2.2;
    ctx.lineJoin = "round";
    ctx.stroke();

    const lastX = padLeft + (startIdx + samples.length - 1) * stepX;
    const firstX = padLeft + startIdx * stepX;
    ctx.lineTo(lastX, padTop + plotH);
    ctx.lineTo(firstX, padTop + plotH);
    ctx.closePath();

    const grad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
    if (isPaused) {
      grad.addColorStop(0, "rgba(245, 158, 11, 0.30)");
      grad.addColorStop(1, "rgba(245, 158, 11, 0.02)");
    } else {
      grad.addColorStop(0, "rgba(34, 197, 94, 0.32)");
      grad.addColorStop(1, "rgba(34, 197, 94, 0.02)");
    }
    ctx.fillStyle = grad;
    ctx.fill();

    const lastVal = samples[samples.length - 1];
    const dotY = padTop + plotH - (Math.max(0, Math.min(yMax, lastVal)) / yMax) * plotH;
    ctx.beginPath();
    ctx.arc(lastX, dotY, 4, 0, Math.PI * 2);
    ctx.fillStyle = isPaused ? "#f59e0b" : "#4ade80";
    ctx.fill();
  }

  ctx.restore();
}

function openTransferDialog(isRetry = false, count = 0) {
  AppState.isTransferring = true;
  AppState.isPaused = false;
  AppState.speedSamples = [];
  AppState.peakSpeedMBs = 0;

  const backupTag = AppState.backupEnabled ? " + Backup" : "";
  $("resultModal").classList.add("hidden");
  $("transferModal").classList.remove("hidden");
  $("transferKicker").textContent = isRetry
    ? "REFAZENDO CÓPIA DOS ARQUIVOS FALTANTES"
    : `TRANSFERÊNCIA EM ANDAMENTO${backupTag.toUpperCase()}`;
  $("transferHeading").textContent = isRetry
    ? `Recopiando ${count} ${count === 1 ? "arquivo faltante" : "arquivos faltantes"}...`
    : `Copiando de ${AppState.activeSourceLabel} para ${AppState.destination}${backupTag}`;
  $("transferPercent").textContent = "0%";
  $("kpiSpeed").textContent = "0,0 MB/s";
  $("kpiEta").textContent = "Calculando...";
  $("kpiItems").textContent = `0 / ${count}`;
  $("kpiVolume").textContent = "0 B / 0 B";
  $("graphPeakLabel").textContent = "Pico: 0,0 MB/s";
  $("transferProgressBar").style.width = "0%";
  $("transferProgressBar").classList.remove("paused");
  $("btnPauseResume").textContent = "Pausar";
  $("btnPauseResume").disabled = false;
  $("btnCancelTransfer").disabled = false;

  AppState.miniState = {
    mode: "single",
    title: `${AppState.activeSourceLabel} → ${shortFolderName(AppState.destination)}`,
    subtitle: `Eder Imports • Descarga${backupTag}`,
    percent: 0,
    speedText: "Iniciando...",
    etaText: "Calculando...",
    countText: `0 / ${count} arquivos`,
    paused: false,
    ok: true,
    doneTitle: "",
    doneSub: "",
    ejectDriveId: "",
    ejectLabel: "",
  };
  if (AppState.isMinimalMode) renderMiniModeUI();

  requestAnimationFrame(() => drawSpeedChart("speedChartCanvas", AppState.speedSamples, AppState.peakSpeedMBs, AppState.isPaused));
}

window.onTransferProgress = function (data) {
  AppState.isPaused = Boolean(data.paused);
  const speedMBs = (data.speed_bps || 0) / (1024 * 1024);
  const peakMBs = (data.peak_speed_bps || 0) / (1024 * 1024);

  AppState.speedSamples.push(speedMBs);
  if (AppState.speedSamples.length > MAX_GRAPH_POINTS) {
    AppState.speedSamples.shift();
  }
  AppState.peakSpeedMBs = Math.max(AppState.peakSpeedMBs, peakMBs);

  $("transferPercent").textContent = `${Math.round(data.percent || 0)}%`;
  $("kpiSpeed").textContent = data.paused ? "Pausado" : formatSpeed(data.speed_bps);
  $("kpiEta").textContent = data.paused ? "Em pausa" : formatEta(data.eta_seconds);
  $("kpiItems").textContent = `${data.files_completed} / ${data.total_files}`;
  $("kpiVolume").textContent = `${formatBytes(data.bytes_copied)} / ${formatBytes(data.total_bytes)}`;
  $("graphPeakLabel").textContent = `Pico: ${formatSpeed(data.peak_speed_bps)}`;

  const bar = $("transferProgressBar");
  bar.style.width = `${Math.min(100, data.percent || 0)}%`;
  bar.classList.toggle("paused", AppState.isPaused);

  $("transferCurrentFile").textContent = data.current_file || "—";
  $("transferCurrentDest").textContent = data.current_dest || "—";

  if (!AppState.isMinimalMode) {
    drawSpeedChart("speedChartCanvas", AppState.speedSamples, AppState.peakSpeedMBs, AppState.isPaused);
  }

  // Live update Minimalist Mode widget
  const backupTag = data.has_backup ? " + Backup" : "";
  AppState.miniState = {
    mode: "single",
    title: `${AppState.activeSourceLabel} → ${shortFolderName(AppState.destination)}`,
    subtitle: `Eder Imports • Descarga${backupTag}`,
    percent: data.percent || 0,
    speedText: data.paused ? "Pausado" : formatSpeed(data.speed_bps),
    etaText: data.paused ? "Em pausa" : formatEtaShort(data.eta_seconds),
    countText: `${data.files_completed} / ${data.total_files} arq (${formatBytes(data.bytes_copied)})`,
    paused: AppState.isPaused,
    ok: true,
    doneTitle: "",
    doneSub: "",
    ejectDriveId: "",
    ejectLabel: "",
  };
  if (AppState.isMinimalMode) renderMiniModeUI();
};

window.onTransferComplete = async function (report) {
  AppState.isTransferring = false;
  AppState.isPaused = false;

  $("transferModal").classList.add("hidden");
  $("resultModal").classList.remove("hidden");

  const banner = $("resultBanner");
  const icon = $("resultIcon");
  const vs = $("resCompareSymbol");
  const missingPanel = $("missingPanel");
  const btnRetry = $("btnRetryMissing");
  const ejectNotice = $("resultAutoEjectNotice");

  AppState.lastResultDriveLetter = report.source_drive_letter || AppState.activeSourceDriveLetter || "";
  AppState.lastResultSourceLabel = report.source_label || AppState.activeSourceLabel || AppState.lastResultDriveLetter;

  $("resDestLabel").textContent = report.has_backup
    ? "Destino + Backup (Confirmados)"
    : "Destino (Confirmados)";

  $("resExpectedCount").textContent = report.expected_count;
  $("resExpectedBytes").textContent = formatBytes(report.total_bytes_expected);
  $("resVerifiedCount").textContent = report.verified_count;
  $("resVerifiedBytes").textContent = formatBytes(report.total_bytes_verified);
  $("resPerfStats").textContent = `Tempo: ${formatDuration(report.elapsed_seconds)} • Velocidade média: ${formatSpeed(report.avg_speed_bps)} • Pico: ${formatSpeed(report.peak_speed_bps)}`;

  if (report.matches) {
    banner.className = "result-banner success";
    icon.textContent = "✓";
    $("resultTitle").textContent = "Descarga finalizada e verificada!";
    $("resultSubtitle").textContent = report.has_backup
      ? `Conferência 100% OK: ${report.verified_primary_count}/${report.expected_count} no destino principal e ${report.verified_backup_count}/${report.expected_count} no backup.`
      : `Conferência 100% OK: os ${report.verified_count} arquivos no destino batem em quantidade e tamanho com a origem.`;
    vs.textContent = "=";
    vs.classList.remove("mismatch");
    missingPanel.classList.add("hidden");
    btnRetry.classList.add("hidden");
  } else {
    banner.className = "result-banner mismatch";
    icon.textContent = "!";
    $("resultTitle").textContent = report.cancelled
      ? "Transferência interrompida — arquivos faltantes"
      : "Divergência detectada na conferência!";
    $("resultSubtitle").textContent = `${report.verified_count} de ${report.expected_count} arquivos confirmados. Faltam ${report.missing_count} ${report.missing_count === 1 ? "arquivo" : "arquivos"}.`;
    vs.textContent = "≠";
    vs.classList.add("mismatch");
    missingPanel.classList.remove("hidden");
    $("missingHeaderTitle").textContent = `${report.missing_count} ${report.missing_count === 1 ? "arquivo faltante ou divergente" : "arquivos faltantes ou divergentes"}`;

    const listEl = $("missingList");
    listEl.innerHTML = "";
    (report.missing_items || []).forEach((item) => {
      const div = document.createElement("div");
      div.className = "missing-item";
      div.innerHTML = `
        <span class="mono truncate" title="${escapeHtml(item.rel_path)}">${escapeHtml(item.source_name)}</span>
        <span class="missing-reason">${escapeHtml(item.reason)}</span>
      `;
      listEl.appendChild(div);
    });

    btnRetry.textContent = `Refazer cópia dos arquivos faltantes (${report.missing_count})`;
    btnRetry.classList.remove("hidden");
  }

  // Eject status strip & Prominent Eject Button on Transfer Complete Screen
  const isMtpReport = Boolean(report.source_path && report.source_path.startsWith("mtp://"));
  const canEject = !isMtpReport && Boolean(AppState.lastResultDriveLetter) && !Boolean(report.auto_ejected);
  if (report.auto_eject_message) {
    ejectNotice.textContent = report.auto_ejected
      ? `✓ ${report.auto_eject_message}`
      : `▲ Ejeção automática: ${report.auto_eject_message}`;
    ejectNotice.className = `auto-eject-notice${report.auto_ejected ? "" : " warn"}`;
    ejectNotice.classList.remove("hidden");
  } else if (isMtpReport && report.matches) {
    ejectNotice.textContent = "✓ Transferência da câmera USB conferida — já pode desconectar o cabo com segurança.";
    ejectNotice.className = "auto-eject-notice";
    ejectNotice.classList.remove("hidden");
  } else if (canEject) {
    ejectNotice.textContent = `Cartão ${AppState.lastResultSourceLabel} ainda está conectado ao leitor — pronto para ejetar com segurança.`;
    ejectNotice.className = "auto-eject-notice warn";
    ejectNotice.classList.remove("hidden");
  } else {
    ejectNotice.classList.add("hidden");
  }

  if (report.auto_ejected) {
    AppState.drives = await api().list_drives();
    AppState.activeSourcePath = "";
    AppState.activeSourceLabel = "";
    AppState.activeSourceIsRemovable = false;
    AppState.activeSourceDriveLetter = "";
    AppState.lastResultDriveLetter = "";
    AppState.scan = null;
    AppState.selectedExts.clear();
    renderDrives();
    renderScanUI();
  }

  const btnResEject = $("btnResultEject");
  btnResEject.classList.toggle("hidden", !canEject);
  btnResEject.disabled = false;
  if (canEject) {
    $("btnResultEjectText").textContent = `Ejetar Cartão (${AppState.lastResultSourceLabel}) com Segurança`;
  }

  $("btnResultOpenBackup").classList.toggle("hidden", !report.backup_destination);

  // Sync Minimalist Mode completed state
  AppState.miniState = {
    mode: "done_single",
    title: AppState.lastResultSourceLabel || "Eder Imports • Descarga",
    subtitle: report.matches ? "Conferência 100% OK" : "Verifique os arquivos",
    percent: 100,
    speedText: "",
    etaText: "",
    countText: "",
    paused: false,
    ok: Boolean(report.matches),
    doneTitle: report.matches ? "Descarga concluída!" : "Divergência detectada!",
    doneSub: `${report.verified_count}/${report.expected_count} arquivos • ${formatBytes(report.total_bytes_verified)}`,
    ejectDriveId: canEject ? AppState.lastResultDriveLetter : "",
    ejectLabel: canEject ? AppState.lastResultSourceLabel : "",
  };
  if (AppState.isMinimalMode) renderMiniModeUI();

  // Refresh state & suggested sequence for next card
  const st = await api().get_state();
  AppState.history = st.history || [];
  AppState.prefixSequences = st.prefix_sequences || {};
  AppState.renameManualOverride = false;
  await refreshSuggestedStartNumber(true);
  renderHistoryCount();
  await refreshDiskSpace();
  if (AppState.backupDestination) {
    await refreshBackupDiskSpace();
  }
};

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
      if (!silent) {
        openUpdateModal(info);
      }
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
    list.innerHTML = `<div class="drive-empty-hint">Nenhuma descarga registrada ainda.</div>`;
  } else {
    items.forEach((h) => {
      const div = document.createElement("div");
      div.className = "history-item";
      const bkpNote = h.backup_destination ? ` + Backup (${h.backup_destination})` : "";
      div.innerHTML = `
        <div style="min-width:0">
          <div class="history-title">${escapeHtml(h.source_label)} → ${escapeHtml(h.destination)}${escapeHtml(bkpNote)}</div>
          <div class="history-sub mono">${escapeHtml(h.timestamp)} • ${h.copied_count}/${h.expected_count} arquivos • ${formatBytes(h.total_bytes)}</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
          <span class="${h.verified ? "history-status-ok" : "history-status-warn"}">
            ${h.verified ? "✓ Verificado" : "⚠ Parcial"}
          </span>
          <button class="btn-secondary">Usar destino</button>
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

/* ---------------- Helper to build current transfer config ---------------- */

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

/* ---------------- Event Wiring ---------------- */

function bindEvents() {
  // Custom 4-button window titlebar
  $("btnWinMinimal").addEventListener("click", enterMinimalMode);
  $("btnWinMinimize").addEventListener("click", () => api().window_minimize());
  $("btnWinMaximize").addEventListener("click", () => api().window_toggle_maximize());
  $("btnWinClose").addEventListener("click", () => api().window_close());
  $("winTitlebarDrag").addEventListener("dblclick", () => api().window_toggle_maximize());

  // Minimalist Mode restore & quick eject
  $("btnMiniExpand").addEventListener("mousedown", (e) => {
    e.stopPropagation();
  });
  $("btnMiniExpand").addEventListener("click", (e) => {
    e.stopPropagation();
    exitMinimalMode();
  });
  $("miniDragHeader").addEventListener("dblclick", (e) => {
    e.stopPropagation();
    exitMinimalMode();
  });
  $("miniClickBody").addEventListener("click", exitMinimalMode);
  $("btnMiniDoneExpand").addEventListener("click", (e) => {
    e.stopPropagation();
    exitMinimalMode();
  });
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
      if (driveId.toUpperCase() === AppState.activeSourceDriveLetter.toUpperCase()) {
        AppState.activeSourcePath = "";
        AppState.activeSourceDriveLetter = "";
        AppState.activeSourceIsRemovable = false;
        AppState.scan = null;
        renderScanUI();
      }
      if (driveId.toUpperCase() === AppState.lastResultDriveLetter.toUpperCase()) {
        AppState.lastResultDriveLetter = "";
        $("btnResultEject").classList.add("hidden");
        const ejectNotice = $("resultAutoEjectNotice");
        ejectNotice.textContent = `✓ ${res.message}`;
        ejectNotice.className = "auto-eject-notice";
        ejectNotice.classList.remove("hidden");
      }
      renderDrives();
      renderMiniModeUI();
    } else {
      $("btnMiniEject").disabled = false;
      $("btnMiniEjectText").textContent = `Ejetar ${driveId}`;
    }
  });

  // Shortcuts inside Transfer & Queue modals to enter Minimalist Mode
  $("btnTransferMinimal").addEventListener("click", enterMinimalMode);
  $("btnQueueMinimal").addEventListener("click", enterMinimalMode);

  // Escape key exits Minimalist Mode safely at any time
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && AppState.isMinimalMode) {
      exitMinimalMode();
    }
  });

  $("btnCloseBanner").addEventListener("click", hideBanner);

  // Queue topbar toggle & drawer controls
  $("btnToggleQueuePanel").addEventListener("click", () => {
    if (AppState.queue.running) {
      AppState.queueModalMinimizedForAdd = false;
      $("queueRunningBanner").classList.add("hidden");
      $("queueExecModal").classList.remove("hidden");
      return;
    }
    AppState.queueDrawerOpen = !AppState.queueDrawerOpen;
    renderQueueUI();
  });

  $("btnCloseQueueDrawer").addEventListener("click", () => {
    AppState.queueDrawerOpen = false;
    $("queueDrawer").classList.add("hidden");
  });

  $("btnClearQueue").addEventListener("click", async () => {
    const res = await api().queue_clear();
    if (res && res.ok) {
      AppState.queue = res.queue;
      AppState.queueDrawerOpen = false;
      renderQueueUI();
      await refreshSuggestedStartNumber(true);
      showBanner("Fila de importação limpa.");
    }
  });

  // Add current card to Queue
  $("btnAddToQueue").addEventListener("click", async () => {
    await persistSettings();
    const res = await api().queue_add_current(buildCurrentTransferConfig());
    if (!res || !res.ok) {
      showBanner((res && res.error) || "Não foi possível adicionar à fila.", true);
      return;
    }
    AppState.queue = res.queue;
    AppState.queueDrawerOpen = true;
    AppState.renameManualOverride = false;
    renderQueueUI();
    await refreshSuggestedStartNumber(true);
    const seqNote = res.job && res.job.predicted_range_label ? ` (${res.job.predicted_range_label})` : "";
    showBanner(`${res.job.source_label} adicionado à fila${seqNote}! Selecione outro cartão ou clique em Iniciar Fila.`);
  });

  // Start Queue
  $("btnStartQueue").addEventListener("click", async () => {
    AppState.queueSpeedSamples = [];
    AppState.queuePeakSpeedMBs = 0;
    AppState.lastQueueJobId = "";
    AppState.queueModalMinimizedForAdd = false;
    const res = await api().queue_start();
    if (!res || !res.ok) {
      showBanner((res && res.error) || "Não foi possível iniciar a fila.", true);
      return;
    }
    AppState.queue = res.queue;
    $("resultModal").classList.add("hidden");
    $("queueResultModal").classList.add("hidden");
    $("queueExecModal").classList.remove("hidden");
    renderQueueExecJobsList(AppState.queue.jobs || []);
    requestAnimationFrame(() => drawSpeedChart("queueSpeedChartCanvas", AppState.queueSpeedSamples, AppState.queuePeakSpeedMBs, false));
  });

  // Queue execution modal actions
  $("btnAddMoreWhileRunning").addEventListener("click", () => {
    AppState.queueModalMinimizedForAdd = true;
    $("queueExecModal").classList.add("hidden");
    $("queueRunningBanner").classList.remove("hidden");
    showBanner("Selecione outro cartão na esquerda e clique em '＋ Adicionar à Fila' enquanto a cópia continua!");
  });

  $("btnReturnToQueueModal").addEventListener("click", () => {
    AppState.queueModalMinimizedForAdd = false;
    $("queueRunningBanner").classList.add("hidden");
    $("queueExecModal").classList.remove("hidden");
  });

  $("btnQueuePauseResume").addEventListener("click", async () => {
    if (AppState.queue.paused) {
      await api().queue_resume();
      $("btnQueuePauseResume").textContent = "Pausar";
    } else {
      await api().queue_pause();
      $("btnQueuePauseResume").textContent = "Continuar";
    }
  });

  $("btnQueueSkip").addEventListener("click", async () => {
    await api().queue_skip_current();
  });

  $("btnQueueCancel").addEventListener("click", async () => {
    $("btnQueueCancel").disabled = true;
    await api().queue_cancel();
    setTimeout(() => {
      $("btnQueueCancel").disabled = false;
    }, 1000);
  });

  $("btnQueueRetryMissing").addEventListener("click", async () => {
    const res = await api().queue_retry_missing();
    if (!res || !res.ok) {
      showBanner((res && res.error) || "Não foi possível refazer os faltantes.", true);
      return;
    }
    $("queueResultModal").classList.add("hidden");
    $("queueExecModal").classList.remove("hidden");
  });

  $("btnQueueEjectAll").addEventListener("click", async () => {
    const jobs = (AppState.lastQueueSummary && AppState.lastQueueSummary.jobs) || [];
    const toEject = jobs.filter(
      (j) =>
        j.source_drive_id &&
        !j.auto_ejected &&
        AppState.drives.some((d) => d.path === j.source_drive_id)
    );
    $("btnQueueEjectAll").disabled = true;
    for (const j of toEject) {
      const res = await api().eject_drive(j.source_drive_id);
      if (res.ok) j.auto_ejected = true;
    }
    AppState.drives = await api().list_drives();
    renderDrives();
    renderQueueResultJobsList(jobs);
    showBanner("Cartões restantes ejetados com segurança!");
  });

  $("btnQueueResultDone").addEventListener("click", async () => {
    $("queueResultModal").classList.add("hidden");
    await api().queue_clear();
    AppState.queue = await api().queue_get_state();
    AppState.queueDrawerOpen = false;
    renderQueueUI();
    syncMiniIdleState();
  });

  // Topbar switches
  $("btnToggleAutoEject").addEventListener("click", async () => {
    AppState.autoEject = !AppState.autoEject;
    renderAutoEjectButton();
    await persistSettings();
    showBanner(
      AppState.autoEject
        ? "Auto-ejetar ativado: o cartão será ejetado com segurança ao finalizar 100%."
        : "Auto-ejetar desativado."
    );
  });

  $("btnToggleVoice").addEventListener("click", async () => {
    AppState.voiceEnabled = !AppState.voiceEnabled;
    renderVoiceButton();
    await persistSettings();
    showBanner(AppState.voiceEnabled ? "Avisos de voz ativados." : "Avisos de voz silenciados.");
  });

  $("btnRefreshDrives").addEventListener("click", async () => {
    AppState.drives = await api().list_drives();
    renderDrives();
    showBanner("Lista de cartões e unidades atualizada.");
  });

  $("btnEmptyRefresh").addEventListener("click", async () => {
    AppState.drives = await api().list_drives();
    renderDrives();
    const firstCard = AppState.drives.find((d) => d.is_removable);
    if (firstCard) {
      await selectSource(firstCard.path, `${firstCard.letter} ${firstCard.label}`, true, firstCard.letter);
    } else {
      showBanner("Nenhum cartão removível encontrado no momento.", true);
    }
  });

  const pickSourceFolder = async () => {
    const res = await api().pick_folder("Selecionar pasta de origem (cartão ou diretório)");
    if (res && res.path) {
      const name = res.path.split(/[\\/]/).filter(Boolean).pop() || res.path;
      const driveMatch = AppState.drives.find(
        (d) => d.is_removable && (res.path === d.path || res.path.startsWith(d.path + "/"))
      );
      await selectSource(
        res.path,
        name,
        Boolean(driveMatch),
        driveMatch ? driveMatch.path : ""
      );
    }
  };

  $("btnPickSourceFolder").addEventListener("click", pickSourceFolder);
  $("btnEmptyPickFolder").addEventListener("click", pickSourceFolder);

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

  // Left-panel Eject button
  $("btnEjectSource").addEventListener("click", async () => {
    if (!AppState.activeSourceDriveLetter) return;
    const letter = AppState.activeSourceDriveLetter;
    $("btnEjectSource").disabled = true;
    showBanner(`Ejetando cartão ${letter} com segurança...`);
    try {
      const res = await api().eject_drive(letter);
      showBanner(res.message, !res.ok);
      if (res.ok) {
        AppState.drives = await api().list_drives();
        AppState.activeSourcePath = "";
        AppState.activeSourceLabel = "";
        AppState.activeSourceIsRemovable = false;
        AppState.activeSourceDriveLetter = "";
        AppState.scan = null;
        AppState.selectedExts.clear();
        renderDrives();
        renderScanUI();
        syncMiniIdleState();
      }
    } finally {
      $("btnEjectSource").disabled = false;
    }
  });

  // Result Modal Eject button (updates IN-PLACE so user keeps seeing verification receipt!)
  $("btnResultEject").addEventListener("click", async () => {
    const letter = AppState.lastResultDriveLetter || AppState.activeSourceDriveLetter;
    if (!letter) return;
    const btnRes = $("btnResultEject");
    btnRes.disabled = true;
    $("btnResultEjectText").textContent = `Ejetando ${letter}...`;
    try {
      const res = await api().eject_drive(letter);
      const notice = $("resultAutoEjectNotice");
      if (res.ok) {
        notice.textContent = `✓ ${res.message}`;
        notice.className = "auto-eject-notice";
        notice.classList.remove("hidden");
        btnRes.classList.add("hidden");
        AppState.lastResultDriveLetter = "";
        AppState.drives = await api().list_drives();
        if (letter.toUpperCase() === AppState.activeSourceDriveLetter.toUpperCase()) {
          AppState.activeSourcePath = "";
          AppState.activeSourceLabel = "";
          AppState.activeSourceIsRemovable = false;
          AppState.activeSourceDriveLetter = "";
          AppState.scan = null;
          AppState.selectedExts.clear();
          renderScanUI();
        }
        renderDrives();
        showBanner(res.message);
      } else {
        notice.textContent = `▲ ${res.message}`;
        notice.className = "auto-eject-notice warn";
        notice.classList.remove("hidden");
        btnRes.disabled = false;
        $("btnResultEjectText").textContent = `Ejetar Cartão (${AppState.lastResultSourceLabel}) com Segurança`;
      }
    } catch (err) {
      btnRes.disabled = false;
      showBanner(`Erro ao ejetar: ${err}`, true);
    }
  });

  // Credits & About modal (WhatsApp only) + Auto-Updater controls
  const openWhatsApp = () => api().open_external_url("https://wa.me/5565981439896");
  $("btnFooterWhatsApp").addEventListener("click", openWhatsApp);
  $("btnAboutWhatsApp").addEventListener("click", openWhatsApp);
  $("btnOpenAbout").addEventListener("click", () => $("aboutModal").classList.remove("hidden"));
  $("btnCloseAbout").addEventListener("click", () => $("aboutModal").classList.add("hidden"));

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

  // Date range inputs
  const onDateRangeChange = () => {
    AppState.selectedDates.clear();
    AppState.filterDateFrom = $("filterDateFrom").value || "";
    AppState.filterDateTo = $("filterDateTo").value || "";
    applyDateFilter();
  };
  $("filterDateFrom").addEventListener("change", onDateRangeChange);
  $("filterDateTo").addEventListener("change", onDateRangeChange);
  $("btnClearDateFilter").addEventListener("click", clearDateFilter);

  // Destination & Backup pickers
  $("btnChooseDest").addEventListener("click", async () => {
    const res = await api().pick_folder("Escolher pasta de destino para a descarga", AppState.destination);
    if (res && res.path) {
      await setDestination(res.path);
    }
  });
  $("btnOpenDestExplorer").addEventListener("click", () => {
    if (AppState.destination) api().open_in_explorer(AppState.destination);
  });

  $("chkBackupEnabled").addEventListener("change", async (e) => {
    AppState.backupEnabled = e.target.checked;
    updateBackupVisibility();
    if (AppState.backupEnabled && AppState.backupDestination) {
      await refreshBackupDiskSpace();
    }
    await persistSettings();
  });

  $("btnChooseBackup").addEventListener("click", async () => {
    const res = await api().pick_folder(
      "Escolher pasta de backup (2º local)",
      AppState.backupDestination || AppState.destination
    );
    if (res && res.path) {
      await setBackupDestination(res.path);
    }
  });
  $("btnOpenBackupExplorer").addEventListener("click", () => {
    if (AppState.backupDestination) api().open_in_explorer(AppState.backupDestination);
  });

  // Rename options (no spaces -> _, defaults to destination folder name, smart queue-aware start number!)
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

  // Single-card Start Transfer
  $("btnStartTransfer").addEventListener("click", async () => {
    const { count } = getSelectedTotals();
    if (count <= 0 || !AppState.destination) return;

    await persistSettings();
    openTransferDialog(false, count);

    const res = await api().start_transfer(buildCurrentTransferConfig());
    if (!res.ok) {
      AppState.isTransferring = false;
      $("transferModal").classList.add("hidden");
      showBanner(res.error || "Não foi possível iniciar a descarga.", true);
    }
  });

  // Single-card Transfer Controls
  $("btnPauseResume").addEventListener("click", async () => {
    if (AppState.isPaused) {
      await api().resume_transfer();
      $("btnPauseResume").textContent = "Pausar";
    } else {
      await api().pause_transfer();
      $("btnPauseResume").textContent = "Continuar";
    }
  });

  $("btnCancelTransfer").addEventListener("click", async () => {
    $("btnCancelTransfer").disabled = true;
    await api().cancel_transfer();
  });

  // Result Modal Actions
  $("btnRetryMissing").addEventListener("click", async () => {
    const res = await api().retry_missing();
    if (!res.ok) {
      showBanner(res.error || "Não foi possível refazer a cópia.", true);
      return;
    }
    if (res.retrying_count > 0) {
      openTransferDialog(true, res.retrying_count);
    }
  });

  $("btnResultOpenFolder").addEventListener("click", () => {
    if (AppState.destination) api().open_in_explorer(AppState.destination);
  });

  $("btnResultOpenBackup").addEventListener("click", () => {
    if (AppState.backupDestination) api().open_in_explorer(AppState.backupDestination);
  });

  $("btnResultDone").addEventListener("click", () => {
    $("resultModal").classList.add("hidden");
    $("memoryBadge").classList.remove("hidden");
    syncMiniIdleState();
    showBanner(`Destino mantido (${AppState.destination}). Pode inserir o próximo cartão!`);
  });

  // History Modal
  $("btnOpenHistory").addEventListener("click", openHistoryModal);
  $("btnCloseHistory").addEventListener("click", () => {
    $("historyModal").classList.add("hidden");
  });

  window.addEventListener("resize", () => {
    if (AppState.isTransferring && !AppState.isMinimalMode) {
      drawSpeedChart("speedChartCanvas", AppState.speedSamples, AppState.peakSpeedMBs, AppState.isPaused);
    }
    if (AppState.queue.running && !AppState.queueModalMinimizedForAdd && !AppState.isMinimalMode) {
      drawSpeedChart("queueSpeedChartCanvas", AppState.queueSpeedSamples, AppState.queuePeakSpeedMBs, AppState.queue.paused);
    }
  });
}

window.addEventListener("pywebviewready", () => {
  bindEvents();
  initApp();
});
