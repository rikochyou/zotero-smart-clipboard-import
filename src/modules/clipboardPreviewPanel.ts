import { DialogHelper } from "zotero-plugin-toolkit";
import type { ParsedCitation } from "./itemCreator";
import type {
  BatchImportState,
  BatchPhase,
  DialogMessageType,
  ParseRetryMethod,
  PreviewEntry,
  PreviewSortMode,
  PreviewStatusFilter,
  PreviewTableViewState,
} from "./clipboardTypes";
import {
  createEmptyParsedCitation,
  extractYear,
  formatQualityIssues,
  getBlockingIssueMessage,
  getConfidenceLabel,
  getParseRetryMethodOptions,
  getPreviewConfidence,
  hasQualityIssue,
  normalizePreviewQuality,
  parseAuthorList,
  serializeAuthors,
  validateParsedCitation,
} from "./clipboardPreviewUtils";
import { getString } from "../utils/locale";
import { isWindowAlive } from "../utils/window";

export const PREVIEW_SUMMARY_ID = "smartclipboardimport-preview";
const PREVIEW_DIALOG_PANEL_ID = "smartclipboardimport-preview-panel-table";
const PREVIEW_DIALOG_STATUS_ID = "smartclipboardimport-preview-panel-status";
const PREVIEW_DIALOG_PROGRESS_ID =
  "smartclipboardimport-preview-panel-progress";
const PREVIEW_DIALOG_CONFIRM_BUTTON_ID =
  "smartclipboardimport-preview-panel-confirm";
const PREVIEW_DIALOG_APPLY_BUTTON_ID =
  "smartclipboardimport-preview-panel-apply";

export interface ClipboardPreviewPanelCallbacks {
  mainConfirmButtonId: string;
  isBatchRunning(): boolean;
  savePersistentBatchState(state: BatchImportState): void;
  updateDialogStatus(
    dialog: DialogHelper,
    message: string,
    progress?: number,
    type?: DialogMessageType,
  ): void;
  confirmPreviewImport(dialog: DialogHelper): void | Promise<void>;
  retrySinglePreviewEntry(
    dialog: DialogHelper,
    state: BatchImportState,
    index: number,
    method: ParseRetryMethod,
  ): void | Promise<void>;
  reparseSelectedPreviewEntries(
    dialog: DialogHelper,
    state: BatchImportState,
    method: ParseRetryMethod,
  ): void | Promise<void>;
}

const previewTableViews = new WeakMap<DialogHelper, PreviewTableViewState>();
const previewDialogs = new WeakMap<DialogHelper, DialogHelper>();
const previewDialogOwners = new WeakMap<DialogHelper, DialogHelper>();
const previewDialogStates = new WeakMap<DialogHelper, BatchImportState>();
const previewPanelDismissed = new WeakMap<DialogHelper, boolean>();
const previewDialogsClosingInternally = new WeakSet<DialogHelper>();

function getPreviewSummaryPanel(dialog: DialogHelper): HTMLDivElement | null {
  return dialog.window?.document.getElementById(
    PREVIEW_SUMMARY_ID,
  ) as HTMLDivElement | null;
}

function getPreviewEditorPanel(dialog: DialogHelper): HTMLDivElement | null {
  const previewDialog = getActivePreviewDialog(dialog);
  return previewDialog?.window?.document.getElementById(
    PREVIEW_DIALOG_PANEL_ID,
  ) as HTMLDivElement | null;
}

function getMainButton(
  dialog: DialogHelper,
  id: string,
): HTMLButtonElement | null {
  return dialog.window?.document.getElementById(id) as HTMLButtonElement | null;
}

export function setPreviewPanelBusy(dialog: DialogHelper, busy: boolean): void {
  getPreviewPanelButton(
    dialog,
    PREVIEW_DIALOG_CONFIRM_BUTTON_ID,
  )?.toggleAttribute("disabled", busy);
  getPreviewPanelButton(
    dialog,
    PREVIEW_DIALOG_APPLY_BUTTON_ID,
  )?.toggleAttribute("disabled", busy);
}

export function clearPreviewPanel(
  dialog: DialogHelper,
  callbacks: ClipboardPreviewPanelCallbacks,
): void {
  closePreviewDialog(dialog, false);
  previewPanelDismissed.delete(dialog);
  const panel = getPreviewSummaryPanel(dialog);
  if (panel) {
    panel.textContent = "";
    panel.style.display = "none";
  }
  getMainButton(dialog, callbacks.mainConfirmButtonId)?.setAttribute(
    "disabled",
    "true",
  );
}

