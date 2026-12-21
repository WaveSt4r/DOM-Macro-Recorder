import { createMacro, getMacros, saveMacros, validateImport, SETTINGS_KEY } from "./storage.js";

const $ = (selector) => document.querySelector(selector);
const listEl = $("#macro-list");
const actionListEl = $("#action-list");
let macros = [];
let selectedId = null;
let recordingState = null;
let playbackState = null;
let excludedSites = [];
let currentTheme = "light";
let toastTimer;
let draggedActionIndex = null;

const typeNames = {
  click: "Click element", clickCoordinates: "Click in coordinates",
  doubleClick: "Double-click", rightClick: "Right-click", setValue: "Set value",
  setChecked: "Set checked", selectOption: "Select option", pressKey: "Press key",
  submit: "Submit", scroll: "Scroll", wait: "Wait", waitFor: "Wait for element",
  navigate: "Navigate"
};

async function initialize() {
  macros = await getMacros();
  const data = await chrome.storage.local.get(["recordingState", "playbackState", SETTINGS_KEY]);
  recordingState = data.recordingState || null;
  playbackState = data.playbackState || null;
  applyTheme(data[SETTINGS_KEY]?.theme);
  excludedSites = Array.isArray(data[SETTINGS_KEY]?.excludedSites) ? data[SETTINGS_KEY].excludedSites : [];
  selectedId = mostRecentlyUpdatedMacro()?.id || null;
  render();
  renderExcludedSites();
  bindEvents();
}

function bindEvents() {
  $("#create-button").addEventListener("click", createNewMacro);
  $("#empty-create-button").addEventListener("click", createNewMacro);
  $("#delete-macro").addEventListener("click", deleteSelectedMacro);
  $("#macro-name").addEventListener("change", (event) => updateSelected({ name: event.target.value.trim() || "Untitled macro" }));
  $("#macro-shortcut").addEventListener("keydown", captureShortcut);
  $("#macro-shortcut").addEventListener("change", saveShortcut);
  $("#macro-repetitions").addEventListener("change", (event) => {
    updateSelected({ repetitions: Math.max(1, Math.min(100, Number(event.target.value) || 1)) });
  });
  $("#record-button").addEventListener("click", toggleRecording);
  $("#stop-record-button").addEventListener("click", stopRecording);
  $("#play-button").addEventListener("click", playMacro);
  $("#stop-play-button").addEventListener("click", stopPlayback);
  $("#add-action").addEventListener("click", addAction);
  $("#action-list").addEventListener("click", onActionButton);
  $("#action-list").addEventListener("change", onActionChange);
  $("#action-list").addEventListener("dragstart", onDragStart);
  $("#action-list").addEventListener("dragover", onDragOver);
  $("#action-list").addEventListener("drop", onDrop);
  $("#action-list").addEventListener("dragend", clearDragState);
  $("#settings-button").addEventListener("click", () => {
    showSettingsMessage("");
    $("#settings-dialog").showModal();
  });
  $("#settings-close-button").addEventListener("click", () => $("#settings-dialog").close());
  $("#export-button").addEventListener("click", exportMacros);
  $("#theme-button").addEventListener("click", toggleTheme);
  $("#import-file").addEventListener("change", importMacros);
  $("#excluded-site-form").addEventListener("submit", addExcludedSite);
  $("#excluded-sites-list").addEventListener("click", removeExcludedSite);
  chrome.storage.onChanged.addListener(onStorageChanged);
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "PLAYBACK_FINISHED") {
      if (message.ok && message.failureCount > 0) {
        const last = message.lastFailure;
        showStatus(`Macro completed with ${message.failureCount} failed action${message.failureCount === 1 ? "" : "s"}.${last ? ` Last failure: action ${last.actionNumber}: ${last.error}` : ""}`, true);
      } else {
        showStatus(message.ok ? "Macro completed." : message.error, !message.ok);
      }
    }
    if (message?.type === "PLAYBACK_ACTION_FAILED") {
      showStatus(`Action ${message.actionNumber} failed; continuing: ${message.error}`, true);
    }
    if (message?.type === "PICKER_COMPLETE") {
      showStatus(message.mode === "element" ? "Element target selected and saved." : "Coordinates selected and saved.");
    }
    if (message?.type === "PICKER_CANCELLED") {
      showStatus(message.error || "Page picker cancelled.", Boolean(message.error));
    }
  });
}

