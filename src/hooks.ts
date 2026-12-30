import { getString, initLocale } from "./utils/locale";
import { registerPrefsScripts } from "./modules/preferenceScript";
import { createZToolkit } from "./utils/ztoolkit";
import {
  getImportTaskStatusSummary,
  importFromClipboard,
  openClipboardTaskCenter,
} from "./modules/clipboardImporter";
import { openSemanticScholarAuthorDialog } from "./modules/semanticScholarImporter";
import { config } from "../package.json";

const PREF_PANE_ID = `${config.addonRef}-preferences`;
const TOOLBAR_BUTTON_ID = "zotero-tb-smart-import-open";
const TOOLBAR_MENU_ID = "zotero-tb-smart-import-menu";
const TOOLBAR_MENU_IMPORT_ID = "zotero-tb-smart-import-menu-import";
const TOOLBAR_MENU_AUTHOR_ID = "zotero-tb-smart-import-menu-author";
const TOOLBAR_MENU_TASK_CENTER_ID = "zotero-tb-smart-import-menu-task-center";
const TOOLBAR_MENU_SETTINGS_ID = "zotero-tb-smart-import-menu-settings";
const ADD_BY_IDENTIFIER_BUTTON_IDS = [
  "zotero-tb-add-by-identifier",
  "zotero-tb-add-by-identifier-button",
  "zotero-tb-add-by-identifier-menu",
  "zotero-tb-addByIdentifier",
  "zotero-tb-addByIdentifier-button",
  "zotero-tb-addByIdentifier-menu",
  "zotero-tb-add-identifier",
  "zotero-tb-add-identifier-button",
  "zotero-tb-identifier",
  "zotero-tb-identifier-button",
  "zotero-tb-lookup",
  "zotero-tb-lookup-button",
  "zotero-tb-lookupIdentifier",
  "zotero-tb-lookupIdentifier-button",
];
const FALLBACK_BEFORE_BUTTON_IDS = [
  "zotero-tb-add-note",
  "zotero-tb-note-add",
  "zotero-tb-sync",
  "zotero-tb-search",
];
let registeredPrefPaneID = PREF_PANE_ID;
const toolbarStatusIntervals = new WeakMap<Window, number>();

async function onStartup() {
  await Promise.all([
    Zotero.initializationPromise,
    Zotero.unlockPromise,
    Zotero.uiReadyPromise,
  ]);

  initLocale();

  await registerPrefs();

  registerNotifier();

  await Promise.all(
    Zotero.getMainWindows().map((win) => onMainWindowLoad(win)),
  );

  addon.data.initialized = true;
}

async function onMainWindowLoad(win: _ZoteroTypes.MainWindow): Promise<void> {
  addon.data.ztoolkit = createZToolkit();

  win.MozXULElement.insertFTLIfNeeded(
    `${addon.data.config.addonRef}-mainWindow.ftl`,
  );

  registerKeyboardShortcut();
  registerRightClickMenuItem();
  registerToolsMenuItems();
  registerToolbarButton(win);
}

async function onMainWindowUnload(win: Window): Promise<void> {
  const interval = toolbarStatusIntervals.get(win);
  if (interval) {
    win.clearInterval(interval);
    toolbarStatusIntervals.delete(win);
  }
  ztoolkit.unregisterAll();
  addon.data.previewDialog?.window?.close();
  addon.data.dialog?.window?.close();
}

function onShutdown(): void {
  ztoolkit.unregisterAll();
  addon.data.previewDialog?.window?.close();
  addon.data.dialog?.window?.close();
  addon.data.alive = false;
  // @ts-expect-error - Plugin instance is not typed
  delete Zotero[addon.data.config.addonInstance];
}

async function registerPrefs() {
  try {
    registeredPrefPaneID = await Zotero.PreferencePanes.register({
      id: PREF_PANE_ID,
      pluginID: addon.data.config.addonID,
      src: "content/preferences.xhtml",
      label: getString("prefs-title"),
      image: "content/icons/favicon.png",
    });
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
  }
}

function openPreferencePane() {
  try {
    Zotero.PreferencePanes._refreshPreferences();
    const win = Zotero.Utilities.Internal.openPreferences(registeredPrefPaneID);
    if (!win) {
      throw new Error(
        `Failed to open preference pane: ${registeredPrefPaneID}`,
      );
    }
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
    new ztoolkit.ProgressWindow(addon.data.config.addonName, {
      closeOnClick: true,
      closeTime: 5000,
    })
      .createLine({
        text: getString("prefs-open-error"),
        type: "fail",
        progress: 100,
      })
      .show();
  }
}