function getActivePreviewDialog(dialog: DialogHelper): DialogHelper | null {
  const previewDialog = previewDialogs.get(dialog);
  if (!previewDialog) {
    return null;
  }
  if (!previewDialog.window || isWindowAlive(previewDialog.window)) {
    return previewDialog;
  }
  previewDialogs.delete(dialog);
  return null;
}

function getPreviewPanelButton(
  dialog: DialogHelper,
  id: string,
): HTMLButtonElement | null {
  return getActivePreviewDialog(dialog)?.window?.document.getElementById(
    id,
  ) as HTMLButtonElement | null;
}

export function updatePreviewPanelStatus(
  dialog: DialogHelper,
  message: string,
  progress?: number,
  type: DialogMessageType = "info",
): void {
  const previewDialog = getActivePreviewDialog(dialog);
  const doc = previewDialog?.window?.document;
  if (!doc) {
    return;
  }

  const status = doc.getElementById(
    PREVIEW_DIALOG_STATUS_ID,
  ) as HTMLDivElement | null;
  if (status) {
    status.textContent = message;
    status.style.color =
      type === "success"
        ? "var(--accent-green, #168038)"
        : type === "fail"
          ? "var(--accent-red, #d70022)"
          : "";
  }

  const progressElement = doc.getElementById(
    PREVIEW_DIALOG_PROGRESS_ID,
  ) as HTMLProgressElement | null;
  if (progressElement && typeof progress === "number") {
    progressElement.style.display = "block";
    progressElement.value = Math.max(0, Math.min(100, progress));
  }
}

export function closePreviewDialog(
  dialog: DialogHelper,
  dismissed: boolean,
): void {
  const previewDialog = previewDialogs.get(dialog);
  if (dismissed) {
    previewPanelDismissed.set(dialog, true);
  }
  if (!previewDialog) {
    return;
  }
  previewDialogs.delete(dialog);
  previewDialogOwners.delete(previewDialog);
  previewDialogStates.delete(previewDialog);
  if (addon.data.previewDialog === previewDialog) {
    addon.data.previewDialog = undefined;
  }
  if (isWindowAlive(previewDialog.window)) {
    previewDialogsClosingInternally.add(previewDialog);
    previewDialog.window?.close();
  }
}