function render() {
  renderLibrary();
  renderEditor();
}

function mostRecentlyUpdatedMacro() {
  return macros.reduce((latest, macro) => {
    const latestUpdatedAt = Date.parse(latest.updatedAt || "") || 0;
    const macroUpdatedAt = Date.parse(macro.updatedAt || "") || 0;
    return macroUpdatedAt > latestUpdatedAt ? macro : latest;
  }, macros[0]);
}

function renderExcludedSites() {
  const list = $("#excluded-sites-list");
  list.replaceChildren();
  if (!excludedSites.length) {
    const empty = document.createElement("li");
    empty.className = "excluded-sites-empty";
    empty.textContent = "No websites excluded.";
    list.append(empty);
    return;
  }
  for (const domain of excludedSites) {
    const item = document.createElement("li");
    item.className = "excluded-site-item";
    const label = document.createElement("span");
    label.textContent = domain;
    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "secondary small";
    removeButton.dataset.domain = domain;
    removeButton.textContent = "Remove";
    removeButton.setAttribute("aria-label", `Remove ${domain} from excluded websites`);
    item.append(label, removeButton);
    list.append(item);
  }
}

function renderLibrary() {
  listEl.replaceChildren();
  if (!macros.length) {
    const empty = document.createElement("div");
    empty.className = "empty-library";
    empty.textContent = "No macros yet. Create one to get started.";
    listEl.append(empty);
    return;
  }
  for (const macro of macros) {
    const button = document.createElement("button");
    button.className = `macro-item${macro.id === selectedId ? " selected" : ""}`;
    button.type = "button";
    button.innerHTML = `<span class="macro-item-title"><span></span><span class="macro-shortcut-label"></span></span><span class="macro-item-meta"></span>`;
    button.querySelector(".macro-item-title span").textContent = macro.name;
    button.querySelector(".macro-shortcut-label").textContent = macro.shortcut || "";
    button.querySelector(".macro-item-meta").textContent =
      `${macro.actions.length} ${macro.actions.length === 1 ? "action" : "actions"}${playbackState?.macroId === macro.id ? " · Running" : ""}`;
    button.addEventListener("click", () => {
      selectedId = macro.id;
      render();
    });
    listEl.append(button);
  }
}

function renderEditor() {
  const macro = selectedMacro();
  $("#empty-state").hidden = Boolean(macro);
  $("#editor").hidden = !macro;
  if (!macro) return;
  $("#macro-name").value = macro.name;
  $("#macro-shortcut").value = macro.shortcut || "";
  $("#macro-repetitions").value = macro.repetitions || 1;
  const recording = recordingState?.macroId === macro.id;
  const playing = playbackState?.macroId === macro.id;
  $("#record-button").classList.toggle("active", recording);
  $("#record-button span").textContent = recording ? "Recording" : "Record";
  $("#record-button").disabled = Boolean(recordingState && !recording);
  $("#stop-record-button").disabled = !recording;
  $("#play-button").disabled = Boolean(playbackState);
  $("#stop-play-button").disabled = !playbackState;
  const banner = $("#status-banner");
  banner.hidden = !(recording || playing);
  banner.classList.remove("error");
  if (recording) banner.textContent = "Recording this tab. Sensitive password and payment fields are ignored.";
  if (playing && playbackState.lastFailure) {
    banner.classList.add("error");
    banner.textContent = `Action ${playbackState.lastFailure.actionNumber} failed; continuing: ${playbackState.lastFailure.error}`;
  } else if (playing) {
    banner.textContent = `Running: ${playbackState.currentLabel || "preparing"} · step ${Math.min(playbackState.index + 1, macro.actions.length)} of ${macro.actions.length}`;
  }
  const progressWrap = $("#progress-wrap");
  progressWrap.hidden = !playing;
  if (playing) {
    const total = Math.max(1, macro.actions.length * playbackState.repetitions);
    $("#progress").value = Math.min(100, playbackState.index / total * 100);
    $("#progress-label").textContent = playbackState.currentLabel || "Preparing…";
    $("#progress-count").textContent = `${Math.min(playbackState.index + 1, total)} / ${total}`;
  }
  $("#action-count").textContent = macro.actions.length;
  renderActions(macro);
  renderLibrary();
}

