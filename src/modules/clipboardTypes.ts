import type { ParsedCitation } from "./itemCreator";

export type DialogMessageType = "info" | "success" | "fail";
export type TaskLogLevel = "info" | "success" | "error";
export type ReportCopySection = "log" | "failed" | "success" | "retryable";
export type ReportExportFormat = "json" | "csv";

export interface BatchImportFailure {
  entry: string;
  index: number;
  message: string;
}

export interface TaskLogEntry {
  timestamp: string;
  level: TaskLogLevel;
  message: string;
}

export type BatchPhase = "parsing" | "preview" | "importing" | "completed";
export type QualityIssueLevel = "error" | "warning" | "info";
export type ParseRetryMethod = "auto" | "doi" | "bibtex" | "llm" | "manual";
export type PreviewStatusFilter =
  | "all"
  | "ready"
  | "failed"
  | "imported"
  | "skipped";
export type PreviewSortMode = "index" | "year-desc" | "year-asc" | "title-asc";

export interface QualityIssue {
  level: QualityIssueLevel;
  message: string;
}

export interface PreviewEntry {
  id: string;
  entry: string;
  index: number;
  selected: boolean;
  status: "ready" | "failed" | "imported" | "skipped";
  source:
    | "doi"
    | "bibtex"
    | "llm"
    | "llm+doi"
    | "url-doi"
    | "crossref"
    | "semantic-scholar"
    | "openalex"
    | "multi-source"
    | "unknown";
  confidence: "high" | "medium" | "low";
  warnings: string[];
  issues?: QualityIssue[];
  parsed?: ParsedCitation;
  error?: string;
  itemId?: number;
}

export interface TaskHistoryEntry {
  id: string;
  createdAt: string;
  updatedAt: string;
  total: number;
  success: number;
  failed: number;
  phase: BatchPhase;
}

export interface TaskReportItem {
  index: number;
  status: PreviewEntry["status"] | "pending";
  selected: boolean;
  retryable: boolean;
  source: PreviewEntry["source"] | "unknown";
  confidence: PreviewEntry["confidence"] | "low";
  title: string;
  authors: string;
  year: string;
  publication: string;
  pages: string;
  doi: string;
  itemType: string;
  itemId?: number;
  error: string;
  warnings: string[];
  issues: QualityIssue[];
  originalEntry: string;
}

export interface TaskReport {
  id: string;
  phase: BatchPhase;
  createdAt: string;
  updatedAt: string;
  total: number;
  parsed: number;
  imported: number;
  skipped: number;
  failed: number;
  cancelled: boolean;
  completed: boolean;
  progress: number;
  logs: TaskLogEntry[];
  items: TaskReportItem[];
}

export interface BatchImportState {
  id: string;
  entries: string[];
  nextIndex: number;
  importIndex: number;
  success: number;
  skipped: number;
  failed: BatchImportFailure[];
  previews: PreviewEntry[];
  phase: BatchPhase;
  cancelled: boolean;
  completed: boolean;
  createdAt: string;
  updatedAt: string;
  logs?: TaskLogEntry[];
}

export interface PreviewTableViewState {
  hideFailed: boolean;
  statusFilter: PreviewStatusFilter;
  search: string;
  sort: PreviewSortMode;
}

export interface ImportTaskStatusSummary {
  status: "idle" | "running" | "preview" | "failed" | "completed";
  tooltip: string;
  progress: number;
  total: number;
  done: number;
  failed: number;
}