function openPreviewDialog(
  ownerDialog: DialogHelper,
  state: BatchImportState,
  focus: boolean,
  callbacks: ClipboardPreviewPanelCallbacks,
): DialogHelper | null {
  const existing = getActivePreviewDialog(ownerDialog);
  if (existing) {
    previewPanelDismissed.delete(ownerDialog);
    previewDialogStates.set(existing, state);
    if (focus) {
      existing.window?.focus();
    }
    return existing;
  }

  const previewDialog = new DialogHelper(1, 1);
  previewDialogs.set(ownerDialog, previewDialog);
  previewDialogOwners.set(previewDialog, ownerDialog);
  previewDialogStates.set(previewDialog, state);
  previewPanelDismissed.delete(ownerDialog);

  previewDialog
    .addCell(
      0,
      0,
      {
        tag: "div",
        namespace: "html",
        styles: {
          boxSizing: "border-box",
          display: "flex",
          flexDirection: "column",
          gap: "8px",
          width: "100%",
          height: "100%",
          padding: "10px 12px 0",
          fontSize: "13px",
          lineHeight: "1.5",
        },
        children: [
          {
            tag: "div",
            namespace: "html",
            children: [
              {
                tag: "div",
                namespace: "html",
                styles: {
                  fontSize: "16px",
                  fontWeight: "bold",
                  marginBottom: "4px",
                },
                properties: {
                  textContent: getString("import-dialog-preview-panel-title"),
                },
              },
              {
                tag: "div",
                namespace: "html",
                styles: {
                  opacity: "0.78",
                },
                properties: {
                  textContent: getString(
                    "import-dialog-preview-panel-description",
                  ),
                },
              },
            ],
          },
          {
            tag: "div",
            namespace: "html",
            styles: {
              flex: "0 0 auto",
            },
            children: [
              {
                tag: "div",
                namespace: "html",
                id: PREVIEW_DIALOG_STATUS_ID,
                styles: {
                  minHeight: "20px",
                  fontWeight: "600",
                  marginBottom: "4px",
                },
              },
              {
                tag: "progress",
                namespace: "html",
                id: PREVIEW_DIALOG_PROGRESS_ID,
                attributes: {
                  max: "100",
                  value: "0",
                },
                styles: {
                  width: "100%",
                  height: "12px",
                  display: "none",
                },
              },
            ],
          },
          {
            tag: "div",
            namespace: "html",
            id: PREVIEW_DIALOG_PANEL_ID,
            styles: {
              boxSizing: "border-box",
              display: "block",
              flex: "1 1 auto",
              minHeight: "420px",
              overflow: "auto",
              border: "1px solid var(--fill-quinary, #d7d7db)",
              borderRadius: "6px",
              backgroundColor: "var(--material-background, #fff)",
              padding: "8px",
            },
          },
        ],
      },
      true,
    )
    .addButton(
      getString("import-dialog-button-confirm-import"),
      PREVIEW_DIALOG_CONFIRM_BUTTON_ID,
      {
        noClose: true,
        callback: () => void callbacks.confirmPreviewImport(ownerDialog),
      },
    )
    .addButton(
      getString("import-dialog-preview-panel-apply"),
      PREVIEW_DIALOG_APPLY_BUTTON_ID,
      {
        noClose: true,
        callback: () => {
          readPreviewTable(ownerDialog, state);
          callbacks.savePersistentBatchState(state);
          renderPreviewTable(ownerDialog, state, callbacks);
          callbacks.updateDialogStatus(
            ownerDialog,
            getString("import-dialog-preview-panel-applied"),
            undefined,
            "success",
          );
        },
      },
    )
    .addButton(getString("import-dialog-button-close"), undefined);

  previewDialog.setDialogData({
    unloadCallback: () => {
      const owner = previewDialogOwners.get(previewDialog);
      const currentState = previewDialogStates.get(previewDialog);
      const isInternalClose =
        previewDialogsClosingInternally.has(previewDialog);
      previewDialogsClosingInternally.delete(previewDialog);
      if (owner && currentState && !isInternalClose) {
        readPreviewTable(owner, currentState);
        callbacks.savePersistentBatchState(currentState);
        previewPanelDismissed.set(owner, true);
        renderPreviewSummaryPanel(owner, currentState, callbacks);
        syncPreviewConfirmButtons(owner, currentState, callbacks);
      }
      if (owner && previewDialogs.get(owner) === previewDialog) {
        previewDialogs.delete(owner);
      }
      previewDialogOwners.delete(previewDialog);
      previewDialogStates.delete(previewDialog);
      if (addon.data.previewDialog === previewDialog) {
        addon.data.previewDialog = undefined;
      }
    },
    loadCallback: () => {
      renderPreviewTableInDialog(ownerDialog, previewDialog, state, callbacks);
      if (focus) {
        previewDialog.window?.focus();
      }
    },
  });

  addon.data.previewDialog = previewDialog;
  previewDialog.open(getString("import-dialog-preview-panel-title"), {
    width: 1280,
    height: 760,
    centerscreen: true,
    resizable: true,
    fitContent: false,
    noDialogMode: true,
  });

  return previewDialog;
}

export function renderPreviewTable(
  dialog: DialogHelper,
  state: BatchImportState,
  callbacks: ClipboardPreviewPanelCallbacks,
): void {
  normalizePreviewQuality(state);
  renderPreviewSummaryPanel(dialog, state, callbacks);
  syncPreviewConfirmButtons(dialog, state, callbacks);

  if (state.previews.length === 0) {
    return;
  }

  let previewDialog = getActivePreviewDialog(dialog);
  if (!previewDialog && !previewPanelDismissed.get(dialog)) {
    previewDialog = openPreviewDialog(dialog, state, false, callbacks);
  }
  if (previewDialog) {
    renderPreviewTableInDialog(dialog, previewDialog, state, callbacks);
  }
}