function renderActions(macro) {
  actionListEl.replaceChildren();
  macro.actions.forEach((action, index) => {
    const item = document.createElement("li");
    item.className = "action-card";
    item.draggable = true;
    item.dataset.index = String(index);
    item.innerHTML = `
      <div class="action-top">
        <div class="action-left">
          <span class="action-index">${index + 1}.</span>
          <span class="action-label"></span>
        </div>
        <div class="action-tools">
          <span class="action-type"></span>
          <button class="icon-action" data-operation="up" title="Move up" aria-label="Move up">↑</button>
          <button class="icon-action" data-operation="down" title="Move down" aria-label="Move down">↓</button>
          <button class="icon-action" data-operation="duplicate" title="Duplicate" aria-label="Duplicate">⧉</button>
          <button class="icon-action delete" data-operation="delete" title="Delete action" aria-label="Delete action">
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M4 7h16M9 7V4h6v3m3 0-.8 13H6.8L6 7m4 4v5m4-5v5" />
            </svg>
          </button>
        </div>
      </div>
      <button class="drag-handle" title="Drag to reorder" aria-label="Drag to reorder">
        <span></span><span></span><span></span><span></span><span></span><span></span>
      </button>
      <div class="action-fields">${actionFields(action)}</div>`;
    item.querySelector(".action-label").textContent = action.label || describeAction(action);
    item.querySelector(".action-type").textContent = typeNames[action.type] || action.type;
    actionListEl.append(item);
  });
}

function actionFields(action) {
  const fields = [];
  fields.push(field("Delay after (ms)", "delayMs", action.delayMs ?? 250, "number"));
  fields.push(onFailField(action.onFail || "stop"));
  if (["click", "doubleClick", "rightClick", "setValue", "setChecked", "selectOption", "pressKey", "submit", "scroll", "waitFor"].includes(action.type)) {
    if (action.type === "click") {
      fields.push(pickerField("Target selector", "selector", action.target?.selectors?.[0] || action.target?.xpath || ""));
    } else {
      fields.push(field("Target selector", "selector", action.target?.selectors?.[0] || "", "text", true));
    }
    fields.push(field("Accessible name / text", "targetText", action.target?.name || action.target?.text || "", "text"));
  }
  switch (action.type) {
    case "clickCoordinates":
      fields.push(`<div class="coordinate-row">
        ${field("X (viewport px)", "x", action.x ?? "", "number")}
        ${field("Y (viewport px)", "y", action.y ?? "", "number")}
        <button type="button" class="secondary pick-coordinate-icon" data-operation="pick-coordinates" title="Pick coordinates on the page" aria-label="Pick coordinates on the page">
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <circle cx="12" cy="12" r="6" />
            <path d="M12 2v3m0 14v3M2 12h3m14 0h3" />
          </svg>
        </button>
      </div>`);
      break;
    case "setValue": fields.push(field("Value", "value", action.value ?? "", "text", true)); break;
    case "selectOption": fields.push(field("Option value", "value", action.value ?? "", "text")); break;
    case "setChecked": fields.push(selectField("Checked", "checked", Boolean(action.checked))); break;
    case "pressKey": fields.push(field("Key", "key", action.key || "Enter", "text")); break;
    case "wait": fields.push(field("Duration (ms)", "durationMs", action.durationMs ?? 1000, "number")); break;
    case "waitFor": fields.push(field("Timeout (ms)", "timeoutMs", action.timeoutMs ?? 10000, "number")); break;
    case "navigate": fields.push(field("URL", "url", action.url || "", "url", true)); break;
  }
  return fields.join("");
}

