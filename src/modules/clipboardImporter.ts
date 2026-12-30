import { DialogHelper, LargePrefHelper } from "zotero-plugin-toolkit";
import { detectType, extractDOI } from "./contentDetector";
import { ImportProgressHandler, parseCitation } from "./llmClient";
import {
  createItemFromParsedData,
  ParsedCitation,
  parseBibTeXEntry,
} from "./itemCreator";
import { resolveMetadataFromText } from "./metadataResolver";
import { createCompatibleAbortController, isAbortError } from "../utils/abort";
import { getString } from "../utils/locale";
import { isWindowAlive } from "../utils/window";
import { config } from "../../package.json";
import type {
  BatchImportState,
  BatchPhase,
  DialogMessageType,
  ImportTaskStatusSummary,
  ParseRetryMethod,
  PreviewEntry,
  ReportCopySection,
  ReportExportFormat,
  TaskHistoryEntry,
  TaskLogEntry,
  TaskLogLevel,
  TaskReport,
  TaskReportItem,
} from "./clipboardTypes";
import {
  createEmptyParsedCitation,
  formatQualityIssues,
  getBlockingIssueMessage,
  getConfidenceLabel,
  getPreviewConfidence,
  getRepairMethodLabel,
  hasQualityIssue,
  serializeAuthors,
  validateParsedCitation,
} from "./clipboardPreviewUtils";
import {
  clearPreviewPanel as clearPreviewPanelUI,
  closePreviewDialog,
  PREVIEW_SUMMARY_ID,
  readPreviewTable as readPreviewTableUI,
  renderPreviewTable as renderPreviewTableUI,
  setPreviewPanelBusy,
  updatePreviewPanelStatus,
  type ClipboardPreviewPanelCallbacks,
} from "./clipboardPreviewPanel";

export type { ImportTaskStatusSummary } from "./clipboardTypes";

const TEXTAREA_ID = "smartclipboardimport-import-text";
const STATUS_ID = "smartclipboardimport-import-status";
const LOG_ID = "smartclipboardimport-import-log";
const PROGRESS_ID = "smartclipboardimport-import-progress";
const IMPORT_BUTTON_ID = "smartclipboardimport-import-button";
const CONFIRM_IMPORT_BUTTON_ID = "smartclipboardimport-confirm-import-button";
const READ_CLIPBOARD_BUTTON_ID = "smartclipboardimport-read-clipboard-button";
const CLEAR_BUTTON_ID = "smartclipboardimport-clear-button";
const COPY_LOG_BUTTON_ID = "smartclipboardimport-copy-log-button";
const RESUME_BUTTON_ID = "smartclipboardimport-resume-button";
const RETRY_FAILED_BUTTON_ID = "smartclipboardimport-retry-failed-button";
const TERMINATE_BUTTON_ID = "smartclipboardimport-terminate-button";
const TASK_CENTER_STATUS_ID = "smartclipboardimport-task-center-status";
const TASK_CENTER_DETAILS_ID = "smartclipboardimport-task-center-details";
const TASK_CENTER_REPORT_ACTIONS_ID =
  "smartclipboardimport-task-center-report-actions";
const TASK_CENTER_RESUME_BUTTON_ID = "smartclipboardimport-task-center-resume";
const TASK_CENTER_TERMINATE_BUTTON_ID =
  "smartclipboardimport-task-center-terminate";
const TASK_CENTER_CLEAR_BUTTON_ID = "smartclipboardimport-task-center-clear";
const TASK_CENTER_COPY_LOG_BUTTON_ID =
  "smartclipboardimport-task-center-copy-log";
const TASK_CENTER_COPY_FAILED_BUTTON_ID =
  "smartclipboardimport-task-center-copy-failed";
const TASK_CENTER_COPY_SUCCESS_BUTTON_ID =
  "smartclipboardimport-task-center-copy-success";
const TASK_CENTER_COPY_RETRYABLE_BUTTON_ID =
  "smartclipboardimport-task-center-copy-retryable";
const TASK_CENTER_EXPORT_JSON_BUTTON_ID =
  "smartclipboardimport-task-center-export-json";
const TASK_CENTER_EXPORT_CSV_BUTTON_ID =
  "smartclipboardimport-task-center-export-csv";
const DOI_PATTERN_GLOBAL = /\b10\.\d{4,}\/[-._;()/:A-Za-z0-9]+/gi;
const PERSISTED_QUEUE_KEY = "active";
const persistentQueue = new LargePrefHelper(
  `${config.prefsPrefix}.clipboardBatchQueue.keys`,
  `${config.prefsPrefix}.clipboardBatchQueue.`,
  "parser",
);

const taskHistory = new LargePrefHelper(
  `${config.prefsPrefix}.clipboardTaskHistory.keys`,
  `${config.prefsPrefix}.clipboardTaskHistory.`,
  "parser",
);

const taskReports = new LargePrefHelper(
  `${config.prefsPrefix}.clipboardTaskReports.keys`,
  `${config.prefsPrefix}.clipboardTaskReports.`,
  "parser",
);

const batchImportStates = new WeakMap<DialogHelper, BatchImportState>();
const activeBatchControllers = new WeakMap<DialogHelper, AbortController>();
let activeBatchState: BatchImportState | null = null;
let activeBatchController: AbortController | null = null;
let backgroundProgressWindow: any | null = null;
let backgroundProgressStateId: string | null = null;
let lastBackgroundProgressAt = 0;
let lastToolbarSnapshot:
  | (ImportTaskStatusSummary & { expiresAt: number })
  | null = null;

function isBatchRunning(): boolean {
  return Boolean(
    activeBatchController && !activeBatchController.signal.aborted,
  );
}

function canRestoreBatchState(
  state: BatchImportState | null,
): state is BatchImportState {
  return Boolean(
    state &&
    !state.cancelled &&
    state.entries.length > 0 &&
    (!state.completed || state.failed.length > 0),
  );
}

function getInitialTextFromBatchState(state: BatchImportState): string {
  if (state.completed && state.failed.length > 0) {
    return state.failed.map((failure) => failure.entry).join("\n\n");
  }
  if (state.phase === "parsing") {
    return state.entries.slice(state.nextIndex).join("\n\n");
  }
  return state.entries.join("\n\n");
}

function createBatchState(entries: string[]): BatchImportState {
  const now = new Date().toISOString();
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    entries,
    nextIndex: 0,
    importIndex: 0,
    success: 0,
    skipped: 0,
    failed: [],
    previews: [],
    phase: "parsing",
    cancelled: false,
    completed: false,
    createdAt: now,
    updatedAt: now,
    logs: [],
  };
}

function loadPersistentBatchState(): BatchImportState | null {
  try {
    const value = persistentQueue.getValue(PERSISTED_QUEUE_KEY) as
      | BatchImportState
      | undefined;
    if (!value || !Array.isArray(value.entries)) {
      return null;
    }
    const entries = value.entries
      .map((entry) => String(entry || "").trim())
      .filter(Boolean);
    const nextIndex = Math.max(
      0,
      Math.min(Number(value.nextIndex || 0), entries.length),
    );
    return {
      ...value,
      id: value.id || `restored-${Date.now()}`,
      entries,
      failed: Array.isArray(value.failed) ? value.failed : [],
      previews: Array.isArray(value.previews) ? value.previews : [],
      nextIndex,
      importIndex: Math.max(
        0,
        Math.min(Number(value.importIndex || 0), entries.length),
      ),
      success: Number(value.success || 0),
      skipped: Number(value.skipped || 0),
      phase: value.phase || (value.completed ? "completed" : "parsing"),
      cancelled: Boolean(value.cancelled),
      completed: Boolean(value.completed),
      createdAt: value.createdAt || new Date().toISOString(),
      updatedAt: value.updatedAt || new Date().toISOString(),
      logs: Array.isArray(value.logs) ? value.logs : [],
    };
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
    return null;
  }
}

function savePersistentBatchState(state: BatchImportState): void {
  if (state.cancelled) {
    clearPersistentBatchState();
    return;
  }
  try {
    state.updatedAt = new Date().toISOString();
    persistentQueue.setValue(PERSISTED_QUEUE_KEY, state);
    saveTaskReport(state);
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
  }
}

function clearPersistentBatchState(): void {
  try {
    persistentQueue.deleteKey(PERSISTED_QUEUE_KEY);
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
  }
}

function saveTaskHistory(state: BatchImportState): void {
  try {
    saveTaskReport(state);
    const entry: TaskHistoryEntry = {
      id: state.id,
      createdAt: state.createdAt,
      updatedAt: new Date().toISOString(),
      total: state.entries.length,
      success: state.success,
      failed: state.failed.length,
      phase: state.phase,
    };
    taskHistory.setValue(state.id, entry);
    const keys = taskHistory.getKeys().slice(-20);
    taskHistory.setKeys(keys);
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
  }
}

function loadTaskHistory(): TaskHistoryEntry[] {
  try {
    return taskHistory
      .getKeys()
      .map((key) => taskHistory.getValue(key) as TaskHistoryEntry)
      .filter(Boolean)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      .slice(0, 10);
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
    return [];
  }
}

function saveTaskReport(state: BatchImportState): void {
  try {
    taskReports.setValue(state.id, buildTaskReport(state));
    const keys = taskReports.getKeys().slice(-20);
    taskReports.setKeys(keys);
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
  }
}

function loadLatestTaskReport(): TaskReport | null {
  try {
    return (
      taskReports
        .getKeys()
        .map((key) => taskReports.getValue(key) as TaskReport)
        .filter((report) => report && typeof report.id === "string")
        .sort((a, b) =>
          String(b.updatedAt).localeCompare(String(a.updatedAt)),
        )[0] || null
    );
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
    return null;
  }
}

function buildTaskReport(state: BatchImportState): TaskReport {
  const items: TaskReportItem[] = state.entries.map((entry, itemIndex) => {
    const preview = state.previews[itemIndex];
    const failure = state.failed.find((item) => item.index === itemIndex + 1);
    const parsed = preview?.parsed;
    const issues = preview?.issues || [];
    const status = preview?.status || "pending";
    const error =
      preview?.error ||
      failure?.message ||
      (status === "failed" ? formatQualityIssues(issues) : "");
    return {
      index: itemIndex + 1,
      status,
      selected: Boolean(preview?.selected),
      retryable:
        status === "failed" && Boolean((preview?.entry || entry).trim()),
      source: preview?.source || "unknown",
      confidence: preview?.confidence || "low",
      title: parsed?.title || "",
      authors: serializeAuthors(parsed),
      year: parsed?.date || "",
      publication: parsed?.publicationTitle || "",
      pages: parsed?.pages || "",
      doi: parsed?.doi || "",
      itemType: parsed?.itemType || "",
      itemId: preview?.itemId,
      error,
      warnings:
        preview?.warnings || (failure?.message ? [failure.message] : []),
      issues,
      originalEntry: preview?.entry || entry,
    };
  });
  const failedItemCount = items.filter(
    (item) => item.status === "failed",
  ).length;
  return {
    id: state.id,
    phase: state.phase,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    total: state.entries.length,
    parsed: state.nextIndex,
    imported: state.success,
    skipped: state.skipped,
    failed: failedItemCount || state.failed.length,
    cancelled: state.cancelled,
    completed: state.completed,
    progress: getTaskProgress(state),
    logs: state.logs || [],
    items,
  };
}

function getCurrentOrLatestTaskReport(): TaskReport | null {
  const state = activeBatchState ?? loadPersistentBatchState();
  if (state) {
    return buildTaskReport(state);
  }
  return loadLatestTaskReport();
}

function getTaskProgress(state: BatchImportState): number {
  const total = Math.max(1, state.entries.length);
  if (state.phase === "completed") {
    return 100;
  }
  if (state.phase === "preview") {
    return 100;
  }
  if (state.phase === "importing") {
    const importTotal = Math.max(
      1,
      state.previews.length || state.entries.length,
    );
    return Math.max(0, Math.min(100, (state.importIndex / importTotal) * 100));
  }
  return Math.max(0, Math.min(100, (state.nextIndex / total) * 100));
}