function renderPreviewSummaryPanel(
  dialog: DialogHelper,
  state: BatchImportState,
  callbacks: ClipboardPreviewPanelCallbacks,
): void {
  const panel = getPreviewSummaryPanel(dialog);
  const doc = dialog.window?.document;
  if (!panel || !doc) {
    return;
  }

  panel.textContent = "";
  panel.style.display = "block";

  const summary = doc.createElement("div");
  summary.textContent = getString("import-dialog-preview-main-summary", {
    args: {
      total: state.previews.length,
      ready: state.previews.filter((preview) => preview.status === "ready")
        .length,
      failed: state.previews.filter((preview) => preview.status === "failed")
        .length,
    },
  });
  summary.style.fontWeight = "600";
  panel.appendChild(summary);

  const actions = doc.createElement("div");
  actions.style.display = "flex";
  actions.style.flexWrap = "wrap";
  actions.style.gap = "8px";
  actions.style.alignItems = "center";
  actions.style.marginTop = "8px";

  const openButton = doc.createElement("button");
  openButton.type = "button";
  openButton.textContent = getString("import-dialog-preview-panel-open");
  openButton.addEventListener("click", () => {
    readPreviewTable(dialog, state);
    callbacks.savePersistentBatchState(state);
    const previewDialog = openPreviewDialog(dialog, state, true, callbacks);
    if (previewDialog) {
      renderPreviewTableInDialog(dialog, previewDialog, state, callbacks);
    }
  });
  actions.appendChild(openButton);

  const selected = state.previews.filter(
    (preview) =>
      preview.selected &&
      preview.status !== "imported" &&
      preview.status !== "skipped",
  ).length;
  const importable = state.previews.filter(
    (preview) => preview.selected && preview.status === "ready",
  ).length;
  const selectedText = doc.createElement("span");
  selectedText.textContent = getString(
    "import-dialog-preview-panel-selected-summary",
    {
      args: { selected, importable },
    },
  );
  selectedText.style.opacity = "0.78";
  selectedText.style.fontSize = "12px";
  actions.appendChild(selectedText);

  panel.appendChild(actions);
}

function renderPreviewTableInDialog(
  ownerDialog: DialogHelper,
  previewDialog: DialogHelper,
  state: BatchImportState,
  callbacks: ClipboardPreviewPanelCallbacks,
): void {
  const panel = getPreviewEditorPanel(ownerDialog);
  const doc = previewDialog.window?.document;
  if (!panel || !doc) {
    return;
  }

  panel.textContent = "";
  panel.style.display = "block";
  previewDialogStates.set(previewDialog, state);

  const summary = doc.createElement("div");
  summary.textContent = getString("import-dialog-preview-summary", {
    args: {
      total: state.previews.length,
      ready: state.previews.filter((preview) => preview.status === "ready")
        .length,
      failed: state.previews.filter((preview) => preview.status === "failed")
        .length,
    },
  });
  summary.style.marginBottom = "8px";
  summary.style.fontWeight = "600";
  panel.appendChild(summary);
  panel.appendChild(
    createPreviewBatchActions(doc, ownerDialog, state, callbacks),
  );
  panel.appendChild(
    createPreviewViewControls(doc, ownerDialog, state, callbacks),
  );

  const view = getPreviewTableView(ownerDialog);
  const visiblePreviews = getVisiblePreviewEntries(state, view);
  const visibleSummary = doc.createElement("div");
  visibleSummary.textContent = getString(
    "import-dialog-preview-visible-summary",
    {
      args: {
        visible: visiblePreviews.length,
        total: state.previews.length,
      },
    },
  );
  visibleSummary.style.marginBottom = "6px";
  visibleSummary.style.opacity = "0.75";
  visibleSummary.style.fontSize = "12px";
  panel.appendChild(visibleSummary);

  const table = doc.createElement("table");
  table.style.width = "100%";
  table.style.borderCollapse = "collapse";
  table.style.fontSize = "12px";
  table.dataset.role = "preview-table";
  table.appendChild(createPreviewHeaderRow(doc));

  for (const preview of visiblePreviews) {
    table.appendChild(
      createPreviewRow(
        doc,
        ownerDialog,
        state,
        preview,
        state.phase,
        callbacks,
      ),
    );
  }

  panel.appendChild(table);
  syncPreviewConfirmButtons(ownerDialog, state, callbacks);
}

function syncPreviewConfirmButtons(
  dialog: DialogHelper,
  state: BatchImportState,
  callbacks: ClipboardPreviewPanelCallbacks,
): void {
  const canConfirm =
    state.phase !== "completed" &&
    state.previews.some((preview) => preview.status === "ready");
  getMainButton(dialog, callbacks.mainConfirmButtonId)?.toggleAttribute(
    "disabled",
    !canConfirm,
  );
  getPreviewPanelButton(
    dialog,
    PREVIEW_DIALOG_CONFIRM_BUTTON_ID,
  )?.toggleAttribute("disabled", !canConfirm || callbacks.isBatchRunning());
}