function field(label, key, value, type, wide = false) {
  const max = key === "x" || key === "y" ? 100000 : 60000;
  return `<label class="${wide ? "wide" : ""}">${escapeHtml(label)}<input data-field="${key}" type="${type}" value="${escapeHtml(String(value))}" ${type === "number" ? `min="0" max="${max}"` : ""}></label>`;
}

function pickerField(label, key, value) {
  return `<label class="wide">${escapeHtml(label)}<span class="picker-input-row"><input data-field="${key}" type="text" value="${escapeHtml(String(value))}"><button type="button" class="secondary pick-icon" data-operation="pick-element" title="Select an element on the page" aria-label="Select an element on the page">◎</button></span></label>`;
}

function selectField(label, key, value) {
  return `<label>${label}<select data-field="${key}"><option value="true" ${value ? "selected" : ""}>Yes</option><option value="false" ${!value ? "selected" : ""}>No</option></select></label>`;
}

function onFailField(value) {
  return `<label>On fail<select data-field="onFail"><option value="stop" ${value !== "continue" ? "selected" : ""}>Stop macro</option><option value="continue" ${value === "continue" ? "selected" : ""}>Continue macro</option></select></label>`;
}

async function createNewMacro() {
  const macro = createMacro(`Macro ${macros.length + 1}`);
  macros.push(macro);
  selectedId = macro.id;
  await persist();
  $("#macro-name").focus();
  $("#macro-name").select();
}

async function deleteSelectedMacro() {
  const macro = selectedMacro();
  if (!macro || !confirm(`Delete "${macro.name}" and all its actions?`)) return;
  if (recordingState?.macroId === macro.id) await stopRecording();
  macros = macros.filter((item) => item.id !== macro.id);
  selectedId = mostRecentlyUpdatedMacro()?.id || null;
  await persist();
}

async function toggleRecording() {
  if (recordingState?.macroId === selectedId) return stopRecording();
  const tab = await activeTab();
  const response = await chrome.runtime.sendMessage({ type: "RECORD_START", macroId: selectedId, tabId: tab?.id });
  if (!response?.ok) return showStatus(response?.error || "Could not start recording.", true);
  showStatus("Recording started.");
}

async function stopRecording() {
  const response = await chrome.runtime.sendMessage({ type: "RECORD_STOP" });
  if (!response?.ok) showStatus(response?.error || "Could not stop recording.", true);
  else showStatus("Recording stopped.");
}

async function playMacro() {
  const tab = await activeTab();
  const response = await chrome.runtime.sendMessage({ type: "PLAY_START", macroId: selectedId, tabId: tab?.id });
  if (!response?.ok) showStatus(response?.error || "Could not start playback.", true);
}

async function stopPlayback() {
  await chrome.runtime.sendMessage({ type: "PLAY_STOP" });
  showStatus("Playback stopped.");
}

function captureShortcut(event) {
  if (["Control", "Alt", "Shift", "Meta"].includes(event.key)) return;
  event.preventDefault();
  if (["Backspace", "Delete"].includes(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey) {
    assignShortcut("");
    return;
  }
  const parts = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey) parts.push("Meta");
  parts.push(event.key.length === 1 ? event.key.toUpperCase() : event.key);
  const shortcut = parts.join("+");
  assignShortcut(shortcut);
}

function saveShortcut() {
  assignShortcut($("#macro-shortcut").value.trim());
}

function assignShortcut(value) {
  const conflict = macros.find((macro) => macro.id !== selectedId &&
    macro.shortcut?.toLowerCase() === value.toLowerCase() && value);
  if (conflict) {
    $("#macro-shortcut").value = selectedMacro()?.shortcut || "";
    showStatus(`That shortcut is already assigned to "${conflict.name}".`, true);
    return;
  }
  $("#macro-shortcut").value = value;
  updateSelected({ shortcut: value });
}