function registerNotifier() {
  const callback = {
    notify: async (
      event: string,
      type: string,
      ids: number[] | string[],
      extraData: { [key: string]: any },
    ) => {
      if (!addon?.data.alive) {
        Zotero.Notifier.unregisterObserver(notifierID);
        return;
      }
      addon.hooks.onNotify(event, type, ids, extraData);
    },
  };

  const notifierID = Zotero.Notifier.registerObserver(callback, [
    "tab",
    "item",
    "file",
  ]);

  Zotero.Plugins.addObserver({
    shutdown: ({ id }) => {
      if (id === addon.data.config.addonID)
        Zotero.Notifier.unregisterObserver(notifierID);
    },
  });
}

function registerKeyboardShortcut() {
  ztoolkit.Keyboard.register((ev, keyOptions) => {
    if (ev.ctrlKey && ev.altKey && ev.key === "v") {
      addon.hooks.onShortcuts("import");
    }
  });
}

function registerRightClickMenuItem() {
  ztoolkit.Menu.register("item", {
    tag: "menuitem",
    id: "zotero-itemmenu-smart-import",
    label: getString("menuitem-label"),
    commandListener: () => addon.hooks.onShortcuts("import"),
  });
}

function registerToolsMenuItems() {
  ztoolkit.Menu.register("menuTools", {
    tag: "menuitem",
    id: "zotero-toolsmenu-smart-import-open",
    label: getString("menuitem-import-dialog-label"),
    commandListener: () => addon.hooks.onShortcuts("import"),
  });

  ztoolkit.Menu.register("menuTools", {
    tag: "menuitem",
    id: "zotero-toolsmenu-smart-import-semantic-scholar-author",
    label: getString("menuitem-semantic-scholar-author-label"),
    commandListener: () => addon.hooks.onShortcuts("semanticScholarAuthor"),
  });

  ztoolkit.Menu.register("menuTools", {
    tag: "menuitem",
    id: "zotero-toolsmenu-smart-import-task-center",
    label: getString("menuitem-task-center-label"),
    commandListener: () => addon.hooks.onShortcuts("taskCenter"),
  });

  ztoolkit.Menu.register("menuTools", {
    tag: "menuitem",
    id: "zotero-toolsmenu-smart-import-settings",
    label: getString("menuitem-settings-label"),
    commandListener: () => openPreferencePane(),
  });
}

function registerToolbarButton(win: _ZoteroTypes.MainWindow) {
  const doc = win.document;
  const toolbar = doc.querySelector("#zotero-items-toolbar");
  if (!toolbar) {
    return;
  }

  doc.getElementById(TOOLBAR_BUTTON_ID)?.remove();
  const button = ztoolkit.UI.appendElement(
    {
      tag: "toolbarbutton",
      id: TOOLBAR_BUTTON_ID,
      attributes: {},
    },
    toolbar,
  ) as Element;

  configureToolbarButton(button);
  placeToolbarButton(doc, toolbar, button);
  installToolbarStatusStyles(doc);
  refreshToolbarTaskStatus(button);
  if (!toolbarStatusIntervals.has(win)) {
    const interval = win.setInterval(() => {
      const currentButton = doc.getElementById(TOOLBAR_BUTTON_ID);
      if (currentButton) {
        refreshToolbarTaskStatus(currentButton);
      }
    }, 1500);
    toolbarStatusIntervals.set(win, interval);
  }
}

function configureToolbarButton(button: Element) {
  button.removeAttribute("label");
  button.setAttribute("type", "menu");
  button.setAttribute("tooltiptext", getString("toolbarbutton-tooltip"));
  button.setAttribute("aria-label", getString("toolbarbutton-label"));
  button.setAttribute(
    "image",
    `chrome://${addon.data.config.addonRef}/content/icons/favicon@0.5x.png`,
  );
  button.setAttribute(
    "class",
    [
      "zotero-tb-button",
      "toolbarbutton-1",
      "smartclipboardimport-toolbar-button",
    ].join(" "),
  );
  ensureToolbarMenu(button);
  attachToolbarMenuFallback(button);
}