export function getImportTaskStatusSummary(): ImportTaskStatusSummary {
  const state = activeBatchState ?? loadPersistentBatchState();
  if (state && !state.cancelled) {
    return buildImportTaskStatusSummary(
      state,
      getString("toolbar-status-current-task"),
      state.failed.length > 0 ? "fail" : "info",
      getTaskProgress(state),
    );
  }

  if (lastToolbarSnapshot && lastToolbarSnapshot.expiresAt > Date.now()) {
    const { expiresAt: _expiresAt, ...summary } = lastToolbarSnapshot;
    return summary;
  }

  const latest = loadLatestTaskReport();
  if (latest?.completed && Date.now() - Date.parse(latest.updatedAt) < 8000) {
    return {
      status: latest.failed > 0 ? "failed" : "completed",
      tooltip:
        latest.failed > 0
          ? getString("toolbar-status-failed", {
              args: {
                success: latest.imported,
                failed: latest.failed,
                total: latest.total,
              },
            })
          : getString("toolbar-status-completed", {
              args: { success: latest.imported, total: latest.total },
            }),
      progress: 100,
      total: latest.total,
      done: latest.total,
      failed: latest.failed,
    };
  }

  return {
    status: "idle",
    tooltip: getString("toolbarbutton-tooltip"),
    progress: 0,
    total: 0,
    done: 0,
    failed: 0,
  };
}

function buildImportTaskStatusSummary(
  state: BatchImportState,
  message: string,
  type: DialogMessageType,
  progress: number,
): ImportTaskStatusSummary {
  const failed = state.failed.length;
  const done = getTaskDoneCount(state);
  let status: ImportTaskStatusSummary["status"] = "running";
  if (type === "fail") {
    status = "failed";
  } else if (state.phase === "preview") {
    status = failed > 0 ? "failed" : "preview";
  } else if (state.phase === "completed") {
    status = failed > 0 ? "failed" : "completed";
  }

  const tooltip =
    status === "completed"
      ? getString("toolbar-status-completed", {
          args: { success: state.success, total: state.entries.length },
        })
      : status === "failed"
        ? getString("toolbar-status-failed", {
            args: {
              success: state.success,
              failed,
              total: state.entries.length,
            },
          })
        : status === "preview"
          ? getString("toolbar-status-preview", {
              args: {
                ready: state.previews.filter((item) => item.status === "ready")
                  .length,
                failed,
                total: state.entries.length,
              },
            })
          : getString("toolbar-status-running", {
              args: {
                phase: getPhaseLabel(state.phase),
                done,
                total: state.entries.length,
                failed,
                message,
              },
            });

  return {
    status,
    tooltip,
    progress: Math.max(0, Math.min(100, progress)),
    total: state.entries.length,
    done,
    failed,
  };
}

function readClipboardText(): string {
  for (const mimeType of ["text/unicode", "text/plain"]) {
    try {
      const text = Zotero.Utilities.Internal.getClipboard(mimeType);
      if (typeof text === "string" && text.length > 0) {
        return text;
      }
    } catch {
      // Continue to the next method. Some Zotero/Gecko builds expose only one
      // clipboard flavor, and some sandbox contexts do not expose this helper.
    }
  }

  try {
    // Fallback to XPCOM clipboard API for Zotero/Gecko builds where
    // Zotero.Utilities.Internal.getClipboard() does not expose plain text.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const Services = ztoolkit.getGlobal("Services") as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const Components = ztoolkit.getGlobal("Components") as any;

    if (!Components || !Services) {
      return "";
    }

    const Cc = Components.classes;
    const Ci = Components.interfaces;
    const flavors = ["text/plain", "text/unicode"];

    const transferable = Cc[
      "@mozilla.org/widget/transferable;1"
    ].createInstance(Ci.nsITransferable);

    for (const flavor of flavors) {
      transferable.addDataFlavor(flavor);
    }

    Services.clipboard.getData(
      transferable,
      Services.clipboard.kGlobalClipboard,
    );

    for (const flavor of flavors) {
      const str: any = {};
      const strLen: any = {};
      try {
        transferable.getTransferData(flavor, str, strLen);
      } catch {
        continue;
      }
      if (str.value) {
        return str.value.QueryInterface(Ci.nsISupportsString).data;
      }
    }
  } catch {
    // Clipboard API unavailable
  }
  return "";
}

function readClipboardTextSafely(): string {
  try {
    return readClipboardText();
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
    return "";
  }
}

export async function importFromClipboard(): Promise<void> {
  openImportDialog();
}

export interface PreviewImportInput {
  parsed: ParsedCitation;
  entry?: string;
  source?: PreviewEntry["source"];
  selected?: boolean;
}

export function openParsedCitationPreview(
  items: PreviewImportInput[],
  sourceLabel?: string,
): boolean {
  if (isBatchRunning()) {
    new ztoolkit.ProgressWindow(addon.data.config.addonName, {
      closeOnClick: true,
      closeTime: 5000,
    })
      .createLine({
        text: getString("import-dialog-active-running", {
          args: {
            done: activeBatchState?.nextIndex ?? 0,
            total: activeBatchState?.entries.length ?? 0,
            failed: activeBatchState?.failed.length ?? 0,
          },
        }),
        type: "default",
        progress: 100,
      })
      .show();
    return false;
  }

  const normalized = items.filter((item) => item.parsed);
  if (normalized.length === 0) {
    return false;
  }

  const entries = normalized.map(
    (item) => item.entry || formatParsedCitationAsEntry(item.parsed),
  );
  const state = createBatchState(entries);
  state.phase = "preview";
  state.nextIndex = entries.length;
  state.previews = normalized.map((item, index) =>
    createPreviewFromParsed(
      item.parsed,
      entries[index],
      index + 1,
      item.source || "unknown",
      item.selected,
    ),
  );
  savePersistentBatchState(state);

  if (isWindowAlive(addon.data.dialog?.window)) {
    addon.data.dialog?.window.close();
    addon.data.dialog = undefined;
  }

  openImportDialog();
  if (sourceLabel) {
    new ztoolkit.ProgressWindow(addon.data.config.addonName, {
      closeOnClick: true,
      closeTime: 3500,
    })
      .createLine({
        text: getString("import-dialog-external-preview-opened", {
          args: { source: sourceLabel, count: normalized.length },
        }),
        type: "success",
        progress: 100,
      })
      .show();
  }
  return true;
}

export function openClipboardTaskCenter(): void {
  const dialog = new DialogHelper(1, 1);
  dialog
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
          gap: "10px",
          width: "100%",
          height: "100%",
          padding: "12px",
          fontSize: "13px",
          lineHeight: "1.5",
        },
        children: [
          {
            tag: "div",
            namespace: "html",
            styles: { fontSize: "16px", fontWeight: "bold" },
            properties: {
              textContent: getString("task-center-heading"),
            },
          },
          {
            tag: "div",
            namespace: "html",
            id: TASK_CENTER_STATUS_ID,
            styles: { fontWeight: "600" },
          },
          {
            tag: "div",
            namespace: "html",
            id: TASK_CENTER_REPORT_ACTIONS_ID,
            styles: {
              display: "flex",
              flexWrap: "wrap",
              gap: "6px",
              padding: "6px 8px",
              border: "1px solid var(--fill-quinary, #d7d7db)",
              borderRadius: "6px",
              backgroundColor: "var(--fill-secondary, #f8f8f8)",
            },
            children: [
              {
                tag: "button",
                namespace: "html",
                id: TASK_CENTER_COPY_LOG_BUTTON_ID,
                properties: {
                  type: "button",
                  textContent: getString("task-center-report-copy-log"),
                },
                listeners: [
                  {
                    type: "click",
                    listener: () => copyTaskReportSection(dialog, "log"),
                  },
                ],
              },
              {
                tag: "button",
                namespace: "html",
                id: TASK_CENTER_COPY_FAILED_BUTTON_ID,
                properties: {
                  type: "button",
                  textContent: getString("task-center-report-copy-failed"),
                },
                listeners: [
                  {
                    type: "click",
                    listener: () => copyTaskReportSection(dialog, "failed"),
                  },
                ],
              },
              {
                tag: "button",
                namespace: "html",
                id: TASK_CENTER_COPY_SUCCESS_BUTTON_ID,
                properties: {
                  type: "button",
                  textContent: getString("task-center-report-copy-success"),
                },
                listeners: [
                  {
                    type: "click",
                    listener: () => copyTaskReportSection(dialog, "success"),
                  },
                ],
              },
              {
                tag: "button",
                namespace: "html",
                id: TASK_CENTER_COPY_RETRYABLE_BUTTON_ID,
                properties: {
                  type: "button",
                  textContent: getString("task-center-report-copy-retryable"),
                },
                listeners: [
                  {
                    type: "click",
                    listener: () => copyTaskReportSection(dialog, "retryable"),
                  },
                ],
              },
              {
                tag: "button",
                namespace: "html",
                id: TASK_CENTER_EXPORT_JSON_BUTTON_ID,
                properties: {
                  type: "button",
                  textContent: getString("task-center-report-export-json"),
                },
                listeners: [
                  {
                    type: "click",
                    listener: () => void exportTaskReport(dialog, "json"),
                  },
                ],
              },
              {
                tag: "button",
                namespace: "html",
                id: TASK_CENTER_EXPORT_CSV_BUTTON_ID,
                properties: {
                  type: "button",
                  textContent: getString("task-center-report-export-csv"),
                },
                listeners: [
                  {
                    type: "click",
                    listener: () => void exportTaskReport(dialog, "csv"),
                  },
                ],
              },
            ],
          },
          {
            tag: "textarea",
            namespace: "html",
            id: TASK_CENTER_DETAILS_ID,
            attributes: {
              readonly: "readonly",
              spellcheck: "false",
            },
            styles: {
              boxSizing: "border-box",
              width: "100%",
              flex: "1 1 360px",
              minHeight: "320px",
              padding: "10px",
              resize: "vertical",
              fontFamily:
                "ui-monospace, SFMono-Regular, Consolas, Liberation Mono, Menlo, monospace",
              fontSize: "12px",
              lineHeight: "1.45",
            },
          },
        ],
      },
      true,
    )
    .addButton(
      getString("task-center-button-open"),
      TASK_CENTER_RESUME_BUTTON_ID,
      {
        noClose: true,
        callback: () => {
          dialog.window?.close();
          openImportDialog();
        },
      },
    )
    .addButton(
      getString("task-center-button-terminate"),
      TASK_CENTER_TERMINATE_BUTTON_ID,
      {
        noClose: true,
        callback: () => terminateTaskFromCenter(dialog),
      },
    )
    .addButton(
      getString("task-center-button-clear"),
      TASK_CENTER_CLEAR_BUTTON_ID,
      {
        noClose: true,
        callback: () => clearTaskCenterQueue(dialog),
      },
    )
    .addButton(getString("import-dialog-button-close"), undefined);

  dialog.setDialogData({
    loadCallback: () => refreshTaskCenter(dialog),
  });

  dialog.open(getString("task-center-title"), {
    width: 760,
    height: 600,
    centerscreen: true,
    resizable: true,
    fitContent: false,
    noDialogMode: true,
  });
}