async function addAction() {
  const type = $("#new-action-type").value;
  const action = { id: crypto.randomUUID(), type, label: typeNames[type], delayMs: 250, onFail: "stop" };
  if (["click", "setValue", "pressKey", "selectOption", "waitFor", "scroll", "submit"].includes(type)) {
    action.target = { selectors: [], descriptors: [], xpath: "", tag: "", text: "", role: "", name: "" };
  }
  if (type === "setValue" || type === "selectOption") action.value = "";
  if (type === "pressKey") action.key = "Enter";
  if (type === "wait") action.durationMs = 1000;
  if (type === "waitFor") action.timeoutMs = 10000;
  if (type === "navigate") action.url = "";
  if (type === "setChecked") action.checked = true;
  if (type === "clickCoordinates") {
    action.x = null;
    action.y = null;
  }
  const macro = selectedMacro();
  macro.actions.push(action);
  await persist();
}

async function onActionButton(event) {
  const button = event.target.closest("button[data-operation]");
  if (!button) return;
  const macro = selectedMacro();
  const item = button.closest(".action-card");
  const index = Number(item.dataset.index);
  const operation = button.dataset.operation;
  if (operation === "pick-element" || operation === "pick-coordinates") {
    await startPagePicker(macro.actions[index], operation === "pick-element" ? "element" : "coordinates");
    return;
  }
  if (operation === "delete") macro.actions.splice(index, 1);
  if (operation === "duplicate") macro.actions.splice(index + 1, 0, { ...structuredClone(macro.actions[index]), id: crypto.randomUUID() });
  if (operation === "up" && index > 0) move(macro.actions, index, index - 1);
  if (operation === "down" && index < macro.actions.length - 1) move(macro.actions, index, index + 1);
  await persist();
}

async function startPagePicker(action, mode) {
  const tab = await activeTab();
  const response = await chrome.runtime.sendMessage({
    type: "PICKER_START",
    mode,
    macroId: selectedId,
    actionId: action.id,
    tabId: tab?.id
  });
  if (!response?.ok) {
    showStatus(response?.error || "Could not start the page picker.", true);
    return;
  }
  showStatus(mode === "element"
    ? "Click the element to target. Press Escape to cancel."
    : "Click the desired page coordinates. Press Escape to cancel.");
}

async function onActionChange(event) {
  const input = event.target.closest("[data-field]");
  if (!input) return;
  const macro = selectedMacro();
  const action = macro.actions[Number(input.closest(".action-card").dataset.index)];
  const key = input.dataset.field;
  const max = key === "x" || key === "y" ? 100000
    : ["delayMs", "durationMs", "timeoutMs"].includes(key) ? 60000
      : 100;
  const value = input.type === "number"
    ? Math.min(max,
        Math.max(key === "timeoutMs" ? 500 : 0, Number(input.value) || 0))
    : input.value;
  if (key === "selector" || key === "targetText") {
    action.target ||= { selectors: [], descriptors: [] };
    if (key === "selector") action.target.selectors = value ? [value] : [];
    else {
      action.target.name = value;
      action.target.text = value;
      action.target.descriptors = value ? [{ text: value, tag: action.target.tag || "*" }] : [];
    }
  } else if (key === "checked") action.checked = value === "true";
  else action[key] = value;
  action.label = describeAction(action);
  await persist();
}

function onDragStart(event) {
  const item = event.target.closest(".action-card");
  if (!item) return;
  draggedActionIndex = Number(item.dataset.index);
  item.classList.add("dragging");
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/plain", String(draggedActionIndex));
}

function onDragOver(event) {
  event.preventDefault();
  const item = event.target.closest(".action-card");
  document.querySelectorAll(".action-card").forEach((card) => card.classList.remove("drag-over"));
  item?.classList.add("drag-over");
}

