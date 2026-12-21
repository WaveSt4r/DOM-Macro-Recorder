const MACROS_KEY = "macros";
const RECORDING_KEY = "recordingState";
const PLAYBACK_KEY = "playbackState";
const SETTINGS_KEY = "settings";
let recordingQueue = Promise.resolve();

chrome.runtime.onInstalled.addListener(async () => {
  const data = await chrome.storage.local.get([MACROS_KEY, SETTINGS_KEY]);
  if (!Array.isArray(data[MACROS_KEY])) {
    await chrome.storage.local.set({ [MACROS_KEY]: [] });
  }
  if (!data[SETTINGS_KEY]) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: { excludedSites: [] } });
  }
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender).then(sendResponse).catch((error) => {
    sendResponse({ ok: false, error: error.message || String(error) });
  });
  return true;
});

async function handleMessage(message, sender) {
  switch (message?.type) {
    case "RECORD_START":
      return startRecording(message.macroId, message.tabId);
    case "RECORD_STOP":
      return stopRecording();
    case "RECORDED_ACTION":
      return addRecordedAction(message.action, sender.tab?.id);
    case "PICKER_START":
      return startPicker(message, message.tabId);
    case "PICKER_RESULT":
      return recordPickerResult(message, sender.tab?.id);
    case "PICKER_CANCELLED":
      chrome.runtime.sendMessage({
        type: "PICKER_CANCELLED",
        macroId: message.macroId,
        error: message.error
      }).catch(() => {});
      return { ok: true };
    case "PLAY_START":
      return startPlayback(message.macroId, message.tabId);
    case "PLAY_STOP":
      await stopPlayback();
      return { ok: true };
    case "GET_STATE": {
      const state = await chrome.storage.local.get([RECORDING_KEY, PLAYBACK_KEY]);
      return {
        ok: true,
        recording: state[RECORDING_KEY] || null,
        playback: state[PLAYBACK_KEY] || null
      };
    }
    case "CONTENT_READY":
      return resumeOnTab(sender.tab?.id);
    case "SHORTCUT_RUN":
      return startPlayback(message.macroId, sender.tab?.id);
    default:
      return { ok: false, error: "Unknown extension message." };
  }
}

async function startPicker(message, requestedTabId) {
  const tabId = requestedTabId ?? (await getActiveTab())?.id;
  if (!tabId) return { ok: false, error: "No active browser tab is available." };
  if (!["element", "coordinates"].includes(message.mode)) {
    return { ok: false, error: "The picker mode is invalid." };
  }
  const { macros = [], [SETTINGS_KEY]: settings = { excludedSites: [] } } =
    await chrome.storage.local.get([MACROS_KEY, SETTINGS_KEY]);
  const macro = macros.find((item) => item.id === message.macroId);
  const action = macro?.actions.find((item) => item.id === message.actionId);
  const expectedType = message.mode === "element" ? "click" : "clickCoordinates";
  if (!action || action.type !== expectedType) {
    return { ok: false, error: "The selected action is no longer available for picking." };
  }
  const tab = await chrome.tabs.get(tabId);
  if (!isHttpPage(tab.url)) {
    return { ok: false, error: "Picking is unavailable on this browser page." };
  }
  if (isExcluded(tab.url, settings?.excludedSites || [])) {
    return { ok: false, error: "This website is excluded." };
  }
  await sendToTab(tabId, {
    type: "PICKER_START",
    mode: message.mode,
    macroId: message.macroId,
    actionId: message.actionId
  });
  return { ok: true };
}