function createPreviewBatchActions(
  doc: Document,
  dialog: DialogHelper,
  state: BatchImportState,
  callbacks: ClipboardPreviewPanelCallbacks,
): HTMLDivElement {
  const actions = doc.createElement("div");
  actions.style.display = "flex";
  actions.style.flexWrap = "wrap";
  actions.style.gap = "6px";
  actions.style.marginBottom = "8px";

  const addButton = (
    label: string,
    callback: () => void,
  ): HTMLButtonElement => {
    const button = doc.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.style.fontSize = "12px";
    button.style.padding = "2px 8px";
    button.addEventListener("click", () => {
      readPreviewTable(dialog, state);
      callback();
      callbacks.savePersistentBatchState(state);
      renderPreviewTable(dialog, state, callbacks);
      callbacks.updateDialogStatus(
        dialog,
        getString("import-dialog-preview-selection-updated", {
          args: {
            selected: state.previews.filter(
              (preview) =>
                preview.selected &&
                preview.status !== "imported" &&
                preview.status !== "skipped",
            ).length,
            importable: state.previews.filter(
              (preview) => preview.selected && preview.status === "ready",
            ).length,
          },
        }),
        undefined,
        "info",
      );
    });
    actions.appendChild(button);
    return button;
  };

  const selectablePreviews = state.previews.filter(isPreviewSelectable);
  const allSelectableSelected =
    selectablePreviews.length > 0 &&
    selectablePreviews.every((preview) => preview.selected);
  addButton(
    allSelectableSelected
      ? getString("import-dialog-preview-action-select-none")
      : getString("import-dialog-preview-action-select-all"),
    () => {
      const shouldSelect = !allSelectableSelected;
      for (const preview of state.previews) {
        if (isPreviewSelectable(preview)) {
          preview.selected = shouldSelect;
        }
      }
    },
  );
  addButton(getString("import-dialog-preview-action-select-high"), () => {
    for (const preview of state.previews) {
      preview.selected =
        isPreviewSelectable(preview) && preview.confidence === "high";
    }
  });
  addButton(getString("import-dialog-preview-action-select-doi"), () => {
    for (const preview of state.previews) {
      preview.selected =
        isPreviewSelectable(preview) && Boolean(preview.parsed?.doi?.trim());
    }
  });

  const reparseControls = doc.createElement("span");
  reparseControls.style.display = "inline-flex";
  reparseControls.style.alignItems = "center";
  reparseControls.style.gap = "6px";
  reparseControls.style.marginLeft = "8px";

  const reparseButton = doc.createElement("button");
  reparseButton.type = "button";
  reparseButton.textContent = callbacks.isBatchRunning()
    ? getString("import-dialog-preview-reparse-running")
    : getString("import-dialog-preview-action-reparse-selected");
  reparseButton.title = getString("import-dialog-preview-reparse-auto-help");
  reparseButton.style.fontSize = "12px";
  reparseButton.style.padding = "2px 8px";
  reparseButton.disabled = callbacks.isBatchRunning();
  reparseButton.addEventListener("click", () => {
    void callbacks.reparseSelectedPreviewEntries(dialog, state, "auto");
  });
  reparseControls.appendChild(reparseButton);
  actions.appendChild(reparseControls);

  return actions;
}

function isPreviewSelectable(preview: PreviewEntry): boolean {
  return preview.status !== "imported" && preview.status !== "skipped";
}