async function onDrop(event) {
  event.preventDefault();
  const target = event.target.closest(".action-card");
  if (!target || draggedActionIndex === null) return;
  const to = Number(target.dataset.index);
  if (to !== draggedActionIndex) {
    const actions = selectedMacro().actions;
    const [action] = actions.splice(draggedActionIndex, 1);
    actions.splice(to, 0, action);
    await persist();
  }
  clearDragState();
}

function clearDragState() {
  draggedActionIndex = null;
  document.querySelectorAll(".action-card").forEach((card) => card.classList.remove("dragging", "drag-over"));
}

async function exportMacros() {
  const blob = new Blob([JSON.stringify({ version: 1, macros }, null, 2)], { type: "application/json" });
  const anchor = document.createElement("a");
  anchor.href = URL.createObjectURL(blob);
  anchor.download = "dom-macros.json";
  anchor.click();
  URL.revokeObjectURL(anchor.href);
  showStatus("Macros exported.");
  showSettingsMessage("Macros exported.");
}

async function importMacros(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error("The JSON file must be smaller than 5 MB.");
    const imported = validateImport(JSON.parse(await file.text()));
    const existingIds = new Set(macros.map((macro) => macro.id));
    const assignedShortcuts = new Set(macros.map((macro) => macro.shortcut?.toLowerCase()).filter(Boolean));
    let clearedShortcuts = 0;
    for (const macro of imported) {
      if (existingIds.has(macro.id)) macro.id = crypto.randomUUID();
      existingIds.add(macro.id);
      const shortcut = macro.shortcut.toLowerCase();
      if (shortcut && assignedShortcuts.has(shortcut)) {
        macro.shortcut = "";
        clearedShortcuts += 1;
      } else if (shortcut) {
        assignedShortcuts.add(shortcut);
      }
    }
    macros = [...macros, ...imported];
    selectedId = imported[0]?.id || selectedId;
    await persist();
    const message = `Imported ${imported.length} macro${imported.length === 1 ? "" : "s"}${clearedShortcuts ? `; cleared ${clearedShortcuts} conflicting shortcut${clearedShortcuts === 1 ? "" : "s"}` : ""}.`;
    showStatus(message);
    showSettingsMessage(message);
  } catch (error) {
    showStatus(`Import failed: ${error.message}`, true);
    showSettingsMessage(`Import failed: ${error.message}`, true);
  } finally {
    event.target.value = "";
  }
}

async function addExcludedSite(event) {
  event.preventDefault();
  let domain;
  try {
    domain = normalizeDomain($("#excluded-site-input").value);
  } catch (error) {
    showSettingsMessage(error.message, true);
    return;
  }
  if (!domain) {
    showSettingsMessage("Enter a website domain.", true);
    return;
  }
  if (excludedSites.includes(domain)) {
    showSettingsMessage(`${domain} is already excluded.`, true);
    return;
  }
  if (!await persistExcludedSites([...excludedSites, domain])) return;
  $("#excluded-site-input").value = "";
  showSettingsMessage(`${domain} added to excluded websites.`);
}

async function removeExcludedSite(event) {
  const button = event.target.closest("button[data-domain]");
  if (!button) return;
  const domain = button.dataset.domain;
  if (!await persistExcludedSites(excludedSites.filter((site) => site !== domain))) return;
  showSettingsMessage(`${domain} removed from excluded websites.`);
}