async function recordPickerResult(message, tabId) {
  if (!tabId || !["element", "coordinates"].includes(message.mode)) {
    return { ok: false, error: "The picked target is invalid." };
  }
  const { [MACROS_KEY]: macros = [] } = await chrome.storage.local.get(MACROS_KEY);
  const macro = macros.find((item) => item.id === message.macroId);
  const action = macro?.actions.find((item) => item.id === message.actionId);
  const expectedType = message.mode === "element" ? "click" : "clickCoordinates";
  if (!action || action.type !== expectedType) {
    return { ok: false, error: "The selected action no longer exists." };
  }
  if (message.mode === "element") {
    const target = message.target;
    if (!target || !Array.isArray(target.selectors) || typeof target.tag !== "string") {
      return { ok: false, error: "The picked element could not be identified." };
    }
    action.target = {
      selectors: target.selectors.filter((value) => typeof value === "string").slice(0, 20),
      descriptors: Array.isArray(target.descriptors) ? target.descriptors.slice(0, 20) : [],
      xpath: typeof target.xpath === "string" ? target.xpath.slice(0, 1000) : "",
      tag: target.tag.slice(0, 50),
      text: typeof target.text === "string" ? target.text.slice(0, 500) : "",
      role: typeof target.role === "string" ? target.role.slice(0, 50) : "",
      name: typeof target.name === "string" ? target.name.slice(0, 200) : ""
    };
    action.label = `Click ${target.name || target.text || target.tag}`;
  } else {
    const x = Number(message.x);
    const y = Number(message.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 100000 || y > 100000) {
      return { ok: false, error: "The picked coordinates are invalid." };
    }
    action.x = x;
    action.y = y;
    action.label = `Click at (${x}, ${y})`;
  }
  macro.updatedAt = new Date().toISOString();
  await chrome.storage.local.set({ [MACROS_KEY]: macros });
  chrome.runtime.sendMessage({
    type: "PICKER_COMPLETE",
    macroId: message.macroId,
    mode: message.mode
  }).catch(() => {});
  return { ok: true };
}

async function startRecording(macroId, requestedTabId) {
  const tabId = requestedTabId ?? (await getActiveTab())?.id;
  if (!tabId) return { ok: false, error: "No active browser tab is available." };
  const tab = await chrome.tabs.get(tabId);
  if (!isHttpPage(tab.url)) {
    return { ok: false, error: "Recording is unavailable on this browser page." };
  }
  const { macros = [], [SETTINGS_KEY]: settings = { excludedSites: [] } } =
    await chrome.storage.local.get([MACROS_KEY, SETTINGS_KEY]);
  if (!macros.some((macro) => macro.id === macroId)) {
    return { ok: false, error: "The selected macro no longer exists." };
  }
  if (isExcluded(tab.url, settings?.excludedSites || [])) {
    return { ok: false, error: "This website is excluded from recording." };
  }
  await chrome.storage.local.set({
    [RECORDING_KEY]: { macroId, tabId, startedAt: Date.now(), lastUrl: tab.url }
  });
  await sendToTab(tabId, { type: "RECORD_START" });
  return { ok: true };
}

async function stopRecording() {
  const { [RECORDING_KEY]: recording } = await chrome.storage.local.get(RECORDING_KEY);
  if (recording?.tabId) {
    try {
      await chrome.tabs.sendMessage(recording.tabId, { type: "RECORD_STOP" });
    } catch {
      // The tab may have navigated or closed while recording.
    }
  }
  await chrome.storage.local.remove(RECORDING_KEY);
  return { ok: true };
}

async function addRecordedAction(action, tabId) {
  const task = recordingQueue.then(() => appendRecordedAction(action, tabId));
  recordingQueue = task.catch(() => {});
  return task;
}

async function appendRecordedAction(action, tabId) {
  if (!action || typeof action.type !== "string") {
    return { ok: false, error: "The recorded action is invalid." };
  }
  const { [RECORDING_KEY]: recording, [MACROS_KEY]: macros = [] } =
    await chrome.storage.local.get([RECORDING_KEY, MACROS_KEY]);
  if (!recording || recording.tabId !== tabId) return { ok: false };
  const macro = macros.find((item) => item.id === recording.macroId);
  if (!macro) return { ok: false, error: "The recording macro was deleted." };
  if (action.type === "doubleClick") {
    const actions = macro.actions;
    const second = actions[actions.length - 1];
    const first = actions[actions.length - 2];
    const sameTarget = JSON.stringify(first?.target) === JSON.stringify(action.target);
    const recent = Number(second?.recordedAt) - Number(first?.recordedAt) <= 1000;
    if (first?.type === "click" && second?.type === "click" && sameTarget && recent) {
      actions.splice(-2, 2);
    }
  }
  macro.actions.push({
    ...action,
    id: crypto.randomUUID(),
    delayMs: action.delayMs ?? 250,
    onFail: action.onFail === "continue" ? "continue" : "stop"
  });
  macro.updatedAt = new Date().toISOString();
  await chrome.storage.local.set({ [MACROS_KEY]: macros });
  return { ok: true };
}