function createPreviewViewControls(
  doc: Document,
  dialog: DialogHelper,
  state: BatchImportState,
  callbacks: ClipboardPreviewPanelCallbacks,
): HTMLDivElement {
  const view = getPreviewTableView(dialog);
  const controls = doc.createElement("div");
  controls.style.display = "flex";
  controls.style.flexWrap = "wrap";
  controls.style.alignItems = "center";
  controls.style.gap = "8px";
  controls.style.marginBottom = "8px";
  controls.style.padding = "6px 0";
  controls.style.border = "none";
  controls.style.borderRadius = "0";
  controls.style.backgroundColor = "transparent";

  const search = doc.createElement("input");
  search.type = "search";
  search.value = view.search;
  search.placeholder = getString("import-dialog-preview-search-placeholder");
  search.style.width = "220px";
  search.style.boxSizing = "border-box";
  search.addEventListener("input", () => {
    readPreviewTable(dialog, state);
    const current = getPreviewTableView(dialog);
    current.search = search.value.trim();
    previewTableViews.set(dialog, current);
    renderPreviewTable(dialog, state, callbacks);
  });
  controls.appendChild(search);

  controls.appendChild(
    createLabelledSelect(
      doc,
      getString("import-dialog-preview-filter-label"),
      view.statusFilter,
      [
        ["all", getString("import-dialog-preview-filter-all")],
        ["ready", getString("import-dialog-preview-status-ready")],
        ["failed", getString("import-dialog-preview-status-failed")],
        ["imported", getString("import-dialog-preview-status-imported")],
        ["skipped", getString("import-dialog-preview-status-skipped")],
      ] as Array<[PreviewStatusFilter, string]>,
      (value) => {
        readPreviewTable(dialog, state);
        const current = getPreviewTableView(dialog);
        current.statusFilter = value;
        previewTableViews.set(dialog, current);
        renderPreviewTable(dialog, state, callbacks);
      },
    ),
  );

  controls.appendChild(
    createLabelledSelect(
      doc,
      getString("import-dialog-preview-sort-label"),
      view.sort,
      [
        ["index", getString("import-dialog-preview-sort-original")],
        ["year-desc", getString("import-dialog-preview-sort-year-desc")],
        ["year-asc", getString("import-dialog-preview-sort-year-asc")],
        ["title-asc", getString("import-dialog-preview-sort-title-asc")],
      ] as Array<[PreviewSortMode, string]>,
      (value) => {
        readPreviewTable(dialog, state);
        const current = getPreviewTableView(dialog);
        current.sort = value;
        previewTableViews.set(dialog, current);
        renderPreviewTable(dialog, state, callbacks);
      },
    ),
  );

  const hideFailedLabel = doc.createElement("label");
  hideFailedLabel.style.display = "inline-flex";
  hideFailedLabel.style.alignItems = "center";
  hideFailedLabel.style.gap = "4px";
  const hideFailed = doc.createElement("input");
  hideFailed.type = "checkbox";
  hideFailed.checked = view.hideFailed;
  hideFailed.addEventListener("change", () => {
    readPreviewTable(dialog, state);
    const current = getPreviewTableView(dialog);
    current.hideFailed = hideFailed.checked;
    previewTableViews.set(dialog, current);
    renderPreviewTable(dialog, state, callbacks);
  });
  hideFailedLabel.appendChild(hideFailed);
  hideFailedLabel.appendChild(
    doc.createTextNode(getString("import-dialog-preview-hide-failed")),
  );
  controls.appendChild(hideFailedLabel);

  const reset = doc.createElement("button");
  reset.type = "button";
  reset.textContent = getString("import-dialog-preview-reset-view");
  reset.style.fontSize = "12px";
  reset.style.padding = "2px 8px";
  reset.addEventListener("click", () => {
    readPreviewTable(dialog, state);
    previewTableViews.set(dialog, getDefaultPreviewTableView());
    renderPreviewTable(dialog, state, callbacks);
  });
  controls.appendChild(reset);

  return controls;
}

function createLabelledSelect<T extends string>(
  doc: Document,
  labelText: string,
  value: T,
  options: Array<[T, string]>,
  onChange: (value: T) => void,
): HTMLLabelElement {
  const label = doc.createElement("label");
  label.style.display = "inline-flex";
  label.style.alignItems = "center";
  label.style.gap = "4px";
  label.appendChild(doc.createTextNode(labelText));

  const select = doc.createElement("select");
  select.value = value;
  select.style.fontSize = "12px";
  for (const [optionValue, optionLabel] of options) {
    const option = doc.createElement("option");
    option.value = optionValue;
    option.textContent = optionLabel;
    select.appendChild(option);
  }
  select.addEventListener("change", () => onChange(select.value as T));
  label.appendChild(select);
  return label;
}

function getDefaultPreviewTableView(): PreviewTableViewState {
  return {
    hideFailed: false,
    statusFilter: "all",
    search: "",
    sort: "index",
  };
}

function getPreviewTableView(dialog: DialogHelper): PreviewTableViewState {
  return previewTableViews.get(dialog) || getDefaultPreviewTableView();
}