function ensureToolbarMenu(button: Element) {
  const doc = button.ownerDocument;
  if (!doc) {
    return;
  }
  button.querySelector(`#${TOOLBAR_MENU_ID}`)?.remove();

  const popup = createXULElement(doc, "menupopup");
  popup.setAttribute("id", TOOLBAR_MENU_ID);
  popup.appendChild(
    createToolbarMenuItem(
      doc,
      TOOLBAR_MENU_IMPORT_ID,
      getString("menuitem-import-dialog-label"),
      () => addon.hooks.onShortcuts("import"),
    ),
  );
  popup.appendChild(
    createToolbarMenuItem(
      doc,
      TOOLBAR_MENU_AUTHOR_ID,
      getString("menuitem-semantic-scholar-author-label"),
      () => addon.hooks.onShortcuts("semanticScholarAuthor"),
    ),
  );
  popup.appendChild(
    createToolbarMenuItem(
      doc,
      TOOLBAR_MENU_TASK_CENTER_ID,
      getString("menuitem-task-center-label"),
      () => addon.hooks.onShortcuts("taskCenter"),
    ),
  );
  popup.appendChild(
    createToolbarMenuItem(
      doc,
      TOOLBAR_MENU_SETTINGS_ID,
      getString("menuitem-settings-label"),
      () => openPreferencePane(),
    ),
  );
  button.appendChild(popup);
}

function attachToolbarMenuFallback(button: Element) {
  button.addEventListener("click", (event: Event) => {
    const target = event.target as Element | null;
    if (target?.closest?.("menupopup, menuitem")) {
      return;
    }
    const popup = button.querySelector(`#${TOOLBAR_MENU_ID}`) as any;
    if (popup?.openPopup) {
      event.preventDefault();
      event.stopPropagation();
      popup.openPopup(button, "after_start", 0, 0, false, false);
    }
  });
}

function createToolbarMenuItem(
  doc: Document,
  id: string,
  label: string,
  command: () => void,
): Element {
  const item = createXULElement(doc, "menuitem");
  item.setAttribute("id", id);
  item.setAttribute("label", label);
  item.addEventListener("command", command);
  return item;
}

function createXULElement(doc: Document, tagName: string): Element {
  return typeof doc.createXULElement === "function"
    ? doc.createXULElement(tagName)
    : doc.createElementNS(
        "http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul",
        tagName,
      );
}

function installToolbarStatusStyles(doc: Document) {
  if (doc.getElementById("smartclipboardimport-toolbar-status-style")) {
    return;
  }
  const style = doc.createElement("style");
  style.id = "smartclipboardimport-toolbar-status-style";
  style.textContent = `
    #${TOOLBAR_BUTTON_ID} {
      position: relative;
      transition: box-shadow 120ms ease, outline-color 120ms ease;
    }
    #${TOOLBAR_BUTTON_ID}[data-smart-import-status="running"] {
      box-shadow: inset 0 -3px #f6a400;
    }
    #${TOOLBAR_BUTTON_ID}[data-smart-import-status="preview"] {
      box-shadow: inset 0 -3px #2f7de1;
    }
    #${TOOLBAR_BUTTON_ID}[data-smart-import-status="failed"] {
      box-shadow: inset 0 -3px #d70022;
    }
    #${TOOLBAR_BUTTON_ID}[data-smart-import-status="completed"] {
      box-shadow: inset 0 -3px #168038;
    }
    #${TOOLBAR_BUTTON_ID}[data-smart-import-status="running"]::after,
    #${TOOLBAR_BUTTON_ID}[data-smart-import-status="preview"]::after,
    #${TOOLBAR_BUTTON_ID}[data-smart-import-status="failed"]::after,
    #${TOOLBAR_BUTTON_ID}[data-smart-import-status="completed"]::after {
      content: "";
      position: absolute;
      top: 3px;
      right: 3px;
      width: 7px;
      height: 7px;
      border-radius: 999px;
      border: 1px solid var(--material-background, #fff);
      background: #f6a400;
    }
    #${TOOLBAR_BUTTON_ID}[data-smart-import-status="preview"]::after {
      background: #2f7de1;
    }
    #${TOOLBAR_BUTTON_ID}[data-smart-import-status="failed"]::after {
      background: #d70022;
    }
    #${TOOLBAR_BUTTON_ID}[data-smart-import-status="completed"]::after {
      background: #168038;
    }
  `;
  (doc.documentElement || doc).appendChild(style);
}

