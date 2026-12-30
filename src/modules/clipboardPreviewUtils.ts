import type { ParsedCitation } from "./itemCreator";
import type {
  BatchImportState,
  ParseRetryMethod,
  PreviewEntry,
  QualityIssue,
  QualityIssueLevel,
} from "./clipboardTypes";
import { getString } from "../utils/locale";

export function createEmptyParsedCitation(): ParsedCitation {
  return {
    itemType: "journalArticle",
    title: "",
    authors: [],
    date: "",
    publicationTitle: "",
    volume: "",
    issue: "",
    pages: "",
    doi: "",
    url: "",
    abstractNote: "",
    publisher: "",
    place: "",
    extra: "",
  };
}

export function validateParsedCitation(parsed: ParsedCitation): QualityIssue[] {
  const issues: QualityIssue[] = [];
  const title = parsed.title?.trim() || "";
  const authors = parsed.authors || [];
  const date = parsed.date?.trim() || "";
  const doi = parsed.doi?.trim() || "";
  const pages = parsed.pages?.trim() || "";
  const publicationTitle = parsed.publicationTitle?.trim() || "";
  const itemType = parsed.itemType?.trim() || "";

  if (!title) {
    issues.push({
      level: "error",
      message: getString("import-dialog-preview-missing-title"),
    });
  } else if (title.length < 8) {
    issues.push({
      level: "warning",
      message: getString("import-dialog-preview-title-too-short"),
    });
  }

  if (authors.length === 0) {
    issues.push({
      level: "warning",
      message: getString("import-dialog-preview-missing-authors"),
    });
  } else if (authors.length > 20) {
    issues.push({
      level: "warning",
      message: getString("import-dialog-preview-author-count-abnormal", {
        args: { count: authors.length },
      }),
    });
  }

  if (!date) {
    issues.push({
      level: "warning",
      message: getString("import-dialog-preview-missing-year"),
    });
  } else {
    const year = extractYear(date);
    const currentYear = new Date().getFullYear();
    if (year === null) {
      issues.push({
        level: "warning",
        message: getString("import-dialog-preview-year-unrecognized"),
      });
    } else if (year > currentYear) {
      issues.push({
        level: "warning",
        message: getString("import-dialog-preview-year-future", {
          args: { year, current: currentYear },
        }),
      });
    } else if (year < 1900) {
      issues.push({
        level: "info",
        message: getString("import-dialog-preview-year-old", {
          args: { year },
        }),
      });
    }
  }

  if (!doi) {
    issues.push({
      level: "info",
      message: getString("import-dialog-preview-missing-doi"),
    });
  } else if (!isValidDOI(doi)) {
    issues.push({
      level: "error",
      message: getString("import-dialog-preview-doi-invalid"),
    });
  }

  if (pages && !isLikelyPageRange(pages)) {
    issues.push({
      level: "warning",
      message: getString("import-dialog-preview-pages-abnormal"),
    });
  }

  if (
    ["journalArticle", "conferencePaper"].includes(itemType) &&
    !publicationTitle
  ) {
    issues.push({
      level: "warning",
      message: getString("import-dialog-preview-missing-publication"),
    });
  }

  if (itemType === "journalArticle" && isConferenceLike(parsed)) {
    issues.push({
      level: "warning",
      message: getString("import-dialog-preview-type-suspicious"),
    });
  }

  return issues;
}

export function getPreviewConfidence(
  parsed: ParsedCitation,
  source: PreviewEntry["source"],
  issues: QualityIssue[],
): PreviewEntry["confidence"] {
  if (hasQualityIssue(issues, "error")) {
    return "low";
  }
  const warningCount = issues.filter(
    (issue) => issue.level === "warning",
  ).length;
  if (
    warningCount === 0 &&
    (source === "doi" ||
      source === "crossref" ||
      source === "openalex" ||
      source === "multi-source" ||
      (source === "semantic-scholar" && Boolean(parsed.doi?.trim())))
  ) {
    return "high";
  }
  if (
    parsed.title &&
    parsed.authors.length > 0 &&
    parsed.date &&
    warningCount <= 1
  ) {
    return "medium";
  }
  return "low";
}

export function normalizePreviewQuality(state: BatchImportState): void {
  for (const preview of state.previews) {
    if (!preview?.parsed) {
      continue;
    }
    const issues = validateParsedCitation(preview.parsed);
    const hasBlockingIssue = hasQualityIssue(issues, "error");
    preview.issues = issues;
    preview.warnings = issues.map((issue) => issue.message);
    preview.confidence = getPreviewConfidence(
      preview.parsed,
      preview.source,
      issues,
    );
    if (preview.status !== "imported" && preview.status !== "skipped") {
      preview.status = hasBlockingIssue ? "failed" : "ready";
      preview.error = hasBlockingIssue
        ? getBlockingIssueMessage(issues)
        : undefined;
    }
  }
}