function openImportDialog(): void {
  if (isWindowAlive(addon.data.dialog?.window)) {
    addon.data.dialog?.window.focus();
    return;
  }

  const persistedState = activeBatchState ?? loadPersistentBatchState();
  const restorableState = canRestoreBatchState(persistedState)
    ? persistedState
    : null;
  const initialText = restorableState
    ? getInitialTextFromBatchState(restorableState)
    : readClipboardTextSafely();
  const dialog = new DialogHelper(1, 1);
  if (restorableState) {
    batchImportStates.set(dialog, restorableState);
  }

  dialog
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
                  textContent: getString("import-dialog-heading"),
                },
              },
              {
                tag: "div",
                namespace: "html",
                properties: {
                  textContent: getString("import-dialog-description"),
                },
              },
            ],
          },
          {
            tag: "textarea",
            namespace: "html",
            id: TEXTAREA_ID,
            attributes: {
              spellcheck: "false",
              placeholder: getString("import-dialog-placeholder"),
            },
            properties: {
              value: initialText,
            },
            styles: {
              boxSizing: "border-box",
              width: "100%",
              flex: "1 1 260px",
              minHeight: "220px",
              padding: "10px",
              resize: "vertical",
              fontFamily:
                "ui-monospace, SFMono-Regular, Consolas, Liberation Mono, Menlo, monospace",
              fontSize: "12px",
              lineHeight: "1.45",
            },
          },
          {
            tag: "div",
            namespace: "html",
            id: PREVIEW_SUMMARY_ID,
            styles: {
              boxSizing: "border-box",
              display: "none",
              flex: "0 0 auto",
              minHeight: "0",
              border: "1px solid var(--fill-quinary, #d7d7db)",
              borderRadius: "6px",
              backgroundColor: "var(--material-background, #fff)",
              padding: "8px",
            },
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
                id: STATUS_ID,
                styles: {
                  minHeight: "20px",
                  fontWeight: "600",
                  marginBottom: "4px",
                },
              },
              {
                tag: "progress",
                namespace: "html",
                id: PROGRESS_ID,
                attributes: {
                  max: "100",
                  value: "0",
                },
                styles: {
                  width: "100%",
                  height: "14px",
                },
              },
            ],
          },
          {
            tag: "textarea",
            namespace: "html",
            id: LOG_ID,
            attributes: {
              readonly: "readonly",
              spellcheck: "false",
            },
            styles: {
              boxSizing: "border-box",
              width: "100%",
              flex: "0 0 145px",
              minHeight: "120px",
              maxHeight: "180px",
              overflow: "auto",
              padding: "8px 10px",
              margin: "0",
              border: "1px solid var(--fill-quinary, #d7d7db)",
              borderRadius: "6px",
              backgroundColor: "var(--fill-secondary, #f6f6f6)",
              whiteSpace: "pre-wrap",
              resize: "vertical",
              fontFamily:
                "ui-monospace, SFMono-Regular, Consolas, Liberation Mono, Menlo, monospace",
              fontSize: "12px",
              lineHeight: "1.45",
            },
          },
        ],
      },
      true,
    )
    .addButton(getString("import-dialog-button-import"), IMPORT_BUTTON_ID, {
      noClose: true,
      callback: () => void startImport(dialog),
    })
    .addButton(
      getString("import-dialog-button-confirm-import"),
      CONFIRM_IMPORT_BUTTON_ID,
      {
        noClose: true,
        callback: () => void confirmPreviewImport(dialog),
      },
    )
    .addButton(
      getString("import-dialog-button-read-clipboard"),
      READ_CLIPBOARD_BUTTON_ID,
      {
        noClose: true,
        callback: () => fillTextAreaFromClipboard(dialog),
      },
    )
    .addButton(getString("import-dialog-button-clear"), CLEAR_BUTTON_ID, {
      noClose: true,
      callback: () => clearTextArea(dialog),
    })
    .addButton(getString("import-dialog-button-resume"), RESUME_BUTTON_ID, {
      noClose: true,
      callback: () => void resumeBatchImport(dialog),
    })
    .addButton(
      getString("import-dialog-button-retry-failed"),
      RETRY_FAILED_BUTTON_ID,
      {
        noClose: true,
        callback: () => void retryFailedEntries(dialog),
      },
    )
    .addButton(
      getString("import-dialog-button-terminate"),
      TERMINATE_BUTTON_ID,
      {
        noClose: true,
        callback: () => terminateBatchImport(dialog),
      },
    )
    .addButton(getString("import-dialog-button-copy-log"), COPY_LOG_BUTTON_ID, {
      noClose: true,
      callback: () => copyDialogLog(dialog),
    })
    .addButton(getString("import-dialog-button-close"), undefined);

  dialog.setDialogData({
    unloadCallback: () => {
      closePreviewDialog(dialog, false);
      if (addon.data.dialog === dialog) {
        addon.data.dialog = undefined;
      }
    },
    loadCallback: () => {
      if (restorableState) {
        if (restorableState.previews.length > 0) {
          renderPreviewTable(dialog, restorableState);
        } else {
          getButton(dialog, CONFIRM_IMPORT_BUTTON_ID)?.setAttribute(
            "disabled",
            "true",
          );
        }
        updateDialogStatus(
          dialog,
          getString("import-dialog-persistent-loaded", {
            args: {
              total: restorableState.entries.length,
              next: Math.min(
                restorableState.nextIndex + 1,
                restorableState.entries.length,
              ),
              failed: restorableState.failed.length,
            },
          }),
          restorableState.completed
            ? 100
            : scaleBatchProgress(0, {
                batchIndex: restorableState.nextIndex + 1,
                batchTotal: restorableState.entries.length,
              }),
          "info",
        );
        if (isBatchRunning() && activeBatchState?.id === restorableState.id) {
          updateDialogStatus(
            dialog,
            getString("import-dialog-active-running", {
              args: {
                done: restorableState.nextIndex,
                total: restorableState.entries.length,
                failed: restorableState.failed.length,
              },
            }),
            undefined,
            "info",
          );
        }
      } else if (initialText.trim()) {
        getButton(dialog, CONFIRM_IMPORT_BUTTON_ID)?.setAttribute(
          "disabled",
          "true",
        );
        updateDialogStatus(
          dialog,
          getString("import-dialog-status-prefilled"),
          0,
          "info",
        );
      } else {
        getButton(dialog, CONFIRM_IMPORT_BUTTON_ID)?.setAttribute(
          "disabled",
          "true",
        );
        updateDialogStatus(
          dialog,
          getString("import-dialog-status-paste-needed"),
          0,
          "info",
        );
      }
      getTextArea(dialog)?.focus();
    },
  });

  addon.data.dialog = dialog;
  dialog.open(getString("import-dialog-title"), {
    width: 1050,
    height: 760,
    centerscreen: true,
    resizable: true,
    fitContent: false,
    noDialogMode: true,
  });
}

function getTextArea(dialog: DialogHelper): HTMLTextAreaElement | null {
  return dialog.window?.document.getElementById(
    TEXTAREA_ID,
  ) as HTMLTextAreaElement | null;
}

function getButton(dialog: DialogHelper, id: string): HTMLButtonElement | null {
  return dialog.window?.document.getElementById(id) as HTMLButtonElement | null;
}

function getProgress(dialog: DialogHelper): HTMLProgressElement | null {
  return dialog.window?.document.getElementById(
    PROGRESS_ID,
  ) as HTMLProgressElement | null;
}

function getStatus(dialog: DialogHelper): HTMLDivElement | null {
  return dialog.window?.document.getElementById(
    STATUS_ID,
  ) as HTMLDivElement | null;
}

function getLog(dialog: DialogHelper): HTMLTextAreaElement | null {
  return dialog.window?.document.getElementById(
    LOG_ID,
  ) as HTMLTextAreaElement | null;
}

function getTaskCenterDetails(
  dialog: DialogHelper,
): HTMLTextAreaElement | null {
  return dialog.window?.document.getElementById(
    TASK_CENTER_DETAILS_ID,
  ) as HTMLTextAreaElement | null;
}

function refreshTaskCenter(dialog: DialogHelper): void {
  const state = activeBatchState ?? loadPersistentBatchState();
  const status = dialog.window?.document.getElementById(TASK_CENTER_STATUS_ID);
  const details = getTaskCenterDetails(dialog);
  const history = loadTaskHistory();
  if (status) {
    status.textContent = state
      ? getString("task-center-status-active", {
          args: {
            phase: getPhaseLabel(state.phase),
            total: state.entries.length,
            parsed: state.nextIndex,
            imported: state.success,
            failed: state.failed.length,
          },
        })
      : getString("task-center-status-empty");
  }
  if (details) {
    details.value = formatTaskCenterDetails(state, history);
  }
}

function copyTaskReportSection(
  dialog: DialogHelper,
  section: ReportCopySection,
): void {
  const report = getCurrentOrLatestTaskReport();
  const detailsText = getTaskCenterDetails(dialog)?.value || "";
  if (!report) {
    updateTaskCenterStatus(
      dialog,
      getString("task-center-report-none"),
      "fail",
    );
    return;
  }

  const text = formatTaskReportSection(report, section, detailsText);
  if (!text.trim()) {
    updateTaskCenterStatus(
      dialog,
      getString("task-center-report-section-empty"),
      "fail",
    );
    return;
  }
  copyTextToClipboard(text);
  updateTaskCenterStatus(
    dialog,
    getString("task-center-report-copied-success"),
    "success",
  );
}

async function exportTaskReport(
  dialog: DialogHelper,
  format: ReportExportFormat,
): Promise<void> {
  const report = getCurrentOrLatestTaskReport();
  if (!report) {
    updateTaskCenterStatus(
      dialog,
      getString("task-center-report-none"),
      "fail",
    );
    return;
  }

  const content =
    format === "json"
      ? JSON.stringify(report, null, 2)
      : formatTaskReportCSV(report);
  const extension = format === "json" ? "json" : "csv";
  const filename = `smart-import-${sanitizeFilename(report.id)}.${extension}`;
  try {
    const path = await new ztoolkit.FilePicker(
      getString("task-center-report-export-title", {
        args: { format: extension.toUpperCase() },
      }),
      "save",
      [[`${extension.toUpperCase()} (*.${extension})`, `*.${extension}`]],
      filename,
      dialog.window,
    ).open();
    if (!path) {
      updateTaskCenterStatus(
        dialog,
        getString("task-center-report-export-cancelled"),
        "info",
      );
      return;
    }
    await Zotero.File.putContentsAsync(path, content, "utf-8");
    updateTaskCenterStatus(
      dialog,
      getString("task-center-report-export-success", {
        args: { path: String(path) },
      }),
      "success",
    );
  } catch (error: any) {
    copyTextToClipboard(content);
    updateTaskCenterStatus(
      dialog,
      getString("task-center-report-export-failed-copied", {
        args: { message: error.message || String(error) },
      }),
      "fail",
    );
  }
}

function updateTaskCenterStatus(
  dialog: DialogHelper,
  message: string,
  type: DialogMessageType,
): void {
  const status = dialog.window?.document.getElementById(TASK_CENTER_STATUS_ID);
  if (!status) {
    return;
  }
  status.textContent = message;
  (status as HTMLElement).style.color =
    type === "success"
      ? "var(--accent-green, #168038)"
      : type === "fail"
        ? "var(--accent-red, #d70022)"
        : "";
}

function formatTaskReportSection(
  report: TaskReport,
  section: ReportCopySection,
  detailsText = "",
): string {
  if (section === "log") {
    return [
      formatTaskReportSummary(report),
      "",
      getString("task-center-report-section-log"),
      report.logs.length
        ? report.logs.map(formatTaskLogLine).join("\n")
        : detailsText || getString("task-center-report-log-empty"),
    ].join("\n");
  }

  const items = getTaskReportItemsBySection(report, section);
  if (section === "retryable") {
    return items
      .map((item) =>
        `#${item.index} ${item.error || ""}\n${item.originalEntry}`.trim(),
      )
      .join("\n\n");
  }

  return items.map(formatTaskReportItemText).join("\n\n");
}

function getTaskReportItemsBySection(
  report: TaskReport,
  section: Exclude<ReportCopySection, "log">,
): TaskReportItem[] {
  switch (section) {
    case "success":
      return report.items.filter((item) => item.status === "imported");
    case "retryable":
      return report.items.filter((item) => item.retryable);
    default:
      return report.items.filter(
        (item) => item.status === "failed" || Boolean(item.error),
      );
  }
}