function refreshToolbarTaskStatus(button: Element) {
  const summary = getImportTaskStatusSummary();
  button.setAttribute("tooltiptext", summary.tooltip);
  button.setAttribute("data-smart-import-status", summary.status);
  button.setAttribute("data-smart-import-progress", String(summary.progress));

  const element = button as HTMLElement;
  if (summary.status === "idle") {
    element.style.removeProperty("outline");
    element.style.removeProperty("background-image");
    return;
  }

  const color =
    summary.status === "failed"
      ? "rgba(215, 0, 34, 0.18)"
      : summary.status === "completed"
        ? "rgba(22, 128, 56, 0.18)"
        : summary.status === "preview"
          ? "rgba(47, 125, 225, 0.16)"
          : "rgba(246, 164, 0, 0.18)";
  element.style.backgroundImage = `linear-gradient(to right, ${color} ${summary.progress}%, transparent ${summary.progress}%)`;
}

function placeToolbarButton(doc: Document, toolbar: Element, button: Element) {
  const addByIdentifierButton = findToolbarButton(
    doc,
    toolbar,
    ADD_BY_IDENTIFIER_BUTTON_IDS,
  );

  if (addByIdentifierButton) {
    insertButtonAfter(addByIdentifierButton, button);
    return;
  }

  const fallbackBeforeButton = findToolbarButton(
    doc,
    toolbar,
    FALLBACK_BEFORE_BUTTON_IDS,
  );
  if (
    fallbackBeforeButton &&
    fallbackBeforeButton !== button &&
    fallbackBeforeButton.parentElement
  ) {
    fallbackBeforeButton.parentElement.insertBefore(
      button,
      fallbackBeforeButton,
    );
    return;
  }

  if (button.parentElement !== toolbar) {
    toolbar.appendChild(button);
  }
}

function insertButtonAfter(target: Element, button: Element) {
  const placementTarget =
    (target.closest?.(
      "toolbarbutton, button, [role='button']",
    ) as Element | null) || target;
  const parent = placementTarget.parentElement;
  if (!parent) {
    return;
  }
  if (
    button.parentElement === parent &&
    button.previousElementSibling === placementTarget
  ) {
    return;
  }
  parent.insertBefore(button, placementTarget.nextSibling);
}

function findToolbarButton(
  doc: Document,
  toolbar: Element,
  ids: string[],
): Element | null {
  for (const id of ids) {
    const button = doc.getElementById(id);
    if (button && toolbar.contains(button)) {
      return button;
    }
  }
  return findToolbarButtonByHeuristic(toolbar);
}

function findToolbarButtonByHeuristic(toolbar: Element): Element | null {
  const candidates = Array.from(
    toolbar.querySelectorAll(
      [
        "toolbarbutton",
        "button",
        "[role='button']",
        "[id]",
        "[tooltiptext]",
        "[aria-label]",
      ].join(","),
    ),
  ) as Element[];
  return (
    candidates.find((candidate) => {
      if (candidate.id === TOOLBAR_BUTTON_ID) {
        return false;
      }
      const haystack = [
        candidate.id,
        candidate.getAttribute("label"),
        candidate.getAttribute("tooltiptext"),
        candidate.getAttribute("aria-label"),
        candidate.getAttribute("command"),
        candidate.getAttribute("data-l10n-id"),
        candidate.getAttribute("class"),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return /identifier|lookup|magic|isbn|doi|pmid|arxiv|标识|識別|识别码|識別碼|魔法棒/.test(
        haystack,
      );
    }) || null
  );
}

async function onNotify(
  event: string,
  type: string,
  ids: Array<string | number>,
  extraData: { [key: string]: any },
) {
  // No-op for now; hook kept for future use
}

async function onPrefsEvent(type: string, data: { [key: string]: any }) {
  switch (type) {
    case "load":
      registerPrefsScripts(data.window);
      break;
    default:
      return;
  }
}

function onShortcuts(type: string) {
  switch (type) {
    case "import":
      importFromClipboard();
      break;
    case "settings":
      openPreferencePane();
      break;
    case "semanticScholarAuthor":
      openSemanticScholarAuthorDialog();
      break;
    case "taskCenter":
      openClipboardTaskCenter();
      break;
    default:
      break;
  }
}

export default {
  onStartup,
  onShutdown,
  onMainWindowLoad,
  onMainWindowUnload,
  onNotify,
  onPrefsEvent,
  onShortcuts,
};