async function startPlayback(macroId, requestedTabId) {
  const { [MACROS_KEY]: macros = [], [PLAYBACK_KEY]: current } =
    await chrome.storage.local.get([MACROS_KEY, PLAYBACK_KEY]);
  if (current?.status === "running") {
    return { ok: false, error: "A macro is already running. Stop it before starting another." };
  }
  const macro = macros.find((item) => item.id === macroId);
  if (!macro) return { ok: false, error: "Macro not found." };
  const tabId = requestedTabId ?? (await getActiveTab())?.id;
  if (!tabId) return { ok: false, error: "No active browser tab is available." };
  const repetitions = Math.max(1, Math.min(100, Number(macro.repetitions) || 1));
  const state = {
    runId: crypto.randomUUID(),
    macroId,
    tabId,
    status: "running",
    index: 0,
    repetition: 0,
    repetitions,
    inFlight: false,
    currentLabel: "",
    failureCount: 0,
    lastFailure: null,
    startedAt: Date.now()
  };
  await chrome.storage.local.set({ [PLAYBACK_KEY]: state });
  await schedulePlayback(100);
  return { ok: true };
}

async function stopPlayback(reason) {
  const { [PLAYBACK_KEY]: playback } = await chrome.storage.local.get(PLAYBACK_KEY);
  await chrome.alarms.clear("macro-playback");
  await chrome.storage.local.remove(PLAYBACK_KEY);
  if (playback?.tabId) {
    try {
      await chrome.tabs.sendMessage(playback.tabId, { type: "PLAY_STOP" });
    } catch {
      // The tab may no longer have a content script.
    }
  }
  if (reason) {
    chrome.runtime.sendMessage({ type: "PLAYBACK_FINISHED", ok: false, error: reason })
      .catch(() => {});
  }
}

async function schedulePlayback(delayMs) {
  await chrome.alarms.create("macro-playback", { when: Date.now() + Math.max(50, delayMs) });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "macro-playback") runPlaybackStep();
});

async function runPlaybackStep() {
  const { [PLAYBACK_KEY]: state, [MACROS_KEY]: macros = [] } =
    await chrome.storage.local.get([PLAYBACK_KEY, MACROS_KEY]);
  if (!state || state.status !== "running" || state.inFlight) return;
  const macro = macros.find((item) => item.id === state.macroId);
  if (!macro) return stopPlayback("The macro was deleted during playback.");

  if (state.index >= macro.actions.length) {
    if (state.repetition + 1 >= state.repetitions) {
      await chrome.storage.local.remove(PLAYBACK_KEY);
      chrome.runtime.sendMessage({
        type: "PLAYBACK_FINISHED",
        ok: true,
        failureCount: state.failureCount || 0,
        lastFailure: state.lastFailure || null
      }).catch(() => {});
      return;
    }
    state.repetition += 1;
    state.index = 0;
  }

  const action = macro.actions[state.index];
  if (!action) return stopPlayback("The current macro action is missing.");
  state.inFlight = true;
  state.currentLabel = action.label || action.type;
  await chrome.storage.local.set({ [PLAYBACK_KEY]: state });
  try {
    const result = await sendActionToTab(state.tabId, action);
    if (!result?.ok) throw new Error(result?.error || "The page rejected the action.");
    await finishStep(state, action);
  } catch (error) {
    const { [PLAYBACK_KEY]: current } = await chrome.storage.local.get(PLAYBACK_KEY);
    if (!current || current.runId !== state.runId || !current.inFlight) return;
    const tab = await chrome.tabs.get(state.tabId).catch(() => null);
    if (tab && tab.status === "loading") {
      // A click can unload its content script before it can reply. The next
      // completed document confirms that the navigation-producing action ran.
      return;
    }
    if (action.onFail === "continue") {
      state.failureCount = (state.failureCount || 0) + 1;
      state.lastFailure = {
        actionNumber: state.index + 1,
        error: error.message || String(error)
      };
      await chrome.storage.local.set({ [PLAYBACK_KEY]: state });
      chrome.runtime.sendMessage({
        type: "PLAYBACK_ACTION_FAILED",
        macroId: state.macroId,
        ...state.lastFailure
      }).catch(() => {});
      await finishStep(state, action);
      return;
    }
    state.inFlight = false;
    await chrome.storage.local.set({ [PLAYBACK_KEY]: state });
    await stopPlayback(`Action ${state.index + 1} failed: ${error.message}`);
  }
}