function formatTaskReportSummary(report: TaskReport): string {
  return [
    getString("task-center-report-summary-title"),
    `ID: ${report.id}`,
    `${getString("task-center-field-phase")}: ${getPhaseLabel(report.phase)}`,
    `${getString("task-center-field-created")}: ${report.createdAt}`,
    `${getString("task-center-field-updated")}: ${report.updatedAt}`,
    `${getString("task-center-field-total")}: ${report.total}`,
    `${getString("task-center-field-parsed")}: ${report.parsed}`,
    `${getString("task-center-field-imported")}: ${report.imported}`,
    `${getString("task-center-field-failed")}: ${report.failed}`,
  ].join("\n");
}

function formatTaskLogLine(log: TaskLogEntry): string {
  const label =
    log.level === "success" ? "OK" : log.level === "error" ? "ERROR" : "INFO";
  return `${log.timestamp} [${label}] ${log.message}`;
}

function formatTaskReportItemText(item: TaskReportItem): string {
  const fields = [
    `#${item.index} ${item.status}`,
    item.title
      ? `${getString("import-dialog-preview-col-title")}: ${item.title}`
      : "",
    item.authors
      ? `${getString("import-dialog-preview-col-authors")}: ${item.authors}`
      : "",
    item.year
      ? `${getString("import-dialog-preview-col-year")}: ${item.year}`
      : "",
    item.publication
      ? `${getString("import-dialog-preview-col-publication")}: ${item.publication}`
      : "",
    item.doi ? `DOI: ${item.doi}` : "",
    item.itemId ? `Zotero itemID: ${item.itemId}` : "",
    item.error ? `${getString("task-center-report-error")}: ${item.error}` : "",
    item.originalEntry
      ? `${getString("task-center-report-original-entry")}:\n${item.originalEntry}`
      : "",
  ].filter(Boolean);
  return fields.join("\n");
}

function formatTaskReportCSV(report: TaskReport): string {
  const header = [
    "taskId",
    "index",
    "status",
    "selected",
    "retryable",
    "source",
    "confidence",
    "title",
    "authors",
    "year",
    "publication",
    "pages",
    "doi",
    "itemType",
    "itemId",
    "error",
    "warnings",
    "originalEntry",
  ];
  const rows = report.items.map((item) =>
    [
      report.id,
      item.index,
      item.status,
      item.selected,
      item.retryable,
      item.source,
      item.confidence,
      item.title,
      item.authors,
      item.year,
      item.publication,
      item.pages,
      item.doi,
      item.itemType,
      item.itemId || "",
      item.error,
      item.warnings.join("; "),
      item.originalEntry,
    ].map(csvEscape),
  );
  return [header.map(csvEscape), ...rows]
    .map((row) => row.join(","))
    .join("\n");
}

function csvEscape(value: unknown): string {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function sanitizeFilename(value: string): string {
  return value.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 80) || "report";
}

function formatTaskCenterDetails(
  state: BatchImportState | null,
  history: TaskHistoryEntry[],
): string {
  const sections: string[] = [];
  if (state) {
    sections.push(
      [
        getString("task-center-section-current"),
        `ID: ${state.id}`,
        `${getString("task-center-field-phase")}: ${getPhaseLabel(state.phase)}`,
        `${getString("task-center-field-created")}: ${state.createdAt}`,
        `${getString("task-center-field-updated")}: ${state.updatedAt}`,
        `${getString("task-center-field-total")}: ${state.entries.length}`,
        `${getString("task-center-field-parsed")}: ${state.nextIndex}`,
        `${getString("task-center-field-imported")}: ${state.success}`,
        `${getString("task-center-field-failed")}: ${state.failed.length}`,
        "",
        getString("task-center-section-failures"),
        ...(state.failed.length
          ? state.failed.map(
              (failure) =>
                `#${failure.index}: ${failure.message}\n${failure.entry.slice(
                  0,
                  500,
                )}`,
            )
          : [getString("task-center-no-failures")]),
      ].join("\n"),
    );
  } else {
    sections.push(getString("task-center-no-current"));
  }

  sections.push(
    [
      "",
      getString("task-center-section-history"),
      ...(history.length
        ? history.map(
            (entry) =>
              `${entry.updatedAt} | ${getPhaseLabel(entry.phase)} | total=${entry.total} success=${entry.success} failed=${entry.failed} | ${entry.id}`,
          )
        : [getString("task-center-no-history")]),
    ].join("\n"),
  );
  return sections.join("\n\n");
}

function getPhaseLabel(phase: BatchPhase): string {
  switch (phase) {
    case "parsing":
      return getString("task-center-phase-parsing");
    case "preview":
      return getString("task-center-phase-preview");
    case "importing":
      return getString("task-center-phase-importing");
    case "completed":
      return getString("task-center-phase-completed");
    default:
      return String(phase);
  }
}

function terminateTaskFromCenter(dialog: DialogHelper): void {
  const state = activeBatchState ?? loadPersistentBatchState();
  if (state) {
    state.cancelled = true;
    saveTaskReport(state);
    notifyTaskTerminated(state);
  }
  if (activeBatchController && !activeBatchController.signal.aborted) {
    activeBatchController.abort();
  }
  clearPersistentBatchState();
  activeBatchState = null;
  activeBatchController = null;
  refreshTaskCenter(dialog);
}

function clearTaskCenterQueue(dialog: DialogHelper): void {
  if (isBatchRunning()) {
    terminateTaskFromCenter(dialog);
    return;
  }
  clearPersistentBatchState();
  activeBatchState = null;
  refreshTaskCenter(dialog);
}

function updateDialogStatus(
  dialog: DialogHelper,
  message: string,
  progress?: number,
  type: DialogMessageType = "info",
): void {
  const now = new Date();
  const logText = formatRuntimeLogLine(now, message, type);
  const state = getStateForDialogLog(dialog);
  if (state) {
    appendTaskLog(state, now, message, type);
    notifyTaskProgress(state, message, progress, type);
  }

  if (isWindowAlive(dialog.window)) {
    const status = getStatus(dialog);
    if (status) {
      status.textContent = message;
      status.style.color =
        type === "success"
          ? "var(--accent-green, #168038)"
          : type === "fail"
            ? "var(--accent-red, #d70022)"
            : "";
    }

    if (typeof progress === "number") {
      const progressElement = getProgress(dialog);
      if (progressElement) {
        progressElement.value = Math.max(0, Math.min(100, progress));
      }
    }

    const log = getLog(dialog);
    if (log) {
      log.value += `${log.value ? "\n" : ""}${logText}`;
      log.scrollTop = log.scrollHeight;
    }
  }
  updatePreviewPanelStatus(dialog, message, progress, type);
}

function getStateForDialogLog(dialog: DialogHelper): BatchImportState | null {
  return batchImportStates.get(dialog) ?? activeBatchState ?? null;
}

function appendTaskLog(
  state: BatchImportState,
  timestamp: Date,
  message: string,
  type: DialogMessageType,
): void {
  const level: TaskLogLevel =
    type === "success" ? "success" : type === "fail" ? "error" : "info";
  if (!Array.isArray(state.logs)) {
    state.logs = [];
  }
  state.logs.push({
    timestamp: timestamp.toISOString(),
    level,
    message,
  });
  if (state.logs.length > 1000) {
    state.logs = state.logs.slice(-1000);
  }
}

function formatRuntimeLogLine(
  timestamp: Date,
  message: string,
  type: DialogMessageType,
): string {
  const now = timestamp.toLocaleTimeString();
  const prefix =
    type === "success" ? "[OK]" : type === "fail" ? "[ERROR]" : "[INFO]";
  return `${now} ${prefix} ${message}`;
}

function notifyTaskProgress(
  state: BatchImportState,
  message: string,
  progress?: number,
  type: DialogMessageType = "info",
  force = false,
): void {
  if (state.phase !== "parsing" && state.phase !== "importing") {
    rememberToolbarSnapshotFromState(state, message, type);
    return;
  }

  const now = Date.now();
  const effectiveProgress =
    typeof progress === "number"
      ? Math.max(0, Math.min(100, progress))
      : getTaskProgress(state);
  rememberToolbarSnapshotFromState(state, message, type, effectiveProgress);
  if (!force && type === "info" && now - lastBackgroundProgressAt < 1200) {
    return;
  }
  lastBackgroundProgressAt = now;

  try {
    const lineType =
      type === "success" ? "success" : type === "fail" ? "fail" : "default";
    const text = getString("task-notification-progress", {
      args: {
        phase: getPhaseLabel(state.phase),
        done: getTaskDoneCount(state),
        total: state.entries.length,
        failed: state.failed.length,
        message,
      },
    });
    if (!backgroundProgressWindow || backgroundProgressStateId !== state.id) {
      backgroundProgressWindow = new ztoolkit.ProgressWindow(
        addon.data.config.addonName,
        {
          closeOnClick: true,
          closeTime: 3000,
          closeOtherProgressWindows: false,
        },
      )
        .createLine({
          text,
          type: lineType,
          progress: effectiveProgress,
        })
        .show(-1);
      backgroundProgressStateId = state.id;
    } else {
      backgroundProgressWindow.changeLine({
        text,
        type: lineType,
        progress: effectiveProgress,
      });
    }
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
  }
}

function notifyTaskFinished(
  state: BatchImportState,
  message: string,
  type: DialogMessageType,
): void {
  rememberToolbarSnapshotFromState(state, message, type, 100);
  try {
    const lineType =
      type === "success" ? "success" : type === "fail" ? "fail" : "default";
    const text =
      state.phase === "completed" && state.failed.length > 0
        ? getString("task-notification-failure-summary", {
            args: {
              success: state.success,
              failed: state.failed.length,
              total: state.entries.length,
            },
          })
        : message;

    if (backgroundProgressWindow && backgroundProgressStateId === state.id) {
      backgroundProgressWindow
        .changeLine({ text, type: lineType, progress: 100 })
        .show(6000);
    } else {
      new ztoolkit.ProgressWindow(addon.data.config.addonName, {
        closeOnClick: true,
        closeTime: 6000,
        closeOtherProgressWindows: false,
      })
        .createLine({ text, type: lineType, progress: 100 })
        .show();
    }
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
  } finally {
    backgroundProgressWindow = null;
    backgroundProgressStateId = null;
  }
}

function notifyTaskTerminated(state: BatchImportState): void {
  const message = getString("task-notification-terminated");
  rememberToolbarSnapshotFromState(
    state,
    message,
    "fail",
    getTaskProgress(state),
  );
  try {
    if (backgroundProgressWindow && backgroundProgressStateId === state.id) {
      backgroundProgressWindow
        .changeLine({
          text: message,
          type: "fail",
          progress: getTaskProgress(state),
        })
        .show(4000);
    } else {
      new ztoolkit.ProgressWindow(addon.data.config.addonName, {
        closeOnClick: true,
        closeTime: 4000,
        closeOtherProgressWindows: false,
      })
        .createLine({
          text: message,
          type: "fail",
          progress: getTaskProgress(state),
        })
        .show();
    }
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
  } finally {
    backgroundProgressWindow = null;
    backgroundProgressStateId = null;
  }
}

function rememberToolbarSnapshotFromState(
  state: BatchImportState,
  message: string,
  type: DialogMessageType,
  progress = getTaskProgress(state),
): void {
  const summary = buildImportTaskStatusSummary(state, message, type, progress);
  lastToolbarSnapshot = {
    ...summary,
    expiresAt:
      summary.status === "running" || summary.status === "preview"
        ? Date.now() + 60_000
        : Date.now() + 8000,
  };
}

function getTaskDoneCount(state: BatchImportState): number {
  if (state.phase === "importing") {
    return state.importIndex;
  }
  if (state.phase === "completed" || state.phase === "preview") {
    return state.entries.length;
  }
  return state.nextIndex;
}

