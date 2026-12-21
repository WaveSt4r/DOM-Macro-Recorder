(() => {
  if (window.__domMacroRecorderInstalled) return;
  window.__domMacroRecorderInstalled = true;

  let recording = false;
  let pendingInput = new Map();
  let recordingActionQueue = Promise.resolve();
  let executionAbortController = null;
  let pickerState = null;
  let highlightNode = null;
  let badge = null;
  const shortcutState = { macros: [], lastRun: 0 };

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "RECORD_START") {
      startRecording();
      sendResponse({ ok: true });
    } else if (message?.type === "RECORD_STOP") {
      stopRecording().then(() => sendResponse({ ok: true }));
      return true;
    } else if (message?.type === "PLAY_ACTION") {
      executionAbortController = new AbortController();
      executeAction(message.action, executionAbortController.signal).then(sendResponse).catch((error) => {
        sendResponse({ ok: false, error: error.message || String(error) });
      });
      return true;
    } else if (message?.type === "PICKER_START") {
      startPicker(message);
      sendResponse({ ok: true });
    } else if (message?.type === "PLAY_STOP") {
      executionAbortController?.abort();
      sendResponse({ ok: true });
    }
    return false;
  });

  chrome.runtime.sendMessage({ type: "CONTENT_READY" }).catch(() => {});
  loadShortcuts();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.macros) loadShortcuts();
  });

  function loadShortcuts() {
    chrome.storage.local.get("macros").then(({ macros = [] }) => {
      shortcutState.macros = macros.filter((macro) => macro.shortcut);
    });
  }

  function startRecording() {
    if (recording) return;
    recording = true;
    pendingInput.clear();
    showBadge();
    document.addEventListener("click", onClick, true);
    document.addEventListener("dblclick", onDoubleClick, true);
    document.addEventListener("contextmenu", onContextMenu, true);
    document.addEventListener("input", onInput, true);
    document.addEventListener("change", onChange, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", onFocus, true);
  }

  async function stopRecording() {
    if (!recording) return;
    flushPendingInputs();
    recording = false;
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("dblclick", onDoubleClick, true);
    document.removeEventListener("contextmenu", onContextMenu, true);
    document.removeEventListener("input", onInput, true);
    document.removeEventListener("change", onChange, true);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("focusin", onFocus, true);
    removeBadge();
    clearHighlight();
    await recordingActionQueue;
  }

  function startPicker(message) {
    if (!["element", "coordinates"].includes(message.mode)) return;
    stopPicker(false);
    const indicator = document.createElement("div");
    indicator.id = "__dom_macro_picker_indicator";
    indicator.textContent = message.mode === "element"
      ? "Select an element · press Esc to cancel"
      : "Select a page coordinate · press Esc to cancel";
    Object.assign(indicator.style, {
      all: "initial",
      position: "fixed",
      zIndex: "2147483647",
      top: "12px",
      left: "50%",
      transform: "translateX(-50%)",
      padding: "9px 14px",
      borderRadius: "8px",
      color: "white",
      background: "#174f91",
      font: "600 12px/1.2 system-ui,sans-serif",
      boxShadow: "0 2px 12px #0005",
      pointerEvents: "none"
    });
    (document.documentElement || document.body).appendChild(indicator);
    pickerState = {
      mode: message.mode,
      macroId: message.macroId,
      actionId: message.actionId,
      indicator,
      highlighted: null,
      previousOutline: "",
      previousOutlineOffset: ""
    };
    document.addEventListener("pointermove", onPickerPointerMove, true);
    document.addEventListener("pointerdown", onPickerSuppress, true);
    document.addEventListener("pointerup", onPickerSuppress, true);
    document.addEventListener("mousedown", onPickerSuppress, true);
    document.addEventListener("mouseup", onPickerSuppress, true);
    document.addEventListener("click", onPickerClick, true);
    document.addEventListener("keydown", onPickerKeyDown, true);
  }

  function stopPicker(notify = false) {
    if (!pickerState) return;
    const state = pickerState;
    document.removeEventListener("pointermove", onPickerPointerMove, true);
    document.removeEventListener("pointerdown", onPickerSuppress, true);
    document.removeEventListener("pointerup", onPickerSuppress, true);
    document.removeEventListener("mousedown", onPickerSuppress, true);
    document.removeEventListener("mouseup", onPickerSuppress, true);
    document.removeEventListener("click", onPickerClick, true);
    document.removeEventListener("keydown", onPickerKeyDown, true);
    restorePickerHighlight(state);
    state.indicator.remove();
    pickerState = null;
    if (notify) {
      chrome.runtime.sendMessage({
        type: "PICKER_CANCELLED",
        macroId: state.macroId
      }).catch(() => {});
    }
  }

  function onPickerPointerMove(event) {
    if (!pickerState) return;
    const target = document.elementFromPoint(event.clientX, event.clientY);
    if (!target || target === pickerState.indicator || pickerState.indicator.contains(target)) return;
    if (target === pickerState.highlighted) return;
    restorePickerHighlight(pickerState);
    pickerState.highlighted = target;
    pickerState.previousOutline = target.style.outline;
    pickerState.previousOutlineOffset = target.style.outlineOffset;
    target.style.outline = "3px solid #2b7de9";
    target.style.outlineOffset = "2px";
  }

  function restorePickerHighlight(state) {
    if (!state?.highlighted) return;
    if (state.highlighted.isConnected) {
      state.highlighted.style.outline = state.previousOutline;
      state.highlighted.style.outlineOffset = state.previousOutlineOffset;
    }
    state.highlighted = null;
  }

  function onPickerSuppress(event) {
    if (!pickerState) return;
    event.stopImmediatePropagation();
  }

  function onPickerClick(event) {
    if (!pickerState || !event.isTrusted) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const state = pickerState;
    const result = {
      type: "PICKER_RESULT",
      macroId: state.macroId,
      actionId: state.actionId,
      mode: state.mode
    };
    if (state.mode === "coordinates") {
      result.x = event.clientX;
      result.y = event.clientY;
    } else {
      const target = document.elementFromPoint(event.clientX, event.clientY) || event.target;
      if (!isElement(target) || isRecorderElement(target)) return;
      result.target = identify(target);
    }
    stopPicker(false);
    chrome.runtime.sendMessage(result).then((response) => {
      if (!response?.ok && response?.error) {
        chrome.runtime.sendMessage({
          type: "PICKER_CANCELLED",
          macroId: state.macroId,
          error: response.error
        }).catch(() => {});
      }
    }).catch(() => {});
  }

  function onPickerKeyDown(event) {
    if (!pickerState || event.key !== "Escape") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    stopPicker(true);
  }

  function onClick(event) {
    if (pickerState) return;
    const target = event.target?.closest?.("button,a,[role=button],[onclick],[data-testid],[data-test],[id],[tabindex]:not([tabindex='-1']),input[type=button],input[type=submit]");
    if (!target || isSensitive(target) || isFormControl(target) || isRecorderElement(target)) return;
    recordTargetAction("click", target, { label: `Click ${describe(target)}`, recordedAt: Date.now() });
    highlight(target);
  }

  function onDoubleClick(event) {
    if (pickerState) return;
    const target = event.target?.closest?.("button,a,[role=button],[onclick],[data-testid],[data-test],[id],[tabindex]:not([tabindex='-1']),input[type=button],input[type=submit]");
    if (!target || isSensitive(target) || isFormControl(target) || isRecorderElement(target)) return;
    recordTargetAction("doubleClick", target, { label: `Double-click ${describe(target)}`, recordedAt: Date.now() });
    highlight(target);
  }

  function onContextMenu(event) {
    if (pickerState) return;
    const target = event.target?.closest?.("button,a,[role=button],[data-testid]");
    if (!target || isRecorderElement(target)) return;
    recordTargetAction("rightClick", target, { label: `Right-click ${describe(target)}` });
    highlight(target);
  }

  function onInput(event) {
    if (pickerState) return;
    const target = event.target;
    if (!isTextControl(target) || isSensitive(target)) return;
    const key = target;
    clearTimeout(pendingInput.get(key)?.timer);
    const timer = setTimeout(() => recordInputValue(target), 500);
    pendingInput.set(key, { timer });
    highlight(target);
  }

  function recordInputValue(target) {
    const pending = pendingInput.get(target);
    if (pending) clearTimeout(pending.timer);
    pendingInput.delete(target);
    if (!target.isConnected || isSensitive(target)) return;
    sendAction({
      type: "setValue",
      target: identify(target),
      value: target.value,
      label: `Set ${describe(target)}`
    });
  }

  function flushPendingInputs() {
    for (const target of pendingInput.keys()) recordInputValue(target);
  }

  function onChange(event) {
    if (pickerState) return;
    const target = event.target;
    if (isSensitive(target)) return;
    if (target.matches?.('input[type="checkbox"]')) {
      sendAction({
        type: "setChecked",
        target: identify(target),
        checked: target.checked,
        label: `${target.checked ? "Check" : "Uncheck"} ${describe(target)}`
      });
    } else if (target.matches?.('input[type="radio"]')) {
      sendAction({
        type: "setChecked",
        target: identify(target),
        checked: true,
        label: `Select ${describe(target)}`
      });
    } else if (target.matches?.("select")) {
      sendAction({
        type: "selectOption",
        target: identify(target),
        value: target.value,
        label: `Select option in ${describe(target)}`
      });
    }
    highlight(target);
  }

  function onKeyDown(event) {
    if (pickerState) return;
    const key = normalizeKey(event.key);
    if (!["Enter", "Tab", "Escape"].includes(key)) return;
    const target = event.target;
    if (isSensitive(target)) return;
    if (isTextControl(target)) flushPendingInputs();
    sendAction({
      type: "pressKey",
      target: isElement(target) ? identify(target) : null,
      key,
      label: `Press ${key}`
    });
  }

  function onFocus(event) {
    if (pickerState) return;
    if (isElement(event.target) && !isSensitive(event.target)) highlight(event.target);
  }

  function recordTargetAction(type, target, extra) {
    sendAction({ type, target: identify(target), ...extra });
  }

  function sendAction(action) {
    const task = recordingActionQueue.then(() => chrome.runtime.sendMessage({
      type: "RECORDED_ACTION",
      action: { ...action, url: location.href, delayMs: 250 }
    })).then((result) => {
      if (result?.ok) updateBadge();
    });
    recordingActionQueue = task.catch(() => {});
    return task;
  }

  function identify(element) {
    const candidates = [];
    if (element.id) candidates.push(`#${CSS.escape(element.id)}`);
    for (const attr of ["data-testid", "data-test", "name", "aria-label"]) {
      const value = element.getAttribute(attr);
      if (value) candidates.push(`${element.tagName.toLowerCase()}[${attr}="${escapeAttribute(value)}"]`);
    }
    const role = element.getAttribute("role") || implicitRole(element);
    const name = accessibleName(element) || (role ? readableText(element) : "");
    if (role && name) {
      candidates.push({
        role,
        name
      });
    }
    const contextSelector = contextualSelector(element);
    if (contextSelector) candidates.push(contextSelector);
    const text = readableText(element);
    if (text && text.length <= 80) candidates.push({ text, tag: element.tagName.toLowerCase() });
    return {
      selectors: [...new Set(candidates.filter((candidate) => typeof candidate === "string"))],
      descriptors: candidates.filter((candidate) => typeof candidate !== "string"),
      xpath: xpathFor(element),
      tag: element.tagName.toLowerCase(),
      text: text.slice(0, 100),
      role: element.getAttribute("role") || implicitRole(element),
      name: accessibleName(element)
    };
  }

  function findTarget(descriptor) {
    if (!descriptor) throw new Error("This action has no target element configured.");
    for (const selector of descriptor.selectors || []) {
      let matches;
      try {
        matches = document.querySelectorAll(selector);
      } catch {
        continue;
      }
      if (matches.length === 1) return matches[0];
    }
    for (const item of descriptor.descriptors || []) {
      if (item.role && item.name) {
        const roleMatches = Array.from(document.querySelectorAll("[role],button,a[href],input,select,textarea"))
          .filter((element) =>
            (element.getAttribute("role") || implicitRole(element)) === item.role &&
            (accessibleName(element) || readableText(element)) === item.name);
        if (roleMatches.length === 1) return roleMatches[0];
      }
      const matches = Array.from(document.querySelectorAll(item.tag || "*"))
        .filter((element) => readableText(element) === item.text);
      if (matches.length === 1) return matches[0];
      const visibleMatch = uniqueVisibleMatch(matches);
      if (visibleMatch) return visibleMatch;
    }
    if (descriptor.role && descriptor.name) {
      const matches = Array.from(document.querySelectorAll("[role],button,a[href],input,select,textarea"))
        .filter((element) =>
          (element.getAttribute("role") || implicitRole(element)) === descriptor.role &&
          (accessibleName(element) || readableText(element)) === descriptor.name);
      if (matches.length === 1) return matches[0];
    }
    if (descriptor.xpath) {
      try {
        const result = document.evaluate(descriptor.xpath, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        if (result.snapshotLength === 1) return result.snapshotItem(0);
      } catch {
        // Continue to a useful not-found error.
      }
    }
    if (descriptor.text) {
      const matches = Array.from(document.querySelectorAll(descriptor.tag || "*"))
        .filter((element) => readableText(element) === descriptor.text);
      if (matches.length === 1) return matches[0];
      const visibleMatch = uniqueVisibleMatch(matches);
      if (visibleMatch) return visibleMatch;
      if (matches.length > 1) {
        throw new Error(`The target text "${descriptor.text}" matched multiple elements. No contextual selector or XPath fallback uniquely identified the target.`);
      }
    }
    throw new Error(`Could not uniquely identify ${descriptor.name || descriptor.text || descriptor.tag || "the target element"}.`);
  }

  async function executeAction(action, signal) {
    if (signal.aborted) throw new Error("Playback was stopped.");
    if (action.type === "clickCoordinates") {
      if (typeof action.x !== "number" || typeof action.y !== "number" ||
          action.x < 0 || action.y < 0 || action.x >= window.innerWidth || action.y >= window.innerHeight) {
        throw new Error("The coordinate target is missing or outside the current viewport. Pick it again.");
      }
      const target = document.elementFromPoint(action.x, action.y);
      if (!target) throw new Error("No page element exists at the saved coordinates.");
      await waitUntilReady(target, action.timeoutMs, signal);
      if (signal.aborted) throw new Error("Playback was stopped.");
      highlight(target);
      target.dispatchEvent(new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: action.x,
        clientY: action.y
      }));
      return { ok: true };
    }
    if (action.type === "wait") {
      await sleep(Math.max(0, Math.min(60000, Number(action.durationMs) || 0)), signal);
      return { ok: true };
    }
    if (action.type === "navigate") {
      if (!isSafeUrl(action.url)) throw new Error("The navigation URL must use HTTP or HTTPS.");
      location.assign(action.url);
      return { ok: true };
    }
    if (action.type === "waitFor") {
      const target = await waitForElement(action.target, action.timeoutMs, signal);
      await waitUntilReady(target, action.timeoutMs, signal);
      return { ok: true };
    }
    const target = findTarget(action.target);
    await waitUntilReady(target, action.timeoutMs, signal);
    if (signal.aborted) throw new Error("Playback was stopped.");
    highlight(target);
    switch (action.type) {
      case "click":
        target.click();
        break;
      case "doubleClick":
        target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
        target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
        target.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, view: window }));
        break;
      case "rightClick":
        target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, view: window }));
        break;
      case "setValue":
        setValue(target, String(action.value ?? ""));
        break;
      case "setChecked":
        if (!("checked" in target)) throw new Error("The target is not a checkbox or radio button.");
        target.checked = Boolean(action.checked);
        target.dispatchEvent(new Event("input", { bubbles: true }));
        target.dispatchEvent(new Event("change", { bubbles: true }));
        break;
      case "selectOption":
        if (!target.matches("select")) throw new Error("The target is not a select element.");
        target.value = String(action.value ?? "");
        target.dispatchEvent(new Event("input", { bubbles: true }));
        target.dispatchEvent(new Event("change", { bubbles: true }));
        break;
      case "pressKey":
        target.dispatchEvent(new KeyboardEvent("keydown", { key: action.key, bubbles: true, cancelable: true }));
        target.dispatchEvent(new KeyboardEvent("keyup", { key: action.key, bubbles: true, cancelable: true }));
        break;
      case "submit":
        if (target instanceof HTMLFormElement) target.requestSubmit();
        else target.closest("form")?.requestSubmit();
        break;
      case "scroll":
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        break;
      default:
        throw new Error(`Unsupported action type: ${action.type}`);
    }
    return { ok: true };
  }

  function setValue(target, value) {
    const prototype = target instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : target instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (setter) setter.call(target, value);
    else target.value = value;
    target.dispatchEvent(new Event("input", { bubbles: true }));
    target.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function waitForElement(descriptor, timeoutMs = 10000, signal) {
    const timeout = Math.min(60000, Math.max(500, Number(timeoutMs) || 10000));
    const existing = safelyFindTarget(descriptor);
    if (existing) return existing;
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        observer.disconnect();
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        cleanup();
        reject(new Error("Playback was stopped."));
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out after ${timeout} ms waiting for an element.`));
      }, timeout);
      const observer = new MutationObserver(() => {
        const element = safelyFindTarget(descriptor);
        if (element) {
          cleanup();
          resolve(element);
        }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  }

  function safelyFindTarget(descriptor) {
    try {
      return findTarget(descriptor);
    } catch {
      return null;
    }
  }

  function contextualSelector(element) {
    for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const anchor = uniqueAnchorSelector(ancestor);
      if (!anchor) continue;
      const segments = [];
      for (let node = element; node && node !== ancestor; node = node.parentElement) {
        const sameTagSiblings = Array.from(node.parentElement?.children || [])
          .filter((sibling) => sibling.tagName === node.tagName);
        const index = sameTagSiblings.indexOf(node) + 1;
        const position = sameTagSiblings.length > 1 ? `:nth-of-type(${index})` : "";
        segments.unshift(`${node.tagName.toLowerCase()}${position}`);
      }
      if (!segments.length) continue;
      const candidate = `${anchor} > ${segments.join(" > ")}`;
      try {
        const matches = document.querySelectorAll(candidate);
        if (matches.length === 1 && matches[0] === element) return candidate;
      } catch {
        // Continue searching for a usable stable ancestor.
      }
    }
    return "";
  }

  function uniqueAnchorSelector(element) {
    const candidates = [];
    if (element.id) candidates.push(`#${CSS.escape(element.id)}`);
    for (const attr of ["data-testid", "data-test", "name", "aria-label"]) {
      const value = element.getAttribute(attr);
      if (value) candidates.push(`${element.tagName.toLowerCase()}[${attr}="${escapeAttribute(value)}"]`);
    }
    for (const selector of candidates) {
      try {
        const matches = document.querySelectorAll(selector);
        if (matches.length === 1 && matches[0] === element) return selector;
      } catch {
        // Ignore invalid page-provided attributes and try the next anchor.
      }
    }
    return "";
  }

  function uniqueVisibleMatch(elements) {
    const visible = elements.filter((element) => {
      const style = getComputedStyle(element);
      return style.display !== "none" && style.visibility !== "hidden" &&
        Number(style.opacity) !== 0 && element.getClientRects().length > 0 &&
        !element.disabled;
    });
    return visible.length === 1 ? visible[0] : null;
  }

  async function waitUntilReady(element, timeoutMs = 10000, signal) {
    const timeout = Math.min(60000, Math.max(500, Number(timeoutMs) || 10000));
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (signal?.aborted) throw new Error("Playback was stopped.");
      if (!element.isConnected) throw new Error("The target element was removed from the page.");
      const style = getComputedStyle(element);
      const visible = style.display !== "none" && style.visibility !== "hidden" &&
        Number(style.opacity) !== 0 && element.getClientRects().length > 0;
      if (visible && !element.disabled) return;
      if (element.disabled) throw new Error("The target element is disabled.");
      await sleep(100, signal);
    }
    throw new Error(`The target element did not become visible within ${timeout} ms.`);
  }

  function onShortcut(event) {
    if (event.repeat || event.isComposing || event.altGraphKey || !event.key) return;
    const macro = shortcutState.macros.find((item) => shortcutMatches(item.shortcut, event));
    if (!macro || Date.now() - shortcutState.lastRun < 700) return;
    shortcutState.lastRun = Date.now();
    event.preventDefault();
    event.stopPropagation();
    chrome.runtime.sendMessage({ type: "SHORTCUT_RUN", macroId: macro.id }).catch(() => {});
  }
  window.addEventListener("keydown", onShortcut, true);

  function shortcutMatches(shortcut, event) {
    const parsed = parseShortcut(shortcut);
    if (!parsed) return false;
    const key = event.key.toLowerCase();
    return parsed.key === key &&
      parsed.ctrl === event.ctrlKey &&
      parsed.alt === event.altKey &&
      parsed.shift === event.shiftKey &&
      parsed.meta === event.metaKey;
  }

  function parseShortcut(shortcut) {
    const parts = String(shortcut).split("+").map((part) => part.trim().toLowerCase()).filter(Boolean);
    if (!parts.length) return null;
    const key = parts.find((part) => !["ctrl", "control", "alt", "shift", "meta", "cmd", "command"].includes(part));
    if (!key) return null;
    return {
      key,
      ctrl: parts.includes("ctrl") || parts.includes("control"),
      alt: parts.includes("alt"),
      shift: parts.includes("shift"),
      meta: parts.includes("meta") || parts.includes("cmd") || parts.includes("command")
    };
  }

  function showBadge() {
    removeBadge();
    badge = document.createElement("div");
    badge.id = "__dom_macro_recorder_badge";
    badge.textContent = "● Recording · 0 actions";
    Object.assign(badge.style, {
      all: "initial", position: "fixed", zIndex: "2147483647", top: "12px", right: "12px",
      padding: "8px 12px", borderRadius: "8px", color: "white", background: "#c53030",
      font: "600 12px/1.2 system-ui,sans-serif", boxShadow: "0 2px 12px #0005",
      pointerEvents: "none"
    });
    (document.documentElement || document.body).appendChild(badge);
  }

  function updateBadge() {
    if (!badge) return;
    chrome.storage.local.get("macros").then(({ macros = [] }) => {
      const recordingId = chrome.storage.local.get("recordingState");
      recordingId.then(({ recordingState }) => {
        const macro = macros.find((item) => item.id === recordingState?.macroId);
        badge.textContent = `● Recording · ${macro?.actions?.length || 0} actions`;
      });
    });
  }

  function removeBadge() {
    badge?.remove();
    badge = null;
  }

  function highlight(element) {
    if (!element?.isConnected) return;
    clearHighlight();
    highlightNode = element;
    element.dataset.domMacroPreviousOutline = element.style.outline || "";
    element.style.outline = "3px solid #2b7de9";
    element.style.outlineOffset = "2px";
    setTimeout(clearHighlight, 700);
  }

  function clearHighlight() {
    if (!highlightNode) return;
    if (highlightNode.isConnected) {
      highlightNode.style.outline = highlightNode.dataset.domMacroPreviousOutline || "";
      delete highlightNode.dataset.domMacroPreviousOutline;
      highlightNode.style.outlineOffset = "";
    }
    highlightNode = null;
  }

  function isSensitive(element) {
    if (!isElement(element)) return false;
    const inputType = (element.getAttribute("type") || "").toLowerCase();
    const attrs = ["name", "id", "autocomplete", "aria-label", "placeholder"]
      .map((name) => element.getAttribute(name) || "").join(" ").toLowerCase();
    return inputType === "password" || /credit[-_ ]?card|cc-|cvv|cvc|one[-_ ]?time[-_ ]?code|otp|token|secret|authenticator/.test(attrs);
  }

  function isFormControl(element) {
    return element.matches("input:not([type=button]):not([type=submit]):not([type=reset]),textarea,select,label,option");
  }

  function isTextControl(element) {
    return isElement(element) &&
      (element instanceof HTMLTextAreaElement ||
       (element instanceof HTMLInputElement && !["password", "hidden", "button", "submit", "checkbox", "radio", "file"].includes(element.type)));
  }

  function isElement(value) {
    return value instanceof Element;
  }

  function isRecorderElement(element) {
    return element?.id === "__dom_macro_recorder_badge";
  }

  function describe(element) {
    return accessibleName(element) || readableText(element) ||
      (element.id ? `#${element.id}` : element.tagName.toLowerCase());
  }

  function accessibleName(element) {
    return element.getAttribute("aria-label") ||
      (element.labels && Array.from(element.labels).map((label) => readableText(label)).join(" ").trim()) ||
      element.getAttribute("title") || "";
  }

  function implicitRole(element) {
    if (element.matches("button,input[type=button],input[type=submit]")) return "button";
    if (element.matches("a[href]")) return "link";
    if (element.matches("input[type=checkbox]")) return "checkbox";
    if (element.matches("input[type=radio]")) return "radio";
    return "";
  }

  function readableText(element) {
    return (element.innerText || element.value || element.textContent || "").trim().replace(/\s+/g, " ");
  }

  function xpathFor(element) {
    const parts = [];
    for (let node = element; node && node.nodeType === Node.ELEMENT_NODE; node = node.parentElement) {
      let index = 1;
      for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
        if (sibling.tagName === node.tagName) index += 1;
      }
      parts.unshift(`${node.tagName.toLowerCase()}[${index}]`);
      if (node.id) {
        parts[0] = `*[@id="${node.id}"]`;
        break;
      }
    }
    return `/${parts.join("/")}`;
  }

  function escapeAttribute(value) {
    return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  }

  function normalizeKey(key) {
    return key === "Esc" ? "Escape" : key;
  }

  function isSafeUrl(url) {
    try {
      return ["http:", "https:"].includes(new URL(url).protocol);
    } catch {
      return false;
    }
  }

  function sleep(ms, signal) {
    if (signal?.aborted) return Promise.reject(new Error("Playback was stopped."));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Error("Playback was stopped."));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
})();
