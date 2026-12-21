export const MACROS_KEY = "macros";
export const SETTINGS_KEY = "settings";

export async function getMacros() {
  const { [MACROS_KEY]: macros = [] } = await chrome.storage.local.get(MACROS_KEY);
  return Array.isArray(macros) ? macros : [];
}

export async function saveMacros(macros) {
  await chrome.storage.local.set({ [MACROS_KEY]: macros });
}

export function createMacro(name = "New macro") {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    name,
    shortcut: "",
    createdAt: now,
    updatedAt: now,
    repetitions: 1,
    actions: []
  };
}

export function validateImport(data) {
  const macros = Array.isArray(data) ? data : data?.macros;
  if (!Array.isArray(macros) || macros.length > 500) {
    throw new Error("The file must contain an array of up to 500 macros.");
  }
  const totalActions = macros.reduce((total, macro) => total + (Array.isArray(macro?.actions) ? macro.actions.length : 0), 0);
  if (totalActions > 10000) throw new Error("The file contains too many actions (maximum 10,000).");
  const supportedTypes = new Set([
    "click", "clickCoordinates", "doubleClick", "rightClick", "setValue", "setChecked", "selectOption",
    "pressKey", "submit", "scroll", "wait", "waitFor", "navigate"
  ]);
  return macros.map((macro) => {
    if (!macro || typeof macro.name !== "string" || !Array.isArray(macro.actions) || macro.actions.length > 5000) {
      throw new Error("A macro has an invalid name or action list.");
    }
    const actions = macro.actions.map((action) => {
      if (!action || !supportedTypes.has(action.type)) throw new Error("The file contains an unsupported action.");
      const clean = {
        id: typeof action.id === "string" ? action.id : crypto.randomUUID(),
        type: action.type,
        label: typeof action.label === "string" ? action.label.slice(0, 200) : action.type,
        delayMs: boundedNumber(action.delayMs, 0, 60000, 250),
        onFail: action.onFail === "continue" ? "continue" : "stop"
      };
      if (action.target && typeof action.target === "object") {
        clean.target = {
          selectors: Array.isArray(action.target.selectors)
            ? action.target.selectors.filter((value) => typeof value === "string").map((value) => value.slice(0, 1000)).slice(0, 20)
            : [],
          descriptors: Array.isArray(action.target.descriptors)
            ? action.target.descriptors.filter((item) => item && typeof item === "object").slice(0, 20).map((item) => ({
                text: typeof item.text === "string" ? item.text.slice(0, 500) : "",
                tag: typeof item.tag === "string" ? item.tag.slice(0, 50) : "",
                role: typeof item.role === "string" ? item.role.slice(0, 50) : "",
                name: typeof item.name === "string" ? item.name.slice(0, 200) : ""
              }))
            : [],
          xpath: typeof action.target.xpath === "string" ? action.target.xpath.slice(0, 1000) : "",
          tag: typeof action.target.tag === "string" ? action.target.tag.slice(0, 50) : "",
          text: typeof action.target.text === "string" ? action.target.text.slice(0, 500) : "",
          role: typeof action.target.role === "string" ? action.target.role.slice(0, 50) : "",
          name: typeof action.target.name === "string" ? action.target.name.slice(0, 200) : ""
        };
      }
      for (const key of ["value", "url", "key"]) {
        if (typeof action[key] === "string") clean[key] = action[key].slice(0, 10000);
      }
      if ("checked" in action) clean.checked = Boolean(action.checked);
      if ("durationMs" in action) clean.durationMs = boundedNumber(action.durationMs, 0, 60000, 1000);
      if ("timeoutMs" in action) clean.timeoutMs = boundedNumber(action.timeoutMs, 500, 60000, 10000);
      if ("x" in action) clean.x = typeof action.x === "number" ? boundedNumber(action.x, 0, 100000, null) : null;
      if ("y" in action) clean.y = typeof action.y === "number" ? boundedNumber(action.y, 0, 100000, null) : null;
      return clean;
    });
    const id = typeof macro.id === "string" ? macro.id : crypto.randomUUID();
    return {
      id,
      name: macro.name.slice(0, 100),
      shortcut: typeof macro.shortcut === "string" ? macro.shortcut.slice(0, 40) : "",
      createdAt: typeof macro.createdAt === "string" ? macro.createdAt : new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      repetitions: boundedNumber(macro.repetitions, 1, 100, 1),
      actions
    };
  });
}

function boundedNumber(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}