function resetDialogLog(dialog: DialogHelper): void {
  const log = getLog(dialog);
  if (log) {
    log.value = "";
  }
  const progressElement = getProgress(dialog);
  if (progressElement) {
    progressElement.value = 0;
  }
}

function copyTextToClipboard(text: string): void {
  try {
    Zotero.Utilities.Internal.copyTextToClipboard(text);
  } catch {
    new ztoolkit.Clipboard().addText(text, "text/plain").copy();
  }
}

function copyDialogLog(dialog: DialogHelper): void {
  const logText = getLog(dialog)?.value || "";
  if (!logText.trim()) {
    updateDialogStatus(
      dialog,
      getString("import-dialog-copy-log-empty"),
      undefined,
      "fail",
    );
    return;
  }
  copyTextToClipboard(logText);
  updateDialogStatus(
    dialog,
    getString("import-dialog-copy-log-success"),
    undefined,
    "success",
  );
}

function setDialogBusy(dialog: DialogHelper, busy: boolean): void {
  getButton(dialog, IMPORT_BUTTON_ID)?.toggleAttribute("disabled", busy);
  getButton(dialog, CONFIRM_IMPORT_BUTTON_ID)?.toggleAttribute(
    "disabled",
    busy,
  );
  getButton(dialog, READ_CLIPBOARD_BUTTON_ID)?.toggleAttribute(
    "disabled",
    busy,
  );
  getButton(dialog, CLEAR_BUTTON_ID)?.toggleAttribute("disabled", busy);
  getButton(dialog, RESUME_BUTTON_ID)?.toggleAttribute("disabled", busy);
  getButton(dialog, RETRY_FAILED_BUTTON_ID)?.toggleAttribute("disabled", busy);
  getButton(dialog, TERMINATE_BUTTON_ID)?.toggleAttribute("disabled", false);
  setPreviewPanelBusy(dialog, busy);
}

function getPreviewPanelCallbacks(): ClipboardPreviewPanelCallbacks {
  return {
    mainConfirmButtonId: CONFIRM_IMPORT_BUTTON_ID,
    isBatchRunning,
    savePersistentBatchState,
    updateDialogStatus,
    confirmPreviewImport,
    retrySinglePreviewEntry,
    reparseSelectedPreviewEntries,
  };
}

function clearPreviewPanel(dialog: DialogHelper): void {
  clearPreviewPanelUI(dialog, getPreviewPanelCallbacks());
}

function renderPreviewTable(
  dialog: DialogHelper,
  state: BatchImportState,
): void {
  renderPreviewTableUI(dialog, state, getPreviewPanelCallbacks());
}

function readPreviewTable(dialog: DialogHelper, state: BatchImportState): void {
  readPreviewTableUI(dialog, state);
}

async function retrySinglePreviewEntry(
  dialog: DialogHelper,
  state: BatchImportState,
  index: number,
  method: ParseRetryMethod,
): Promise<void> {
  if (isBatchRunning()) {
    updateDialogStatus(
      dialog,
      getString("import-dialog-active-running", {
        args: {
          done: activeBatchState?.nextIndex ?? 0,
          total: activeBatchState?.entries.length ?? 0,
          failed: activeBatchState?.failed.length ?? 0,
        },
      }),
      undefined,
      "info",
    );
    return;
  }

  readPreviewTable(dialog, state);
  const preview = state.previews[index - 1];
  if (!preview) {
    return;
  }

  const startMessage = getString("import-dialog-repair-start", {
    args: {
      index,
      method: getRepairMethodLabel(method),
    },
  });
  updatePreviewPanelStatus(dialog, startMessage, 0, "info");
  updateDialogStatus(dialog, startMessage, undefined, "info");
  await yieldToUI();

  try {
    let repaired: PreviewEntry;
    if (method === "manual") {
      repaired = createPreviewFromParsed(
        preview.parsed || createEmptyParsedCitation(),
        preview.entry,
        index,
        preview.source,
        true,
      );
    } else {
      repaired = await parseTextToPreview(
        preview.entry,
        index,
        (stage, data) => {
          reportProgressStage(dialog, stage, {
            ...data,
            batchIndex: index,
            batchTotal: state.entries.length || state.previews.length || 1,
          });
        },
        undefined,
        method,
      );
    }
    repaired.id = preview.id;
    repaired.itemId = preview.itemId;
    state.previews[index - 1] = repaired;
    state.entries[index - 1] = repaired.entry;
    state.failed = state.previews
      .filter((item) => item.status === "failed")
      .map((item) => ({
        entry: item.entry,
        index: item.index,
        message:
          item.error ||
          formatQualityIssues(item.issues || []) ||
          item.warnings.join("; "),
      }));
    state.phase = "preview";
    savePersistentBatchState(state);
    renderPreviewTable(dialog, state);
    const resultMessage =
      repaired.status === "ready"
        ? getString("import-dialog-repair-success", {
            args: {
              index,
              title:
                repaired.parsed?.title || getString("import-dialog-untitled"),
            },
          })
        : getString("import-dialog-repair-still-failed", {
            args: {
              index,
              message:
                repaired.error ||
                formatQualityIssues(repaired.issues || []) ||
                repaired.warnings.join("; "),
            },
          });
    updatePreviewPanelStatus(
      dialog,
      resultMessage,
      100,
      repaired.status === "ready" ? "success" : "fail",
    );
    updateDialogStatus(
      dialog,
      resultMessage,
      undefined,
      repaired.status === "ready" ? "success" : "fail",
    );
  } catch (error: any) {
    const msg = error.message || String(error);
    preview.status = "failed";
    preview.selected = false;
    preview.error = msg;
    preview.issues = [{ level: "error", message: msg }];
    preview.warnings = [msg];
    state.failed = state.previews
      .filter((item) => item.status === "failed")
      .map((item) => ({
        entry: item.entry,
        index: item.index,
        message:
          item.error ||
          formatQualityIssues(item.issues || []) ||
          item.warnings.join("; "),
      }));
    savePersistentBatchState(state);
    renderPreviewTable(dialog, state);
    const failMessage = getString("import-dialog-repair-still-failed", {
      args: { index, message: msg },
    });
    updatePreviewPanelStatus(dialog, failMessage, 100, "fail");
    updateDialogStatus(dialog, failMessage, undefined, "fail");
  }
}

async function reparseSelectedPreviewEntries(
  dialog: DialogHelper,
  state: BatchImportState,
  method: ParseRetryMethod,
): Promise<void> {
  if (isBatchRunning()) {
    updateDialogStatus(
      dialog,
      getString("import-dialog-active-running", {
        args: {
          done: activeBatchState?.nextIndex ?? 0,
          total: activeBatchState?.entries.length ?? 0,
          failed: activeBatchState?.failed.length ?? 0,
        },
      }),
      undefined,
      "info",
    );
    return;
  }

  readPreviewTable(dialog, state);
  const targets = state.previews.filter(
    (preview) =>
      preview.selected &&
      preview.status !== "imported" &&
      preview.status !== "skipped",
  );
  if (targets.length === 0) {
    updatePreviewPanelStatus(
      dialog,
      getString("import-dialog-preview-reparse-none"),
      undefined,
      "fail",
    );
    updateDialogStatus(
      dialog,
      getString("import-dialog-preview-reparse-none"),
      undefined,
      "fail",
    );
    return;
  }

  const controller = createCompatibleAbortController();
  activeBatchControllers.set(dialog, controller);
  activeBatchController = controller;
  activeBatchState = state;
  setDialogBusy(dialog, true);
  renderPreviewTable(dialog, state);

  let ready = 0;
  let failed = 0;
  try {
    const startMessage = getString("import-dialog-preview-reparse-start", {
      args: {
        count: targets.length,
        method: getRepairMethodLabel(method),
      },
    });
    updatePreviewPanelStatus(dialog, startMessage, 0, "info");
    updateDialogStatus(dialog, startMessage, 0, "info");
    await yieldToUI();

    for (let targetIndex = 0; targetIndex < targets.length; targetIndex++) {
      if (state.cancelled || controller.signal.aborted) {
        finishTerminatedBatch(dialog, state);
        return;
      }

      const preview = state.previews[targets[targetIndex].index - 1];
      if (!preview) {
        continue;
      }
      const batchData = {
        batchIndex: targetIndex + 1,
        batchTotal: targets.length,
      };

      const itemStartMessage = getString("import-dialog-repair-start", {
        args: {
          index: preview.index,
          method: getRepairMethodLabel(method),
        },
      });
      updatePreviewPanelStatus(
        dialog,
        itemStartMessage,
        scaleBatchProgress(5, batchData),
        "info",
      );
      updateDialogStatus(
        dialog,
        itemStartMessage,
        scaleBatchProgress(5, batchData),
        "info",
      );
      await yieldToUI();

      try {
        let repaired: PreviewEntry;
        if (method === "manual") {
          repaired = createPreviewFromParsed(
            preview.parsed || createEmptyParsedCitation(),
            preview.entry,
            preview.index,
            preview.source,
            true,
          );
        } else {
          repaired = await parseTextToPreview(
            preview.entry,
            preview.index,
            (stage, data) => {
              reportProgressStage(dialog, stage, { ...data, ...batchData });
            },
            controller.signal,
            method,
          );
        }
        repaired.id = preview.id;
        repaired.itemId = preview.itemId;
        repaired.selected = repaired.status === "ready";
        state.previews[preview.index - 1] = repaired;
        state.entries[preview.index - 1] = repaired.entry;

        if (repaired.status === "ready") {
          ready++;
          const successMessage = getString("import-dialog-repair-success", {
            args: {
              index: preview.index,
              title:
                repaired.parsed?.title || getString("import-dialog-untitled"),
            },
          });
          updatePreviewPanelStatus(
            dialog,
            successMessage,
            scaleBatchProgress(100, batchData),
            "success",
          );
          updateDialogStatus(
            dialog,
            successMessage,
            scaleBatchProgress(100, batchData),
            "success",
          );
        } else {
          failed++;
          const failMessage = getString("import-dialog-repair-still-failed", {
            args: {
              index: preview.index,
              message:
                repaired.error ||
                formatQualityIssues(repaired.issues || []) ||
                repaired.warnings.join("; "),
            },
          });
          updatePreviewPanelStatus(
            dialog,
            failMessage,
            scaleBatchProgress(100, batchData),
            "fail",
          );
          updateDialogStatus(
            dialog,
            failMessage,
            scaleBatchProgress(100, batchData),
            "fail",
          );
        }
      } catch (error: any) {
        if (
          state.cancelled ||
          controller.signal.aborted ||
          isAbortError(error)
        ) {
          finishTerminatedBatch(dialog, state);
          return;
        }
        failed++;
        const msg = error.message || String(error);
        preview.status = "failed";
        preview.selected = false;
        preview.error = msg;
        preview.issues = [{ level: "error", message: msg }];
        preview.warnings = [msg];
        const failMessage = getString("import-dialog-repair-still-failed", {
          args: { index: preview.index, message: msg },
        });
        updatePreviewPanelStatus(
          dialog,
          failMessage,
          scaleBatchProgress(100, batchData),
          "fail",
        );
        updateDialogStatus(
          dialog,
          failMessage,
          scaleBatchProgress(100, batchData),
          "fail",
        );
      }

      refreshFailedEntriesFromPreviews(state);
      state.phase = "preview";
      savePersistentBatchState(state);
      renderPreviewTable(dialog, state);
      await yieldToUI();
    }

    refreshFailedEntriesFromPreviews(state);
    savePersistentBatchState(state);
    renderPreviewTable(dialog, state);
    const finishedMessage = getString(
      "import-dialog-preview-reparse-finished",
      {
        args: { ready, failed },
      },
    );
    updatePreviewPanelStatus(
      dialog,
      finishedMessage,
      100,
      failed === 0 ? "success" : ready > 0 ? "info" : "fail",
    );
    updateDialogStatus(
      dialog,
      finishedMessage,
      100,
      failed === 0 ? "success" : ready > 0 ? "info" : "fail",
    );
  } finally {
    if (activeBatchControllers.get(dialog) === controller) {
      activeBatchControllers.delete(dialog);
    }
    if (activeBatchController === controller) {
      activeBatchController = null;
      activeBatchState = null;
    }
    setDialogBusy(dialog, false);
  }
}