export function hasQualityIssue(
  issues: QualityIssue[],
  level: QualityIssueLevel,
): boolean {
  return issues.some((issue) => issue.level === level);
}

export function getBlockingIssueMessage(issues: QualityIssue[]): string {
  return issues
    .filter((issue) => issue.level === "error")
    .map((issue) => issue.message)
    .join("; ");
}

export function formatQualityIssues(issues: QualityIssue[]): string {
  return issues
    .map(
      (issue) => `${getQualityIssueLevelLabel(issue.level)}: ${issue.message}`,
    )
    .join("; ");
}

export function getQualityIssueLevelLabel(level: QualityIssueLevel): string {
  switch (level) {
    case "error":
      return getString("import-dialog-quality-error");
    case "warning":
      return getString("import-dialog-quality-warning");
    default:
      return getString("import-dialog-quality-info");
  }
}

export function extractYear(value: string): number | null {
  const match = value.match(/\b(1[5-9]\d{2}|20\d{2}|21\d{2})\b/);
  return match ? Number(match[1]) : null;
}

export function isValidDOI(value: string): boolean {
  const normalized = normalizeDOIForValidation(value);
  return /^10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+$/.test(normalized);
}

export function normalizeDOIForValidation(value: string): string {
  return value.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").trim();
}

export function isLikelyPageRange(value: string): boolean {
  const pages = value.trim();
  if (/^[A-Za-z]?\d+[–-][A-Za-z]?\d+$/.test(pages)) return true;
  if (/^[A-Za-z]?\d+$/.test(pages)) return true;
  if (/^\d+\s*:\s*\d+([–-]\d+)?$/.test(pages)) return true;
  if (/^e\d+$/i.test(pages)) return true;
  if (/^article\s+\d+/i.test(pages)) return true;
  return false;
}

export function isConferenceLike(parsed: ParsedCitation): boolean {
  const text = [
    parsed.publicationTitle,
    parsed.extra,
    parsed.publisher,
    parsed.place,
  ]
    .join(" ")
    .toLowerCase();
  return /\b(conference|proceedings|symposium|workshop|icml|neurips|aaai|chi|sig)\b/.test(
    text,
  );
}

export function getConfidenceLabel(
  confidence: PreviewEntry["confidence"],
): string {
  switch (confidence) {
    case "high":
      return getString("import-dialog-confidence-high");
    case "medium":
      return getString("import-dialog-confidence-medium");
    default:
      return getString("import-dialog-confidence-low");
  }
}

export function serializeAuthors(parsed?: ParsedCitation): string {
  return (parsed?.authors || [])
    .map((author) =>
      [author.firstName, author.lastName].filter(Boolean).join(" ").trim(),
    )
    .filter(Boolean)
    .join("; ");
}

export function parseAuthorList(value: string): ParsedCitation["authors"] {
  return value
    .split(/\s*;\s*/)
    .map((name) => name.trim())
    .filter(Boolean)
    .map(parseAuthorName);
}

export function parseAuthorName(
  name: string,
): ParsedCitation["authors"][number] {
  const parts = name.split(/\s+/);
  if (parts.length >= 2) {
    return {
      firstName: parts.slice(0, -1).join(" "),
      lastName: parts[parts.length - 1],
      creatorType: "author",
    };
  }
  return { firstName: "", lastName: name, creatorType: "author" };
}

export function getRepairMethodLabel(method: ParseRetryMethod): string {
  switch (method) {
    case "doi":
      return getString("import-dialog-repair-method-doi");
    case "bibtex":
      return getString("import-dialog-repair-method-bibtex");
    case "llm":
      return getString("import-dialog-repair-method-llm");
    case "manual":
      return getString("import-dialog-repair-method-manual");
    default:
      return getString("import-dialog-repair-method-auto");
  }
}

export function getParseRetryMethodOptions(): Array<
  [ParseRetryMethod, string]
> {
  return [
    ["auto", getString("import-dialog-repair-method-auto")],
    ["doi", getString("import-dialog-repair-method-doi")],
    ["bibtex", getString("import-dialog-repair-method-bibtex")],
    ["llm", getString("import-dialog-repair-method-llm")],
    ["manual", getString("import-dialog-repair-method-manual")],
  ];
}