async function finishStep(previousState, action) {
  const { [PLAYBACK_KEY]: current } = await chrome.storage.local.get(PLAYBACK_KEY);
  if (!current || current.runId !== previousState.runId || !current.inFlight) return;
  current.index += 1;
  current.inFlight = false;
  current.currentLabel = "";
  await chrome.storage.local.set({ [PLAYBACK_KEY]: current });
  await schedulePlayback(Math.max(50, Number(action.delayMs) || 0));
}

async function sendActionToTab(tabId, action) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: "PLAY_ACTION", action });
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    return chrome.tabs.sendMessage(tabId, { type: "PLAY_ACTION", action });
  }
}

async function sendToTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    return chrome.tabs.sendMessage(tabId, message);
  }
}

async function resumeOnTab(tabId) {
  if (!tabId) return { ok: true };
  const { [RECORDING_KEY]: recording, [PLAYBACK_KEY]: playback } =
    await chrome.storage.local.get([RECORDING_KEY, PLAYBACK_KEY]);
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const settingsData = await chrome.storage.local.get(SETTINGS_KEY);
  const excluded = tab && isExcluded(tab.url, settingsData[SETTINGS_KEY]?.excludedSites || []);
  if (recording?.tabId === tabId && !excluded) {
    await chrome.tabs.sendMessage(tabId, { type: "RECORD_START" }).catch(() => {});
  }
  if (playback?.tabId === tabId && playback.status === "running") {
    if (playback.inFlight) {
      playback.index += 1;
      playback.inFlight = false;
      await chrome.storage.local.set({ [PLAYBACK_KEY]: playback });
    }
    await schedulePlayback(150);
  }
  return { ok: true };
}

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete") return;
  const { [RECORDING_KEY]: recording, [PLAYBACK_KEY]: playback } =
    await chrome.storage.local.get([RECORDING_KEY, PLAYBACK_KEY]);
  if (recording?.tabId === tabId && isHttpPage(tab.url)) {
    const settingsData = await chrome.storage.local.get(SETTINGS_KEY);
    if (!isExcluded(tab.url, settingsData[SETTINGS_KEY]?.excludedSites || [])) {
      if (recording.lastUrl !== tab.url) {
        await addRecordedAction({
          type: "navigate",
          url: tab.url,
          label: `Navigate to ${new URL(tab.url).host}`,
          delayMs: 500
        }, tabId);
        recording.lastUrl = tab.url;
        await chrome.storage.local.set({ [RECORDING_KEY]: recording });
      }
    }
  }
  if (playback?.tabId === tabId && playback.status === "running") {
    if (playback.inFlight) {
      playback.index += 1;
      playback.inFlight = false;
      playback.currentLabel = "";
      await chrome.storage.local.set({ [PLAYBACK_KEY]: playback });
    }
    await schedulePlayback(200);
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { [PLAYBACK_KEY]: playback, [RECORDING_KEY]: recording } =
    await chrome.storage.local.get([PLAYBACK_KEY, RECORDING_KEY]);
  if (playback?.tabId === tabId) await stopPlayback("The browser tab was closed.");
  if (recording?.tabId === tabId) await chrome.storage.local.remove(RECORDING_KEY);
});

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

function isHttpPage(url = "") {
  return /^https?:\/\//i.test(url);
}

function isExcluded(url, domains) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return domains.some((domain) => {
      const normalized = String(domain).trim().toLowerCase();
      return normalized && (host === normalized || host.endsWith(`.${normalized}`));
    });
  } catch {
    return false;
  }
}