function refreshFailedEntriesFromPreviews(state: BatchImportState): void {
  state.failed = state.previews
    .filter((item) => item.status === "failed")
    .map((item) => ({
      entry: item.entry,
      index: item.index,
      message:
        item.error ||
        formatQualityIssues(item.issues || []) ||
        item.warnings.join("; "),
    }));
}

function fillTextAreaFromClipboard(dialog: DialogHelper): void {
  const textarea = getTextArea(dialog);
  if (!textarea) {
    return;
  }

  const text = readClipboardTextSafely();
  if (text.trim()) {
    textarea.value = text;
    updateDialogStatus(
      dialog,
      getString("import-dialog-status-prefilled"),
      0,
      "success",
    );
  } else {
    textarea.focus();
    updateDialogStatus(
      dialog,
      getString("import-dialog-status-paste-needed"),
      0,
      "info",
    );
  }
}

function clearTextArea(dialog: DialogHelper): void {
  if (isBatchRunning()) {
    updateDialogStatus(
      dialog,
      getString("import-dialog-active-running", {
        args: {
          done: activeBatchState?.nextIndex ?? 0,
          total: activeBatchState?.entries.length ?? 0,
          failed: activeBatchState?.failed.length ?? 0,
        },
      }),
      undefined,
      "info",
    );
    return;
  }

  const textarea = getTextArea(dialog);
  if (textarea) {
    textarea.value = "";
    textarea.focus();
  }
  batchImportStates.delete(dialog);
  clearPersistentBatchState();
  clearPreviewPanel(dialog);
  resetDialogLog(dialog);
  updateDialogStatus(
    dialog,
    getString("import-dialog-status-ready"),
    0,
    "info",
  );
}

async function startImport(dialog: DialogHelper): Promise<void> {
  if (isBatchRunning()) {
    updateDialogStatus(
      dialog,
      getString("import-dialog-active-running", {
        args: {
          done: activeBatchState?.nextIndex ?? 0,
          total: activeBatchState?.entries.length ?? 0,
          failed: activeBatchState?.failed.length ?? 0,
        },
      }),
      undefined,
      "info",
    );
    return;
  }

  const textarea = getTextArea(dialog);
  if (!textarea) {
    return;
  }

  const text = textarea.value.trim();
  resetDialogLog(dialog);

  if (!text) {
    textarea.focus();
    updateDialogStatus(dialog, getString("import-dialog-no-text"), 0, "fail");
    return;
  }

  const entries = splitImportEntries(text);
  updateDialogStatus(
    dialog,
    getString("import-dialog-batch-detected", {
      args: { count: entries.length },
    }),
    0,
    "info",
  );
  const state = createBatchState(entries);
  batchImportStates.set(dialog, state);
  savePersistentBatchState(state);
  await yieldToUI();
  updateDialogStatus(
    dialog,
    getString("import-dialog-persistent-saved", {
      args: { count: entries.length },
    }),
    0,
    "info",
  );
  updateDialogStatus(
    dialog,
    getString("import-dialog-parse-scheduled"),
    1,
    "info",
  );
  setDialogBusy(dialog, true);
  await yieldToUI();
  scheduleParsePreview(dialog, state, 0, false);
}

function scheduleParsePreview(
  dialog: DialogHelper,
  state: BatchImportState,
  startIndex: number,
  isRetry: boolean,
): void {
  setTimeout(() => {
    void runParsePreview(dialog, state, startIndex, isRetry).catch(
      (error: any) => {
        const message = error.message || String(error);
        updateDialogStatus(
          dialog,
          getString("import-dialog-parse-start-failed", {
            args: { message },
          }),
          100,
          "fail",
        );
        setDialogBusy(dialog, false);
        saveTaskReport(state);
      },
    );
  }, 0);
}