function normalizeDomain(value) {
  const input = value.trim().toLowerCase();
  if (!input) return "";
  if (/[\s/:?#@*\\]/.test(input)) {
    throw new Error("Enter a domain only, such as example.com.");
  }
  try {
    const domain = new URL(`https://${input}`).hostname.toLowerCase().replace(/\.$/, "");
    if (!domain || domain.length > 253 ||
      !domain.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) {
      throw new Error();
    }
    return domain;
  } catch {
    throw new Error("Enter a valid website domain, such as example.com.");
  }
}

async function persistExcludedSites(sites) {
  try {
    const { [SETTINGS_KEY]: settings = {} } = await chrome.storage.local.get(SETTINGS_KEY);
    await chrome.storage.local.set({ [SETTINGS_KEY]: { ...settings, excludedSites: sites } });
  } catch (error) {
    showSettingsMessage(`Could not save excluded websites: ${error.message}`, true);
    return false;
  }
  excludedSites = sites;
  renderExcludedSites();
  return true;
}

function showSettingsMessage(message, isError = false) {
  const element = $("#settings-message");
  element.textContent = message;
  element.classList.toggle("error", isError);
}

async function toggleTheme() {
  const theme = currentTheme === "dark" ? "light" : "dark";
  const { [SETTINGS_KEY]: settings = {} } = await chrome.storage.local.get(SETTINGS_KEY);
  await chrome.storage.local.set({ [SETTINGS_KEY]: { ...settings, theme } });
  applyTheme(theme);
}

function applyTheme(theme) {
  currentTheme = theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = currentTheme;
  const button = $("#theme-button");
  if (!button) return;
  const darkModeIcon = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z"/></svg>';
  const lightModeIcon = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></svg>';
  const label = currentTheme === "dark" ? "Switch to light mode" : "Switch to dark mode";
  button.innerHTML = currentTheme === "dark" ? lightModeIcon : darkModeIcon;
  button.title = label;
  button.setAttribute("aria-label", label);
}

function onStorageChanged(changes, area) {
  if (area !== "local") return;
  if (changes.macros) macros = changes.macros.newValue || [];
  if (changes.recordingState) recordingState = changes.recordingState.newValue || null;
  if (changes.playbackState) playbackState = changes.playbackState.newValue || null;
  if (changes[SETTINGS_KEY]) {
    const settings = changes[SETTINGS_KEY].newValue || {};
    excludedSites = Array.isArray(settings.excludedSites) ? settings.excludedSites : [];
    renderExcludedSites();
    if (settings.theme !== currentTheme) applyTheme(settings.theme);
  }
  if (!macros.some((macro) => macro.id === selectedId)) selectedId = mostRecentlyUpdatedMacro()?.id || null;
  render();
}

async function updateSelected(values) {
  Object.assign(selectedMacro(), values, { updatedAt: new Date().toISOString() });
  await persist();
}

async function persist() {
  const macro = selectedMacro();
  if (macro) macro.updatedAt = new Date().toISOString();
  await saveMacros(macros);
  render();
}

function selectedMacro() {
  return macros.find((macro) => macro.id === selectedId) || null;
}

function describeAction(action) {
  if (action.type === "navigate") return `Navigate to ${action.url || "URL"}`;
  if (action.type === "clickCoordinates") {
    return Number.isFinite(action.x) && Number.isFinite(action.y)
      ? `Click at (${action.x}, ${action.y})`
      : "Click in coordinates (not selected)";
  }
  if (action.type === "wait") return `Wait ${action.durationMs || 0} ms`;
  if (action.type === "pressKey") return `Press ${action.key || "key"}`;
  if (action.type === "setValue") return `Set value: ${String(action.value || "").slice(0, 35)}`;
  if (["click", "doubleClick", "rightClick", "scroll", "waitFor", "submit"].includes(action.type)) {
    const target = action.target?.name || action.target?.text || action.target?.selectors?.[0] || "element";
    return `${typeNames[action.type]} ${target}`;
  }
  if (action.type === "selectOption") return `Select ${action.value || "option"}`;
  if (action.type === "setChecked") return `${action.checked ? "Check" : "Uncheck"} ${action.target?.name || action.target?.text || "control"}`;
  return action.label || typeNames[action.type] || action.type;
}

function move(array, from, to) {
  const [item] = array.splice(from, 1);
  array.splice(to, 0, item);
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

function showStatus(message, isError = false) {
  const status = $("#status-banner");
  if (!$("#editor").hidden) {
    status.hidden = false;
    status.classList.toggle("error", isError);
    status.textContent = message;
  }
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 3000);
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

initialize().catch((error) => showStatus(`Could not load macros: ${error.message}`, true));