function getVisiblePreviewEntries(
  state: BatchImportState,
  view: PreviewTableViewState,
): PreviewEntry[] {
  const query = view.search.trim().toLowerCase();
  const filtered = state.previews.filter((preview) => {
    if (!preview) {
      return false;
    }
    if (view.hideFailed && preview.status === "failed") {
      return false;
    }
    if (view.statusFilter !== "all" && preview.status !== view.statusFilter) {
      return false;
    }
    if (!query) {
      return true;
    }
    const searchable = [
      preview.parsed?.title,
      serializeAuthors(preview.parsed),
      preview.parsed?.publicationTitle,
      preview.parsed?.doi,
      preview.entry,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return searchable.includes(query);
  });

  return filtered.sort((a, b) => comparePreviewEntries(a, b, view.sort));
}

function comparePreviewEntries(
  a: PreviewEntry,
  b: PreviewEntry,
  sort: PreviewSortMode,
): number {
  if (sort === "title-asc") {
    return String(a.parsed?.title || "").localeCompare(
      String(b.parsed?.title || ""),
    );
  }
  if (sort === "year-asc" || sort === "year-desc") {
    const yearA = extractYear(a.parsed?.date || "") ?? 0;
    const yearB = extractYear(b.parsed?.date || "") ?? 0;
    const diff = yearA - yearB;
    return sort === "year-asc" ? diff : -diff;
  }
  return a.index - b.index;
}

function createPreviewHeaderRow(doc: Document): HTMLTableRowElement {
  const row = doc.createElement("tr");
  for (const label of [
    getString("import-dialog-preview-col-import"),
    "#",
    getString("import-dialog-preview-col-status"),
    getString("import-dialog-preview-col-title"),
    getString("import-dialog-preview-col-authors"),
    getString("import-dialog-preview-col-year"),
    getString("import-dialog-preview-col-publication"),
    getString("import-dialog-preview-col-pages"),
    "DOI",
    getString("import-dialog-preview-col-type"),
    getString("import-dialog-preview-col-note"),
    getString("import-dialog-preview-col-repair"),
  ]) {
    const th = doc.createElement("th");
    th.textContent = label;
    th.style.textAlign = "left";
    th.style.padding = "4px";
    th.style.borderBottom = "1px solid var(--fill-quinary, #d7d7db)";
    row.appendChild(th);
  }
  return row;
}

function createPreviewRow(
  doc: Document,
  dialog: DialogHelper,
  state: BatchImportState,
  preview: PreviewEntry,
  phase: BatchPhase,
  callbacks: ClipboardPreviewPanelCallbacks,
): HTMLTableRowElement {
  const row = doc.createElement("tr");
  row.dataset.previewIndex = String(preview.index);
  row.style.backgroundColor =
    preview.status === "failed"
      ? "rgba(215, 0, 34, 0.06)"
      : preview.confidence === "low"
        ? "rgba(255, 170, 0, 0.08)"
        : "";

  const checkbox = doc.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = preview.selected;
  checkbox.dataset.field = "selected";
  checkbox.disabled =
    phase === "completed" ||
    preview.status === "imported" ||
    preview.status === "skipped";
  appendCell(doc, row, checkbox);

  appendTextCell(doc, row, String(preview.index));
  appendTextCell(
    doc,
    row,
    `${getPreviewStatusLabel(preview)} / ${getConfidenceLabel(preview.confidence)} / ${preview.source}`,
  );
  appendInputCell(doc, row, "title", preview.parsed?.title || "");
  appendInputCell(doc, row, "authors", serializeAuthors(preview.parsed));
  appendInputCell(doc, row, "date", preview.parsed?.date || "", "78px");
  appendInputCell(
    doc,
    row,
    "publicationTitle",
    preview.parsed?.publicationTitle || "",
  );
  appendInputCell(doc, row, "pages", preview.parsed?.pages || "", "100px");
  appendInputCell(doc, row, "doi", preview.parsed?.doi || "");
  appendInputCell(
    doc,
    row,
    "itemType",
    preview.parsed?.itemType || "journalArticle",
    "120px",
  );
  appendTextCell(
    doc,
    row,
    formatQualityIssues(preview.issues || []) ||
      preview.error ||
      getString("import-dialog-preview-ok"),
  );
  appendCell(
    doc,
    row,
    createRepairControls(doc, dialog, state, preview, phase, callbacks),
  );

  return row;
}

function createRepairControls(
  doc: Document,
  dialog: DialogHelper,
  state: BatchImportState,
  preview: PreviewEntry,
  phase: BatchPhase,
  callbacks: ClipboardPreviewPanelCallbacks,
): HTMLDivElement {
  const wrapper = doc.createElement("div");
  wrapper.style.display = "flex";
  wrapper.style.flexDirection = "column";
  wrapper.style.gap = "4px";
  wrapper.style.minWidth = "230px";

  if (
    phase === "completed" ||
    preview.status === "imported" ||
    preview.status === "skipped"
  ) {
    wrapper.textContent = "—";
    return wrapper;
  }

  const textarea = doc.createElement("textarea");
  textarea.value = preview.entry;
  textarea.dataset.field = "entry";
  textarea.rows = preview.status === "failed" ? 3 : 2;
  textarea.title = getString("import-dialog-repair-entry-title");
  textarea.style.width = "230px";
  textarea.style.boxSizing = "border-box";
  textarea.style.fontSize = "12px";
  textarea.style.lineHeight = "1.35";
  textarea.style.resize = "vertical";
  wrapper.appendChild(textarea);

  const controls = doc.createElement("div");
  controls.style.display = "flex";
  controls.style.gap = "4px";
  controls.style.alignItems = "center";

  const select = doc.createElement("select");
  select.dataset.field = "retryMethod";
  select.style.fontSize = "12px";
  select.disabled = callbacks.isBatchRunning();
  for (const [value, label] of getParseRetryMethodOptions()) {
    const option = doc.createElement("option");
    option.value = value;
    option.textContent = label;
    select.appendChild(option);
  }
  controls.appendChild(select);

  const button = doc.createElement("button");
  button.type = "button";
  button.textContent = callbacks.isBatchRunning()
    ? getString("import-dialog-preview-reparse-running")
    : getString("import-dialog-repair-button");
  button.style.fontSize = "12px";
  button.style.padding = "2px 6px";
  button.disabled = callbacks.isBatchRunning();
  button.addEventListener("click", () => {
    const method = (select.value || "auto") as ParseRetryMethod;
    void callbacks.retrySinglePreviewEntry(
      dialog,
      state,
      preview.index,
      method,
    );
  });
  controls.appendChild(button);
  wrapper.appendChild(controls);

  return wrapper;
}

function appendCell(
  doc: Document,
  row: HTMLTableRowElement,
  child: Node,
): void {
  const td = doc.createElement("td");
  td.style.padding = "3px 4px";
  td.style.borderBottom = "1px solid var(--fill-quinary, #eee)";
  td.appendChild(child);
  row.appendChild(td);
}

function appendTextCell(
  doc: Document,
  row: HTMLTableRowElement,
  text: string,
): void {
  const span = doc.createElement("span");
  span.textContent = text;
  appendCell(doc, row, span);
}

function appendInputCell(
  doc: Document,
  row: HTMLTableRowElement,
  field: string,
  value: string,
  width = "160px",
): void {
  const input = doc.createElement("input");
  input.type = "text";
  input.value = value;
  input.dataset.field = field;
  input.style.width = width;
  input.style.boxSizing = "border-box";
  input.style.fontSize = "12px";
  appendCell(doc, row, input);
}

function getPreviewStatusLabel(preview: PreviewEntry): string {
  switch (preview.status) {
    case "ready":
      return getString("import-dialog-preview-status-ready");
    case "imported":
      return getString("import-dialog-preview-status-imported");
    case "skipped":
      return getString("import-dialog-preview-status-skipped");
    default:
      return getString("import-dialog-preview-status-failed");
  }
}

export function readPreviewTable(
  dialog: DialogHelper,
  state: BatchImportState,
): void {
  const panel = getPreviewEditorPanel(dialog);
  if (!panel) {
    return;
  }

  const rows = Array.from(
    panel.querySelectorAll("tr[data-preview-index]"),
  ) as HTMLTableRowElement[];
  for (const row of rows) {
    const index = Number(row.dataset.previewIndex || "0");
    const preview = state.previews[index - 1];
    if (!preview) {
      continue;
    }

    const getField = (field: string) =>
      (
        row.querySelector<HTMLInputElement>(`input[data-field="${field}"]`)
          ?.value || ""
      ).trim();
    const getTextField = (field: string) =>
      (
        row.querySelector<HTMLTextAreaElement>(
          `textarea[data-field="${field}"]`,
        )?.value || ""
      ).trim();
    const selected = Boolean(
      row.querySelector<HTMLInputElement>('input[data-field="selected"]')
        ?.checked,
    );
    const parsed: ParsedCitation = {
      ...(preview.parsed || createEmptyParsedCitation()),
      itemType: getField("itemType") || "journalArticle",
      title: getField("title"),
      authors: parseAuthorList(getField("authors")),
      date: getField("date"),
      publicationTitle: getField("publicationTitle"),
      pages: getField("pages"),
      doi: getField("doi"),
    };
    const updatedEntry = getTextField("entry");
    if (updatedEntry) {
      preview.entry = updatedEntry;
    }
    const issues = validateParsedCitation(parsed);
    const hasBlockingIssue = hasQualityIssue(issues, "error");
    preview.parsed = parsed;
    preview.selected = selected;
    preview.issues = issues;
    preview.warnings = issues.map((issue) => issue.message);
    preview.confidence = getPreviewConfidence(parsed, preview.source, issues);
    if (selected && !hasBlockingIssue) {
      preview.status = preview.status === "imported" ? "imported" : "ready";
      preview.error = undefined;
    } else if (preview.status !== "imported") {
      preview.status = hasBlockingIssue ? "failed" : "ready";
      preview.error = hasBlockingIssue
        ? getBlockingIssueMessage(issues)
        : undefined;
    }
  }
}