function yieldToUI(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function finishTerminatedBatch(
  dialog: DialogHelper,
  state: BatchImportState,
): void {
  state.cancelled = true;
  state.completed = false;
  saveTaskReport(state);
  notifyTaskTerminated(state);
  clearPersistentBatchState();
  batchImportStates.delete(dialog);
  updateDialogStatus(
    dialog,
    getString("import-dialog-terminate-complete"),
    undefined,
    "info",
  );
}

async function runParsePreview(
  dialog: DialogHelper,
  state: BatchImportState,
  startIndex: number,
  isRetry: boolean,
): Promise<void> {
  const controller = createCompatibleAbortController();
  activeBatchControllers.set(dialog, controller);
  activeBatchController = controller;
  activeBatchState = state;
  batchImportStates.set(dialog, state);
  state.phase = "parsing";
  setDialogBusy(dialog, true);
  clearPreviewPanel(dialog);
  try {
    updateDialogStatus(
      dialog,
      isRetry
        ? getString("import-dialog-retry-start", {
            args: { count: state.entries.length },
          })
        : getString("import-dialog-preview-start", {
            args: { count: state.entries.length },
          }),
      scaleBatchProgress(0, {
        batchIndex: Math.min(startIndex + 1, state.entries.length || 1),
        batchTotal: state.entries.length || 1,
      }),
      "info",
    );
    await yieldToUI();
    savePersistentBatchState(state);

    for (let i = startIndex; i < state.entries.length; i++) {
      if (state.cancelled || controller.signal.aborted) {
        finishTerminatedBatch(dialog, state);
        return;
      }

      state.nextIndex = i;
      savePersistentBatchState(state);
      const batchData = { batchIndex: i + 1, batchTotal: state.entries.length };
      updateDialogStatus(
        dialog,
        getString("import-dialog-preview-item-start", {
          args: {
            index: i + 1,
            total: state.entries.length,
          },
        }),
        scaleBatchProgress(1, batchData),
        "info",
      );
      await yieldToUI();

      try {
        const preview = await parseTextToPreview(
          state.entries[i],
          i + 1,
          (stage, data) => {
            reportProgressStage(dialog, stage, { ...data, ...batchData });
          },
          controller.signal,
        );
        state.previews[i] = preview;
        state.nextIndex = i + 1;
        savePersistentBatchState(state);
        updateDialogStatus(
          dialog,
          getString("import-dialog-preview-item-success", {
            args: {
              index: i + 1,
              total: state.entries.length,
              title:
                preview.parsed?.title || getString("import-dialog-untitled"),
              confidence: getConfidenceLabel(preview.confidence),
            },
          }),
          scaleBatchProgress(100, batchData),
          preview.confidence === "low" ? "info" : "success",
        );
      } catch (error: any) {
        if (
          state.cancelled ||
          controller.signal.aborted ||
          isAbortError(error)
        ) {
          finishTerminatedBatch(dialog, state);
          return;
        }

        const msg = error.message || String(error);
        const preview = createFailedPreview(state.entries[i], i + 1, msg);
        state.previews[i] = preview;
        state.failed.push({
          entry: state.entries[i],
          index: i + 1,
          message: msg,
        });
        state.nextIndex = i + 1;
        savePersistentBatchState(state);
        updateDialogStatus(
          dialog,
          getString("import-dialog-preview-item-error", {
            args: {
              index: i + 1,
              total: state.entries.length,
              message: msg,
            },
          }),
          scaleBatchProgress(100, batchData),
          "fail",
        );
      }
    }

    state.phase = "preview";
    state.completed = false;
    savePersistentBatchState(state);
    renderPreviewTable(dialog, state);
    const ready = state.previews.filter(
      (preview) => preview.status === "ready",
    ).length;
    const failed = state.previews.filter(
      (preview) => preview.status === "failed",
    ).length;
    updateDialogStatus(
      dialog,
      getString("import-dialog-preview-ready", {
        args: {
          total: state.entries.length,
          ready,
          failed,
        },
      }),
      100,
      failed === 0 ? "success" : ready > 0 ? "info" : "fail",
    );
    notifyTaskFinished(
      state,
      getString("task-notification-preview-ready", {
        args: { total: state.entries.length, ready, failed },
      }),
      failed === 0 ? "success" : ready > 0 ? "info" : "fail",
    );
  } catch (error: any) {
    if (state.cancelled || controller.signal.aborted || isAbortError(error)) {
      finishTerminatedBatch(dialog, state);
      return;
    }

    const msg = error.message || String(error);
    const isApiNotConfigured =
      msg.includes("LLM API not configured") ||
      msg.includes("API not configured");
    updateDialogStatus(
      dialog,
      isApiNotConfigured
        ? getString("import-need-config")
        : getString("import-dialog-error", { args: { message: msg } }),
      100,
      "fail",
    );
    saveTaskReport(state);
    notifyTaskFinished(
      state,
      isApiNotConfigured
        ? getString("import-need-config")
        : getString("import-dialog-error", { args: { message: msg } }),
      "fail",
    );
  } finally {
    if (activeBatchControllers.get(dialog) === controller) {
      activeBatchControllers.delete(dialog);
    }
    if (activeBatchController === controller) {
      activeBatchController = null;
      activeBatchState = null;
    }
    setDialogBusy(dialog, false);
  }
}

async function runPreviewImport(
  dialog: DialogHelper,
  state: BatchImportState,
  startIndex: number,
): Promise<void> {
  const controller = createCompatibleAbortController();
  activeBatchControllers.set(dialog, controller);
  activeBatchController = controller;
  activeBatchState = state;
  batchImportStates.set(dialog, state);
  state.phase = "importing";
  state.importIndex = startIndex;
  setDialogBusy(dialog, true);
  try {
    savePersistentBatchState(state);
    const importable = state.previews.filter(
      (preview) =>
        preview.selected && preview.status === "ready" && preview.parsed,
    );
    if (importable.length === 0) {
      updateDialogStatus(
        dialog,
        getString("import-dialog-confirm-none"),
        undefined,
        "fail",
      );
      state.phase = "preview";
      savePersistentBatchState(state);
      return;
    }

    updateDialogStatus(
      dialog,
      getString("import-dialog-confirm-start", {
        args: { count: importable.length },
      }),
      scaleBatchProgress(0, {
        batchIndex: Math.min(startIndex + 1, state.entries.length || 1),
        batchTotal: state.entries.length || 1,
      }),
      "info",
    );

    for (let i = startIndex; i < state.previews.length; i++) {
      if (state.cancelled || controller.signal.aborted) {
        finishTerminatedBatch(dialog, state);
        return;
      }

      state.importIndex = i;
      const preview = state.previews[i];
      const batchData = { batchIndex: i + 1, batchTotal: state.entries.length };
      if (!preview?.selected || preview.status !== "ready" || !preview.parsed) {
        state.skipped++;
        state.importIndex = i + 1;
        savePersistentBatchState(state);
        continue;
      }

      updateDialogStatus(
        dialog,
        getString("import-dialog-batch-item-start", {
          args: { index: i + 1, total: state.entries.length },
        }),
        scaleBatchProgress(5, batchData),
        "info",
      );

      try {
        const itemId = await createItemFromParsedData(
          preview.parsed,
          (stage, data) => {
            reportProgressStage(dialog, stage, { ...data, ...batchData });
          },
        );
        const item = Zotero.Items.get(itemId);
        const title =
          (item.getField("title") as string) ||
          preview.parsed.title ||
          getString("import-dialog-untitled");
        preview.status = "imported";
        preview.itemId = itemId;
        state.success++;
        state.importIndex = i + 1;
        savePersistentBatchState(state);
        updateDialogStatus(
          dialog,
          getString("import-dialog-batch-item-success", {
            args: {
              index: i + 1,
              total: state.entries.length,
              title,
            },
          }),
          scaleBatchProgress(100, batchData),
          "success",
        );
      } catch (error: any) {
        if (
          state.cancelled ||
          controller.signal.aborted ||
          isAbortError(error)
        ) {
          finishTerminatedBatch(dialog, state);
          return;
        }

        const msg = error.message || String(error);
        preview.status = "failed";
        preview.error = msg;
        state.failed.push({
          entry: preview.entry,
          index: preview.index,
          message: msg,
        });
        state.importIndex = i + 1;
        savePersistentBatchState(state);
        updateDialogStatus(
          dialog,
          getString("import-dialog-batch-item-error", {
            args: {
              index: i + 1,
              total: state.entries.length,
              message: msg,
            },
          }),
          scaleBatchProgress(100, batchData),
          "fail",
        );
      }
    }

    state.phase = "completed";
    state.completed = true;
    state.nextIndex = state.entries.length;
    state.importIndex = state.previews.length;
    const failed = state.failed.length;
    saveTaskHistory(state);
    if (failed > 0) {
      savePersistentBatchState(state);
    } else {
      clearPersistentBatchState();
    }
    renderPreviewTable(dialog, state);

    updateDialogStatus(
      dialog,
      getString("import-dialog-batch-finished", {
        args: { success: state.success, failed, total: state.entries.length },
      }),
      100,
      failed === 0 ? "success" : state.success > 0 ? "info" : "fail",
    );
    notifyTaskFinished(
      state,
      getString("task-notification-completed", {
        args: { success: state.success, failed, total: state.entries.length },
      }),
      failed === 0 ? "success" : state.success > 0 ? "info" : "fail",
    );
    if (failed > 0) {
      updateDialogStatus(
        dialog,
        getString("import-dialog-retry-hint", { args: { count: failed } }),
        undefined,
        "info",
      );
      updateDialogStatus(
        dialog,
        getString("import-dialog-persistent-retained", {
          args: { failed },
        }),
        undefined,
        "info",
      );
    } else {
      updateDialogStatus(
        dialog,
        getString("import-dialog-persistent-cleared"),
        undefined,
        "success",
      );
    }
  } catch (error: any) {
    if (state.cancelled || controller.signal.aborted || isAbortError(error)) {
      finishTerminatedBatch(dialog, state);
      return;
    }

    const msg = error.message || String(error);
    updateDialogStatus(
      dialog,
      getString("import-dialog-error", { args: { message: msg } }),
      100,
      "fail",
    );
    saveTaskReport(state);
    notifyTaskFinished(
      state,
      getString("import-dialog-error", { args: { message: msg } }),
      "fail",
    );
  } finally {
    if (activeBatchControllers.get(dialog) === controller) {
      activeBatchControllers.delete(dialog);
    }
    if (activeBatchController === controller) {
      activeBatchController = null;
      activeBatchState = null;
    }
    setDialogBusy(dialog, false);
  }
}

async function resumeBatchImport(dialog: DialogHelper): Promise<void> {
  if (isBatchRunning()) {
    updateDialogStatus(
      dialog,
      getString("import-dialog-active-running", {
        args: {
          done: activeBatchState?.nextIndex ?? 0,
          total: activeBatchState?.entries.length ?? 0,
          failed: activeBatchState?.failed.length ?? 0,
        },
      }),
      undefined,
      "info",
    );
    return;
  }

  const state = batchImportStates.get(dialog) ?? loadPersistentBatchState();
  if (!state || state.cancelled || state.entries.length === 0) {
    updateDialogStatus(
      dialog,
      getString("import-dialog-resume-none"),
      undefined,
      "fail",
    );
    return;
  }
  batchImportStates.set(dialog, state);

  if (state.phase === "preview") {
    renderPreviewTable(dialog, state);
    updateDialogStatus(
      dialog,
      getString("import-dialog-preview-resume-ready"),
      100,
      "info",
    );
    return;
  }

  if (state.phase === "importing") {
    updateDialogStatus(
      dialog,
      getString("import-dialog-import-resume-start", {
        args: {
          index: state.importIndex + 1,
          total: state.entries.length,
        },
      }),
      scaleBatchProgress(0, {
        batchIndex: state.importIndex + 1,
        batchTotal: state.entries.length,
      }),
      "info",
    );
    await runPreviewImport(dialog, state, state.importIndex);
    return;
  }

  if (state.nextIndex >= state.entries.length) {
    updateDialogStatus(
      dialog,
      getString("import-dialog-resume-complete"),
      undefined,
      "info",
    );
    return;
  }

  updateDialogStatus(
    dialog,
    getString("import-dialog-resume-start", {
      args: {
        index: state.nextIndex + 1,
        total: state.entries.length,
      },
    }),
    scaleBatchProgress(0, {
      batchIndex: state.nextIndex + 1,
      batchTotal: state.entries.length,
    }),
    "info",
  );
  await runParsePreview(dialog, state, state.nextIndex, false);
}

async function retryFailedEntries(dialog: DialogHelper): Promise<void> {
  if (isBatchRunning()) {
    updateDialogStatus(
      dialog,
      getString("import-dialog-active-running", {
        args: {
          done: activeBatchState?.nextIndex ?? 0,
          total: activeBatchState?.entries.length ?? 0,
          failed: activeBatchState?.failed.length ?? 0,
        },
      }),
      undefined,
      "info",
    );
    return;
  }

  const state = batchImportStates.get(dialog) ?? loadPersistentBatchState();
  if (state && !state.cancelled) {
    batchImportStates.set(dialog, state);
  }
  const failedEntries = state?.failed || [];
  if (failedEntries.length === 0) {
    updateDialogStatus(
      dialog,
      getString("import-dialog-retry-none"),
      undefined,
      "fail",
    );
    return;
  }

  const retryState = createBatchState(
    failedEntries.map((failure) => failure.entry),
  );
  batchImportStates.set(dialog, retryState);
  savePersistentBatchState(retryState);
  updateDialogStatus(
    dialog,
    getString("import-dialog-retry-failed-detail", {
      args: {
        count: failedEntries.length,
        details: failedEntries
          .map((failure) => `#${failure.index}: ${failure.message}`)
          .join("\n"),
      },
    }),
    undefined,
    "info",
  );
  await runParsePreview(dialog, retryState, 0, true);
}

async function confirmPreviewImport(dialog: DialogHelper): Promise<void> {
  if (isBatchRunning()) {
    updateDialogStatus(
      dialog,
      getString("import-dialog-active-running", {
        args: {
          done: activeBatchState?.nextIndex ?? 0,
          total: activeBatchState?.entries.length ?? 0,
          failed: activeBatchState?.failed.length ?? 0,
        },
      }),
      undefined,
      "info",
    );
    return;
  }

  const state = batchImportStates.get(dialog) ?? loadPersistentBatchState();
  if (!state || state.previews.length === 0) {
    updateDialogStatus(
      dialog,
      getString("import-dialog-preview-none"),
      undefined,
      "fail",
    );
    return;
  }

  readPreviewTable(dialog, state);
  if (state.phase === "preview") {
    state.success = 0;
    state.skipped = 0;
    state.importIndex = 0;
    state.failed = state.previews
      .filter((preview) => preview.status === "failed")
      .map((preview) => ({
        entry: preview.entry,
        index: preview.index,
        message:
          preview.error ||
          formatQualityIssues(preview.issues || []) ||
          preview.warnings.join("; "),
      }));
  }
  savePersistentBatchState(state);
  const selected = state.previews.filter(
    (preview) =>
      preview.selected && preview.status === "ready" && preview.parsed,
  );
  if (selected.length === 0) {
    renderPreviewTable(dialog, state);
    updateDialogStatus(
      dialog,
      getString("import-dialog-confirm-none"),
      undefined,
      "fail",
    );
    return;
  }

  renderPreviewTable(dialog, state);
  await runPreviewImport(dialog, state, state.importIndex || 0);
}

function terminateBatchImport(dialog: DialogHelper): void {
  const state =
    batchImportStates.get(dialog) ??
    activeBatchState ??
    loadPersistentBatchState();
  const controller =
    activeBatchControllers.get(dialog) ?? activeBatchController;

  if (!state && !controller) {
    updateDialogStatus(
      dialog,
      getString("import-dialog-terminate-none"),
      undefined,
      "fail",
    );
    return;
  }

  if (state) {
    state.cancelled = true;
    state.completed = false;
    saveTaskReport(state);
    notifyTaskTerminated(state);
  }
  clearPersistentBatchState();
  batchImportStates.delete(dialog);
  if (!controller) {
    activeBatchState = null;
    activeBatchController = null;
  }

  if (controller && !controller.signal.aborted) {
    controller.abort();
  }

  updateDialogStatus(
    dialog,
    controller
      ? getString("import-dialog-terminate-requested")
      : getString("import-dialog-terminate-complete"),
    undefined,
    "info",
  );
}

function splitImportEntries(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) {
    return [];
  }

  const bibtexEntries = splitBibTeXEntries(trimmed);
  if (bibtexEntries.length > 1) {
    return bibtexEntries;
  }

  const doiEntries = splitDOIList(trimmed);
  if (doiEntries.length > 1) {
    return doiEntries;
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length > 1 && lines.every(isDOIOrURLLine)) {
    return lines.map(normalizeDOIOrURLLine);
  }

  const blankLineChunks = trimmed
    .split(/\r?\n\s*\r?\n+/)
    .map((chunk) => chunk.trim())
    .filter(Boolean);
  if (blankLineChunks.length > 1) {
    return blankLineChunks;
  }

  if (shouldSplitCitationLines(lines)) {
    return lines;
  }

  return [trimmed];
}

