/* Eder Imports — Descarga Frontend Controller (pywebview bridge) */

const AppState = {
  version: "1.2.0",
  drives: [],
  activeSourcePath: "",
  activeSourceLabel: "",
  activeSourceIsRemovable: false,
  activeSourceDriveLetter: "",
  scan: null, // { source_path, total_files, total_bytes, folder_count, groups, dates, camera_model, photographer }
  selectedExts: new Set(),
  selectedDates: new Set(), // empty = all dates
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
  renameStartNumber: 1,
  prefixSequences: {}, // { prefix_lower: next_number }
  voiceEnabled: true,
  history: [],

  // Transfer chart state
  speedSamples: [],
  peakSpeedMBs: 0,
  isTransferring: false,
  isPaused: false,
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

function formatDuration(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${rem}s`;
}

function sanitizePrefixLive(raw) {
  // Replace every space/whitespace with underscore and strip Windows-forbidden chars
  return String(raw || "")
    .replace(/\s+/g, "_")
    .replace(/[<>:"/\\|?*]/g, "_");
}

function normalizePrefixKey(raw) {
  return sanitizePrefixLive(raw).replace(/_+/g, "_").replace(/^[._]+|[._]+$/g, "").toLowerCase();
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
    renderDrives();
    renderDestinationUI();
    renderBackupUI();
    renderHistoryCount();

    if (AppState.destination) {
      AppState.destRestoredFromMemory = true;
      $("memoryBadge").classList.remove("hidden");
      await refreshDiskSpace();
    }
    if (AppState.backupDestination) {
      await refreshBackupDiskSpace();
    }

    // Automatically select the first detected removable memory card
    const firstCard = AppState.drives.find((d) => d.is_removable);
    if (firstCard) {
      api().play_voice("card_detected");
      await selectSource(firstCard.path, firstCard.label, true, firstCard.path);
    }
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
  AppState.renamePrefix = sanitizePrefixLive(st.rename_prefix || "Descarga") || "Descarga";
  AppState.prefixSequences = st.prefix_sequences || {};
  AppState.voiceEnabled = st.voice_enabled !== false;
  AppState.history = st.history || [];

  // Suggest sequence from saved prefix_sequences if present
  const key = normalizePrefixKey(AppState.renamePrefix);
  const rememberedSeq = key && AppState.prefixSequences[key];
  AppState.renameStartNumber = rememberedSeq
    ? Number(rememberedSeq)
    : Number(st.rename_start_number) || 1;

  // Reflect in controls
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

/* ---------------- Drives & Hot-Plug ---------------- */

function renderDrives() {
  const removable = AppState.drives.filter((d) => d.is_removable);
  const fixed = AppState.drives.filter((d) => !d.is_removable);

  $("cardCountBadge").textContent =
    removable.length === 1 ? "1 cartão" : `${removable.length} cartões`;

  const remContainer = $("removableDriveList");
  remContainer.innerHTML = "";

  if (removable.length === 0) {
    remContainer.innerHTML = `
      <div class="drive-empty-hint">
        Nenhum cartão removível detectado.<br/>Insira no leitor ou escolha uma pasta abaixo.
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
  el.className = `drive-card${isActive ? " active" : ""}`;
  el.innerHTML = `
    <div class="drive-card-top">
      <div class="drive-name-wrap">
        <span class="drive-letter-pill mono">${drive.letter}</span>
        <span class="drive-label" title="${drive.label}">${drive.label}</span>
      </div>
      ${drive.has_dcim ? `<span class="dcim-tag">DCIM</span>` : ""}
    </div>
    <div class="drive-mini-bar">
      <div class="drive-mini-fill ${drive.used_percent > 85 ? "high" : ""}" style="width:${drive.used_percent}%"></div>
    </div>
    <div class="drive-meta-row mono">
      <span>${formatBytes(drive.used_bytes)} usados</span>
      <span>${formatBytes(drive.total_bytes)}</span>
    </div>
  `;
  el.addEventListener("click", () => {
    selectSource(drive.path, drive.label, drive.is_removable, drive.path);
  });
  return el;
}

// Called from Python DriveMonitor thread via window.evaluate_js
window.onDrivesChanged = async function (payload) {
  AppState.drives = payload.drives || [];
  const added = payload.added || [];
  const removed = payload.removed || [];

  renderDrives();

  const removedActive = removed.find(
    (d) => AppState.activeSourcePath && d.path.toLowerCase() === AppState.activeSourcePath.toLowerCase()
  );
  if (removedActive && !AppState.isTransferring) {
    AppState.activeSourcePath = "";
    AppState.scan = null;
    AppState.selectedExts.clear();
    renderScanUI();
    showBanner(`Cartão ${removedActive.letter} (${removedActive.label}) removido. Pasta de destino mantida.`, true);
  }

  // Auto-detect new card insertion!
  const newCard = added.find((d) => d.is_removable) || added.find((d) => d.has_dcim);
  if (newCard && !AppState.isTransferring) {
    $("resultModal").classList.add("hidden");
    const destNote = AppState.destination
      ? ` — pasta de destino mantida (${AppState.destination})`
      : "";
    showBanner(`Novo cartão detectado: ${newCard.label}${destNote}`);
    if (AppState.destination) {
      $("memoryBadge").classList.remove("hidden");
    }
    suggestSequenceForCurrentPrefix();
    await selectSource(newCard.path, newCard.label, newCard.is_removable, newCard.path);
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
  $("activeSourceMeta").textContent = `Escaneando ${path}...`;
  $("activeCameraBox").classList.add("hidden");
  $("emptyState").classList.add("hidden");
  $("fileTypeList").classList.add("hidden");
  $("dateFilterBar").classList.add("hidden");
  $("scanningState").classList.remove("hidden");
  $("btnEjectSource").classList.toggle("hidden", !AppState.activeSourceIsRemovable);
  if (AppState.activeSourceIsRemovable && $("btnEjectSourceText")) {
    $("btnEjectSourceText").textContent = `Ejetar Cartão (${AppState.activeSourceLabel})`;
  }

  // Reset date filters when switching cards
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
    updateRenamePreview();
    updateSpaceCalculation();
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
  $("activeSourceMeta").textContent = `${scan.source_path} • ${scan.total_files} arquivos${filterNote} em ${scan.folder_count} pastas (${formatBytes(scan.total_bytes)})`;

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
          <span class="ext-badge cat-${grp.category} mono">${grp.ext}</span>
          <div class="type-info">
            <div class="type-desc" title="${grp.description}">${grp.description}</div>
            <div class="type-samples mono" title="${(grp.sample_names || []).join(", ")}">
              Ex: ${(grp.sample_names || []).slice(0, 3).join(", ")}${grp.count > 3 ? " ..." : ""}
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

/* ---------------- Destination, Backup & Simplified Space Verdict ---------------- */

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

  // Changing destination folder = new job -> reset rename starting number to 1
  if (changed) {
    AppState.prefixSequences = {};
    AppState.renameStartNumber = 1;
    $("renameStartNumber").value = 1;
    updateSeqMemoryHint();
    updateRenamePreview();
  }

  await persistSettings();
  renderDestinationUI();
  await refreshDiskSpace();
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
  return a.trim().replace(/[\\/]+$/, "") === b.trim().replace(/[\\/]+$/, "");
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

  // Backup verdict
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
  const lbl = $("btnStartLabel");
  const sub = $("btnStartSub");
  const { count, bytes } = getSelectedTotals();
  const { primaryOk, backupOk } = checkSpaceStatus();

  if (!AppState.activeSourcePath || !AppState.scan) {
    btn.disabled = true;
    lbl.textContent = "Iniciar Descarga";
    sub.textContent = "Selecione um cartão ou pasta de origem";
    return;
  }
  if (count === 0) {
    btn.disabled = true;
    lbl.textContent = "Iniciar Descarga";
    sub.textContent = "Marque ao menos um tipo de arquivo";
    return;
  }
  if (!AppState.destination) {
    btn.disabled = true;
    lbl.textContent = "Iniciar Descarga";
    sub.textContent = "Escolha a pasta de destino";
    return;
  }
  if (!primaryOk) {
    btn.disabled = true;
    lbl.textContent = "Sem Espaço no Destino";
    sub.textContent = "Não há espaço no destino";
    return;
  }
  if (AppState.backupEnabled && !AppState.backupDestination) {
    btn.disabled = true;
    lbl.textContent = "Escolha a Pasta de Backup";
    sub.textContent = "Backup ativado — selecione o 2º local";
    return;
  }
  if (AppState.backupEnabled && isSameFolder(AppState.destination, AppState.backupDestination)) {
    btn.disabled = true;
    lbl.textContent = "Pasta de Backup Igual";
    sub.textContent = "Use uma pasta diferente para backup";
    return;
  }
  if (AppState.backupEnabled && !backupOk) {
    btn.disabled = true;
    lbl.textContent = "Sem Espaço no Backup";
    sub.textContent = "Não há espaço no backup";
    return;
  }

  btn.disabled = false;
  lbl.textContent = "Iniciar Descarga";
  const bTag = AppState.backupEnabled ? " (+ Backup)" : "";
  sub.textContent = `${count} ${count === 1 ? "arquivo" : "arquivos"} • ${formatBytes(bytes)}${bTag}`;
}

/* ---------------- Simple Rename (<Name>_0001) + Per-Name Sequence Memory ---------------- */

function updateRenameVisibility() {
  $("renameFields").classList.toggle("hidden", !AppState.renameEnabled);
  updateRenamePreview();
}

function suggestSequenceForCurrentPrefix() {
  const key = normalizePrefixKey(AppState.renamePrefix);
  const remembered = key && AppState.prefixSequences[key];
  if (remembered && remembered > 1) {
    AppState.renameStartNumber = Number(remembered);
  } else {
    AppState.renameStartNumber = 1;
  }
  $("renameStartNumber").value = AppState.renameStartNumber;
  updateSeqMemoryHint();
  updateRenamePreview();
}

function updateSeqMemoryHint() {
  const hint = $("seqMemoryHint");
  if (!hint) return;
  const key = normalizePrefixKey(AppState.renamePrefix);
  const remembered = key && AppState.prefixSequences[key];
  if (remembered && remembered > 1) {
    hint.textContent = `Sequência sugerida a partir do último importado (${String(remembered).padStart(4, "0")})`;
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

/* ---------------- Transfer Execution & Windows Speed Graph ---------------- */

function drawSpeedChart() {
  const canvas = $("speedChartCanvas");
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(300, Math.floor(rect.width));
  const h = Math.max(120, Math.floor(rect.height));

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

  const samples = AppState.speedSamples;
  const maxObserved = Math.max(10, AppState.peakSpeedMBs, ...samples);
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

  if (samples.length > 0) {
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

    ctx.strokeStyle = AppState.isPaused ? "#f59e0b" : "#22c55e";
    ctx.lineWidth = 2.2;
    ctx.lineJoin = "round";
    ctx.stroke();

    const lastX = padLeft + (startIdx + samples.length - 1) * stepX;
    const firstX = padLeft + startIdx * stepX;
    ctx.lineTo(lastX, padTop + plotH);
    ctx.lineTo(firstX, padTop + plotH);
    ctx.closePath();

    const grad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
    if (AppState.isPaused) {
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
    ctx.fillStyle = AppState.isPaused ? "#f59e0b" : "#4ade80";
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

  requestAnimationFrame(drawSpeedChart);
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

  drawSpeedChart();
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
        <span class="mono truncate" title="${item.rel_path}">${item.source_name}</span>
        <span class="missing-reason">${item.reason}</span>
      `;
      listEl.appendChild(div);
    });

    btnRetry.textContent = `Refazer cópia dos arquivos faltantes (${report.missing_count})`;
    btnRetry.classList.remove("hidden");
  }

  // Handle auto-eject status
  if (report.auto_eject_message) {
    ejectNotice.textContent = report.auto_ejected
      ? `✓ ${report.auto_eject_message}`
      : `▲ Ejeção automática: ${report.auto_eject_message}`;
    ejectNotice.className = `auto-eject-notice${report.auto_ejected ? "" : " warn"}`;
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
    AppState.scan = null;
    AppState.selectedExts.clear();
    renderDrives();
    renderScanUI();
  }

  $("btnResultEject").classList.toggle(
    "hidden",
    !AppState.activeSourceIsRemovable || Boolean(report.auto_ejected)
  );
  $("btnResultOpenBackup").classList.toggle("hidden", !report.backup_destination);

  // Refresh state (updated prefix_sequences for next card + offload history!)
  const st = await api().get_state();
  AppState.history = st.history || [];
  AppState.prefixSequences = st.prefix_sequences || {};
  suggestSequenceForCurrentPrefix();
  renderHistoryCount();
  await refreshDiskSpace();
  if (AppState.backupDestination) {
    await refreshBackupDiskSpace();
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
          <div class="history-title">${h.source_label} → ${h.destination}${bkpNote}</div>
          <div class="history-sub mono">${h.timestamp} • ${h.copied_count}/${h.expected_count} arquivos • ${formatBytes(h.total_bytes)}</div>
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

/* ---------------- Event Wiring ---------------- */

function bindEvents() {
  $("btnCloseBanner").addEventListener("click", hideBanner);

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
      await selectSource(firstCard.path, firstCard.label, true, firstCard.path);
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

  const doEject = async () => {
    if (!AppState.activeSourceDriveLetter) return;
    const letter = AppState.activeSourceDriveLetter;
    const btnMain = $("btnEjectSource");
    const btnRes = $("btnResultEject");
    btnMain.disabled = true;
    btnRes.disabled = true;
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
        $("resultModal").classList.add("hidden");
      }
    } finally {
      btnMain.disabled = false;
      btnRes.disabled = false;
    }
  };
  $("btnEjectSource").addEventListener("click", doEject);
  $("btnResultEject").addEventListener("click", doEject);

  // Credits & About modal (WhatsApp only)
  const openWhatsApp = () => api().open_external_url("https://wa.me/5565981439896");
  $("btnFooterWhatsApp").addEventListener("click", openWhatsApp);
  $("btnAboutWhatsApp").addEventListener("click", openWhatsApp);
  $("btnOpenAbout").addEventListener("click", () => $("aboutModal").classList.remove("hidden"));
  $("btnCloseAbout").addEventListener("click", () => $("aboutModal").classList.add("hidden"));

  // Date range inputs & clear button
  const onDateRangeChange = () => {
    AppState.selectedDates.clear();
    AppState.filterDateFrom = $("filterDateFrom").value || "";
    AppState.filterDateTo = $("filterDateTo").value || "";
    applyDateFilter();
  };
  $("filterDateFrom").addEventListener("change", onDateRangeChange);
  $("filterDateTo").addEventListener("change", onDateRangeChange);
  $("btnClearDateFilter").addEventListener("click", clearDateFilter);

  // Destination picker
  $("btnChooseDest").addEventListener("click", async () => {
    const res = await api().pick_folder("Escolher pasta de destino para a descarga", AppState.destination);
    if (res && res.path) {
      await setDestination(res.path);
    }
  });

  $("btnOpenDestExplorer").addEventListener("click", () => {
    if (AppState.destination) api().open_in_explorer(AppState.destination);
  });

  // Backup toggle & picker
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

  // Rename options (no spaces -> replace with _, auto-suggest sequence by name!)
  $("chkRenameEnabled").addEventListener("change", async (e) => {
    AppState.renameEnabled = e.target.checked;
    updateRenameVisibility();
    if (AppState.renameEnabled) {
      suggestSequenceForCurrentPrefix();
    }
    await persistSettings();
  });

  $("renamePrefix").addEventListener("input", async (e) => {
    const input = e.target;
    const caret = input.selectionStart;
    const cleaned = sanitizePrefixLive(input.value);
    if (input.value !== cleaned) {
      input.value = cleaned;
      if (caret !== null) {
        input.setSelectionRange(caret, caret);
      }
    }
    AppState.renamePrefix = cleaned;
    suggestSequenceForCurrentPrefix();
    await persistSettings();
  });

  $("renameStartNumber").addEventListener("input", async (e) => {
    AppState.renameStartNumber = Math.max(1, parseInt(e.target.value, 10) || 1);
    updateRenamePreview();
    await persistSettings();
  });

  // Start Transfer!
  $("btnStartTransfer").addEventListener("click", async () => {
    const { count } = getSelectedTotals();
    if (count <= 0 || !AppState.destination) return;

    await persistSettings();
    openTransferDialog(false, count);

    const res = await api().start_transfer({
      destination: AppState.destination,
      backup_enabled: AppState.backupEnabled,
      backup_destination: AppState.backupEnabled ? AppState.backupDestination : "",
      auto_eject: AppState.autoEject,
      selected_extensions: Array.from(AppState.selectedExts),
      rename_enabled: AppState.renameEnabled,
      rename_prefix: AppState.renamePrefix,
      rename_start_number: Number(AppState.renameStartNumber) || 1,
      source_label: AppState.activeSourceLabel,
      date_from: AppState.filterDateFrom,
      date_to: AppState.filterDateTo,
      selected_dates: Array.from(AppState.selectedDates),
    });

    if (!res.ok) {
      AppState.isTransferring = false;
      $("transferModal").classList.add("hidden");
      showBanner(res.error || "Não foi possível iniciar a descarga.", true);
    }
  });

  // Transfer Controls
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
    showBanner(`Destino mantido (${AppState.destination}). Pode inserir o próximo cartão!`);
  });

  // History Modal
  $("btnOpenHistory").addEventListener("click", openHistoryModal);
  $("btnCloseHistory").addEventListener("click", () => {
    $("historyModal").classList.add("hidden");
  });

  window.addEventListener("resize", () => {
    if (AppState.isTransferring) drawSpeedChart();
  });
}

window.addEventListener("pywebviewready", () => {
  bindEvents();
  initApp();
});