function splitBibTeXEntries(text: string): string[] {
  const entries: string[] = [];
  const startPattern = /@\w+\s*[{(]/g;
  let match: RegExpExecArray | null;

  while ((match = startPattern.exec(text))) {
    const start = match.index;
    const openIndex = text.indexOf(match[0].trim().slice(-1), start);
    const openChar = text[openIndex];
    const closeChar = openChar === "{" ? "}" : ")";
    let depth = 0;
    let inQuote = false;
    let escaped = false;

    for (let i = openIndex; i < text.length; i++) {
      const char = text[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (char === '"') {
        inQuote = !inQuote;
        continue;
      }
      if (inQuote) {
        continue;
      }
      if (char === openChar) {
        depth++;
      } else if (char === closeChar) {
        depth--;
        if (depth === 0) {
          entries.push(text.slice(start, i + 1).trim());
          startPattern.lastIndex = i + 1;
          break;
        }
      }
    }
  }

  return entries;
}

function splitDOIList(text: string): string[] {
  const matches = Array.from(text.matchAll(DOI_PATTERN_GLOBAL)).map(
    (match) => match[0],
  );
  if (matches.length <= 1) {
    return [];
  }

  const remainder = text
    .replace(DOI_PATTERN_GLOBAL, "")
    .replace(/\bdoi\s*:?\s*/gi, "")
    .replace(/[\s,;|，；、]+/g, "");

  return remainder ? [] : matches;
}

function isDOIOrURLLine(line: string): boolean {
  return (
    detectType(normalizeDOIOrURLLine(line)) === "doi" ||
    detectType(line) === "url"
  );
}

function normalizeDOIOrURLLine(line: string): string {
  const doi = extractDOI(line);
  if (doi) {
    return doi;
  }
  return line.trim();
}

function shouldSplitCitationLines(lines: string[]): boolean {
  if (lines.length <= 1) {
    return false;
  }

  if (lines.every((line) => /^\s*(\[\d+\]|\d+[\.)]|[•\-])\s+/.test(line))) {
    return true;
  }

  if (
    lines.length >= 3 &&
    lines.every((line) => line.length >= 35 && /(19|20)\d{2}/.test(line))
  ) {
    return true;
  }

  return false;
}

function formatParsedCitationAsEntry(parsed: ParsedCitation): string {
  return [
    parsed.title || getString("import-dialog-untitled"),
    serializeAuthors(parsed),
    parsed.date,
    parsed.publicationTitle,
    parsed.doi ? `DOI: ${parsed.doi}` : "",
  ]
    .filter(Boolean)
    .join(" | ");
}

function createPreviewFromParsed(
  parsed: ParsedCitation,
  entry: string,
  index: number,
  source: PreviewEntry["source"],
  selected?: boolean,
): PreviewEntry {
  const issues = validateParsedCitation(parsed);
  const confidence = getPreviewConfidence(parsed, source, issues);
  const hasBlockingIssue = hasQualityIssue(issues, "error");
  return {
    id: `preview-${index}-${Date.now()}`,
    entry,
    index,
    selected: selected ?? !hasBlockingIssue,
    status: hasBlockingIssue ? "failed" : "ready",
    source,
    confidence,
    warnings: issues.map((issue) => issue.message),
    issues,
    parsed,
    error: hasBlockingIssue ? getBlockingIssueMessage(issues) : undefined,
  };
}

function createFailedPreview(
  entry: string,
  index: number,
  message: string,
): PreviewEntry {
  return {
    id: `preview-${index}-${Date.now()}`,
    entry,
    index,
    selected: false,
    status: "failed",
    source: "unknown",
    confidence: "low",
    warnings: [message],
    issues: [{ level: "error", message }],
    parsed: createEmptyParsedCitation(),
    error: message,
  };
}

async function parseTextToPreview(
  text: string,
  index: number,
  onProgress: ImportProgressHandler,
  signal?: AbortSignal,
  method: ParseRetryMethod = "auto",
): Promise<PreviewEntry> {
  onProgress("input-validate");

  const type = detectType(text);
  onProgress("content-detected", {
    type: method === "auto" ? getTypeLabel(type) : getRepairMethodLabel(method),
  });

  const doi = extractDOI(text);
  let parsed: ParsedCitation | null = null;
  let source: PreviewEntry["source"] = "unknown";

  if (method === "doi") {
    if (!doi) {
      throw new Error(getString("import-dialog-repair-no-doi"));
    }
    const resolved = await resolveMetadataFromText(
      doi,
      null,
      onProgress,
      signal,
      { useLLMFallback: false },
    );
    if (!resolved) {
      throw new Error("No DOI metadata found");
    }
    parsed = resolved.parsed;
    source = resolved.source;
  } else if (method === "bibtex") {
    onProgress("bibtex-parse");
    parsed = parseBibTeXEntry(text);
    if (!parsed) {
      throw new Error("Failed to parse BibTeX");
    }
    source = "bibtex";
    const resolved = await resolveMetadataFromText(
      text,
      parsed,
      onProgress,
      signal,
      { useLLMFallback: false },
    );
    if (resolved) {
      parsed = resolved.parsed;
      source = resolved.source;
    }
  } else if (method === "llm") {
    parsed = await parseCitation(text, onProgress, signal);
    if (!parsed) {
      throw new Error("LLM parsing returned no data");
    }
    source = "llm";
    const resolved = await resolveMetadataFromText(
      text,
      parsed,
      onProgress,
      signal,
      { useLLMFallback: false },
    );
    if (resolved) {
      parsed = resolved.parsed;
      source = resolved.source;
    }
  } else if (doi) {
    if (type === "url") {
      onProgress("url-prepare");
      onProgress("url-doi-detected", { doi });
    }
    const resolved = await resolveMetadataFromText(
      text,
      null,
      onProgress,
      signal,
      { useLLMFallback: false },
    );
    if (!resolved) {
      throw new Error("No DOI metadata found");
    }
    parsed = resolved.parsed;
    source =
      type === "url" && resolved.source === "doi" ? "url-doi" : resolved.source;
  } else if (type === "bibtex") {
    onProgress("bibtex-parse");
    parsed = parseBibTeXEntry(text);
    if (!parsed) {
      throw new Error("Failed to parse BibTeX");
    }
    source = "bibtex";
    const resolved = await resolveMetadataFromText(
      text,
      parsed,
      onProgress,
      signal,
      { useLLMFallback: false },
    );
    if (resolved) {
      parsed = resolved.parsed;
      source = resolved.source;
    }
  } else {
    if (type === "url") {
      onProgress("url-prepare");
    }
    const resolved = await resolveMetadataFromText(
      text,
      null,
      onProgress,
      signal,
      { useLLMFallback: true },
    );
    if (!resolved) {
      throw new Error("Metadata parsing returned no data");
    }
    parsed = resolved.parsed;
    source = resolved.source;
  }

  const issues = validateParsedCitation(parsed);
  const confidence = getPreviewConfidence(parsed, source, issues);
  const hasBlockingIssue = hasQualityIssue(issues, "error");
  return {
    id: `preview-${index}-${Date.now()}`,
    entry: text,
    index,
    selected: !hasBlockingIssue,
    status: hasBlockingIssue ? "failed" : "ready",
    source,
    confidence,
    warnings: issues.map((issue) => issue.message),
    issues,
    parsed,
    error: hasBlockingIssue ? getBlockingIssueMessage(issues) : undefined,
  };
}

function mergeParsedCitation(
  preferred: ParsedCitation,
  fallback: ParsedCitation,
): ParsedCitation {
  const merged: ParsedCitation = { ...preferred };
  for (const key of [
    "itemType",
    "title",
    "date",
    "publicationTitle",
    "volume",
    "issue",
    "pages",
    "doi",
    "url",
    "abstractNote",
    "publisher",
    "place",
  ] as Array<keyof ParsedCitation>) {
    if (key === "authors" || key === "extra") {
      continue;
    }
    if (!String(merged[key] || "").trim() && fallback[key]) {
      (merged as any)[key] = fallback[key];
    }
  }
  if (merged.authors.length === 0 && fallback.authors.length > 0) {
    merged.authors = fallback.authors;
  }
  merged.extra = [merged.extra, fallback.extra]
    .filter(Boolean)
    .filter((value, idx, arr) => arr.indexOf(value) === idx)
    .join("\n");
  return merged;
}

function reportProgressStage(
  dialog: DialogHelper,
  stage: string,
  data?: Record<string, unknown>,
): void {
  const value = (key: string, fallback = "") => String(data?.[key] ?? fallback);
  const formatMessage = (message: string) => formatBatchMessage(message, data);
  const progress = (value: number) => scaleBatchProgress(value, data);

  switch (stage) {
    case "input-validate":
      updateDialogStatus(
        dialog,
        formatMessage(getString("import-dialog-step-validate")),
        progress(5),
      );
      break;
    case "content-detected":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-detected", {
            args: { type: value("type") },
          }),
        ),
        progress(12),
      );
      break;
    case "url-prepare":
      updateDialogStatus(
        dialog,
        formatMessage(getString("import-dialog-step-url")),
        progress(18),
      );
      break;
    case "url-doi-detected":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-url-doi", {
            args: { doi: value("doi") },
          }),
        ),
        progress(22),
      );
      break;
    case "doi-request":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-doi-request", {
            args: { doi: value("doi") },
          }),
        ),
        progress(35),
      );
      break;
    case "doi-response":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-doi-response", {
            args: { status: value("status") },
          }),
        ),
        progress(58),
      );
      break;
    case "doi-read-response":
      updateDialogStatus(
        dialog,
        formatMessage(getString("import-dialog-step-doi-parse")),
        progress(66),
      );
      break;
    case "bibtex-parse":
      updateDialogStatus(
        dialog,
        formatMessage(getString("import-dialog-step-bibtex-parse")),
        progress(35),
      );
      break;
    case "llm-config":
      updateDialogStatus(
        dialog,
        formatMessage(getString("import-dialog-step-llm-config")),
        progress(25),
      );
      break;
    case "llm-request":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-llm-request", {
            args: { model: value("model") },
          }),
        ),
        progress(42),
      );
      break;
    case "llm-response":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-llm-response", {
            args: { status: value("status") },
          }),
        ),
        progress(65),
      );
      break;
    case "llm-read-response":
      updateDialogStatus(
        dialog,
        formatMessage(getString("import-dialog-step-llm-read-response")),
        progress(72),
      );
      break;
    case "llm-parse-json":
      updateDialogStatus(
        dialog,
        formatMessage(getString("import-dialog-step-llm-parse")),
        progress(78),
      );
      break;
    case "metadata-identifier-detected":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-identifier-detected", {
            args: {
              type: value("type"),
              value: value("value"),
            },
          }),
        ),
        progress(18),
      );
      break;
    case "metadata-source-query":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-metadata-source-query", {
            args: { source: value("source") },
          }),
        ),
        progress(35),
      );
      break;
    case "doi-timeout":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-doi-timeout", {
            args: { message: value("message") },
          }),
        ),
        undefined,
        "fail",
      );
      break;
    case "metadata-source-hit":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-metadata-source-hit", {
            args: { source: value("source") },
          }),
        ),
        progress(55),
        "success",
      );
      break;
    case "metadata-source-miss":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-metadata-source-miss", {
            args: {
              source: value("source"),
              message: value("message"),
            },
          }),
        ),
        undefined,
        "info",
      );
      break;
    case "metadata-source-timeout":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-metadata-source-timeout", {
            args: {
              source: value("source"),
              message: value("message"),
            },
          }),
        ),
        undefined,
        "fail",
      );
      break;
    case "metadata-source-error":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-metadata-source-error", {
            args: {
              source: value("source"),
              message: value("message"),
            },
          }),
        ),
        undefined,
        "fail",
      );
      break;
    case "metadata-source-rate-limited":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-metadata-source-rate-limited", {
            args: {
              source: value("source"),
              message: value("message"),
            },
          }),
        ),
        undefined,
        "info",
      );
      break;
    case "metadata-llm-fallback":
      updateDialogStatus(
        dialog,
        formatMessage(getString("import-dialog-step-metadata-llm-fallback")),
        progress(60),
      );
      break;
    case "item-create":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-create-item", {
            args: { itemType: value("itemType") },
          }),
        ),
        progress(84),
      );
      break;
    case "item-field-skipped":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-field-skipped", {
            args: {
              field: value("field"),
              message: value("message"),
            },
          }),
        ),
        undefined,
        "fail",
      );
      break;
    case "item-save":
      updateDialogStatus(
        dialog,
        formatMessage(getString("import-dialog-step-save-item")),
        progress(90),
      );
      break;
    case "item-add-collection":
      updateDialogStatus(
        dialog,
        formatMessage(
          getString("import-dialog-step-add-collection", {
            args: { collection: value("collection") },
          }),
        ),
        progress(94),
      );
      break;
    case "item-saved":
      updateDialogStatus(
        dialog,
        formatMessage(getString("import-dialog-step-item-saved")),
        progress(98),
      );
      break;
    default:
      break;
  }
}

function scaleBatchProgress(
  progress: number,
  data?: Record<string, unknown>,
): number {
  const index = Number(data?.batchIndex || 1);
  const total = Number(data?.batchTotal || 1);
  if (!Number.isFinite(index) || !Number.isFinite(total) || total <= 1) {
    return progress;
  }
  return Math.max(0, Math.min(100, ((index - 1) * 100 + progress) / total));
}

function formatBatchMessage(
  message: string,
  data?: Record<string, unknown>,
): string {
  const index = Number(data?.batchIndex || 1);
  const total = Number(data?.batchTotal || 1);
  if (!Number.isFinite(index) || !Number.isFinite(total) || total <= 1) {
    return message;
  }
  return getString("import-dialog-batch-prefix", {
    args: { index, total, message },
  });
}

function getTypeLabel(type: ReturnType<typeof detectType>): string {
  switch (type) {
    case "doi":
      return getString("import-dialog-type-doi");
    case "url":
      return getString("import-dialog-type-url");
    case "bibtex":
      return getString("import-dialog-type-bibtex");
    default:
      return getString("import-dialog-type-text");
  }
}
