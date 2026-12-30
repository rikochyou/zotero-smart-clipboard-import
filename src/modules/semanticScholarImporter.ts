import { DialogHelper } from "zotero-plugin-toolkit";
import { ParsedCitation } from "./itemCreator";
import { openParsedCitationPreview } from "./clipboardImporter";
import { ImportProgressHandler } from "./llmClient";
import { getString } from "../utils/locale";
import { fetchS2 } from "../utils/s2Request";
import { isWindowAlive } from "../utils/window";

const S2_BASE_URL = "https://api.semanticscholar.org/graph/v1";
const AUTHOR_QUERY_ID = "smartclipboardimport-s2-author-query";
const AUTHOR_INDEX_ID = "smartclipboardimport-s2-author-index";
const MAX_PAPERS_ID = "smartclipboardimport-s2-max-papers";
const AUTHOR_RESULTS_ID = "smartclipboardimport-s2-author-results";
const STATUS_ID = "smartclipboardimport-s2-status";
const PROGRESS_ID = "smartclipboardimport-s2-progress";
const LOG_ID = "smartclipboardimport-s2-log";
const SEARCH_BUTTON_ID = "smartclipboardimport-s2-search-button";
const IMPORT_BUTTON_ID = "smartclipboardimport-s2-import-button";
const COPY_LOG_BUTTON_ID = "smartclipboardimport-s2-copy-log-button";
const AUTHOR_SELECTION_NAME = "smartclipboardimport-s2-author-selection";
const AUTHOR_FIELDS = [
  "authorId",
  "name",
  "affiliations",
  "paperCount",
  "citationCount",
  "hIndex",
  "url",
];
const AUTHOR_DETAIL_FIELDS = [
  ...AUTHOR_FIELDS,
  "homepage",
  "externalIds",
  "papers.title",
  "papers.year",
  "papers.venue",
  "papers.publicationDate",
  "papers.externalIds",
];
const AUTHOR_FIELDS_FALLBACK = [
  "authorId",
  "name",
  "paperCount",
  "citationCount",
  "hIndex",
  "url",
];

type MessageType = "info" | "success" | "fail";

interface SemanticScholarAuthor {
  authorId: string;
  name: string;
  aliases?: string[];
  affiliations?: string[];
  homepage?: string;
  externalIds?: Record<string, string | string[] | number | number[]>;
  paperCount?: number;
  citationCount?: number;
  hIndex?: number;
  url?: string;
  papers?: SemanticScholarPaper[];
}

interface SemanticScholarPaper {
  paperId: string;
  corpusId?: number;
  title?: string;
  year?: number;
  venue?: string;
  publicationDate?: string;
  publicationTypes?: string[];
  publicationVenue?: {
    name?: string;
  };
  authors?: Array<{
    authorId?: string;
    name?: string;
  }>;
  abstract?: string;
  externalIds?: Record<string, string>;
  url?: string;
  citationCount?: number;
  journal?: {
    name?: string;
    volume?: string;
    pages?: string;
  };
}

const authorResults = new WeakMap<DialogHelper, SemanticScholarAuthor[]>();

export function openSemanticScholarAuthorDialog(): void {
  if (isWindowAlive(addon.data.dialog?.window)) {
    addon.data.dialog?.window.focus();
    return;
  }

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
                  textContent: getString("s2-dialog-heading"),
                },
              },
              {
                tag: "div",
                namespace: "html",
                properties: {
                  textContent: getString("s2-dialog-description"),
                },
              },
            ],
          },
          {
            tag: "div",
            namespace: "html",
            styles: {
              display: "grid",
              gridTemplateColumns: "120px 1fr 110px 90px",
              gap: "8px",
              alignItems: "center",
            },
            children: [
              {
                tag: "label",
                namespace: "html",
                attributes: { for: AUTHOR_QUERY_ID },
                properties: { textContent: getString("s2-author-query-label") },
              },
              {
                tag: "input",
                namespace: "html",
                id: AUTHOR_QUERY_ID,
                attributes: {
                  type: "text",
                  placeholder: getString("s2-author-query-placeholder"),
                },
                styles: { width: "100%", boxSizing: "border-box" },
              },
              {
                tag: "label",
                namespace: "html",
                attributes: { for: AUTHOR_INDEX_ID },
                properties: { textContent: getString("s2-author-index-label") },
              },
              {
                tag: "input",
                namespace: "html",
                id: AUTHOR_INDEX_ID,
                attributes: {
                  type: "number",
                  min: "1",
                  value: "1",
                },
                styles: { width: "100%", boxSizing: "border-box" },
              },
              {
                tag: "label",
                namespace: "html",
                attributes: { for: MAX_PAPERS_ID },
                properties: { textContent: getString("s2-max-papers-label") },
              },
              {
                tag: "input",
                namespace: "html",
                id: MAX_PAPERS_ID,
                attributes: {
                  type: "number",
                  min: "0",
                  value: "0",
                  title: getString("s2-max-papers-help"),
                },
                styles: { width: "100%", boxSizing: "border-box" },
              },
              {
                tag: "div",
                namespace: "html",
                styles: {
                  gridColumn: "3 / 5",
                  opacity: "0.75",
                  fontSize: "12px",
                },
                properties: { textContent: getString("s2-max-papers-help") },
              },
            ],
          },
          {
            tag: "div",
            namespace: "html",
            id: AUTHOR_RESULTS_ID,
            styles: {
              boxSizing: "border-box",
              width: "100%",
              flex: "0 0 220px",
              minHeight: "160px",
              maxHeight: "280px",
              overflow: "auto",
              padding: "8px",
              border: "1px solid var(--fill-quinary, #d7d7db)",
              borderRadius: "6px",
              backgroundColor: "var(--material-background, #fff)",
              fontSize: "12px",
              lineHeight: "1.45",
            },
            properties: {
              textContent: getString("s2-author-results-placeholder"),
            },
          },
          {
            tag: "div",
            namespace: "html",
            styles: { flex: "0 0 auto" },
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
              flex: "1 1 180px",
              minHeight: "160px",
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
    .addButton(getString("s2-button-search"), SEARCH_BUTTON_ID, {
      noClose: true,
      callback: () => void searchAuthorsFromDialog(dialog),
    })
    .addButton(getString("s2-button-import"), IMPORT_BUTTON_ID, {
      noClose: true,
      callback: () => void importSelectedAuthorPapers(dialog),
    })
    .addButton(getString("s2-button-copy-log"), COPY_LOG_BUTTON_ID, {
      noClose: true,
      callback: () => copyLog(dialog),
    })
    .addButton(getString("s2-button-close"), undefined);

  dialog.setDialogData({
    unloadCallback: () => {
      if (addon.data.dialog === dialog) {
        addon.data.dialog = undefined;
      }
    },
    loadCallback: () => {
      updateStatus(dialog, getString("s2-status-ready"), 0);
      getInput(dialog, AUTHOR_INDEX_ID)?.addEventListener("input", () => {
        const selected = Number(
          getInput(dialog, AUTHOR_INDEX_ID)?.value || "1",
        );
        const radio = getResultsContainer(
          dialog,
        )?.querySelector<HTMLInputElement>(
          `input[name="${AUTHOR_SELECTION_NAME}"][value="${selected}"]`,
        );
        if (radio) {
          radio.checked = true;
        }
        highlightSelectedAuthor(dialog);
      });
      getInput(dialog, AUTHOR_QUERY_ID)?.focus();
    },
  });

  addon.data.dialog = dialog;
  dialog.open(getString("s2-dialog-title"), {
    width: 850,
    height: 700,
    centerscreen: true,
    resizable: true,
    fitContent: false,
    noDialogMode: true,
  });
}

function getInput(dialog: DialogHelper, id: string): HTMLInputElement | null {
  return dialog.window?.document.getElementById(id) as HTMLInputElement | null;
}

function getTextArea(
  dialog: DialogHelper,
  id: string,
): HTMLTextAreaElement | null {
  return dialog.window?.document.getElementById(
    id,
  ) as HTMLTextAreaElement | null;
}

function getResultsContainer(dialog: DialogHelper): HTMLDivElement | null {
  return dialog.window?.document.getElementById(
    AUTHOR_RESULTS_ID,
  ) as HTMLDivElement | null;
}

function getButton(dialog: DialogHelper, id: string): HTMLButtonElement | null {
  return dialog.window?.document.getElementById(id) as HTMLButtonElement | null;
}

function getStatus(dialog: DialogHelper): HTMLDivElement | null {
  return dialog.window?.document.getElementById(
    STATUS_ID,
  ) as HTMLDivElement | null;
}

function getProgress(dialog: DialogHelper): HTMLProgressElement | null {
  return dialog.window?.document.getElementById(
    PROGRESS_ID,
  ) as HTMLProgressElement | null;
}

function updateStatus(
  dialog: DialogHelper,
  message: string,
  progress?: number,
  type: MessageType = "info",
): void {
  if (!isWindowAlive(dialog.window)) {
    return;
  }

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

  appendLog(dialog, message, type);
}

function appendLog(
  dialog: DialogHelper,
  message: string,
  type: MessageType = "info",
): void {
  const log = getTextArea(dialog, LOG_ID);
  if (!log) {
    return;
  }
  const now = new Date().toLocaleTimeString();
  const prefix =
    type === "success" ? "[OK]" : type === "fail" ? "[ERROR]" : "[INFO]";
  log.value += `${log.value ? "\n" : ""}${now} ${prefix} ${message}`;
  log.scrollTop = log.scrollHeight;
}

function setBusy(dialog: DialogHelper, busy: boolean): void {
  getButton(dialog, SEARCH_BUTTON_ID)?.toggleAttribute("disabled", busy);
  getButton(dialog, IMPORT_BUTTON_ID)?.toggleAttribute("disabled", busy);
}

function copyTextToClipboard(text: string): void {
  try {
    Zotero.Utilities.Internal.copyTextToClipboard(text);
  } catch {
    new ztoolkit.Clipboard().addText(text, "text/plain").copy();
  }
}

function copyLog(dialog: DialogHelper): void {
  const log = getTextArea(dialog, LOG_ID)?.value || "";
  if (!log.trim()) {
    updateStatus(dialog, getString("s2-copy-log-empty"), undefined, "fail");
    return;
  }
  copyTextToClipboard(log);
  updateStatus(dialog, getString("s2-copy-log-success"), undefined, "success");
}

async function searchAuthorsFromDialog(dialog: DialogHelper): Promise<void> {
  const query = getInput(dialog, AUTHOR_QUERY_ID)?.value.trim() || "";
  if (!query) {
    updateStatus(dialog, getString("s2-error-empty-query"), 0, "fail");
    return;
  }

  setBusy(dialog, true);
  try {
    updateStatus(dialog, getString("s2-search-start", { args: { query } }), 5);
    const authors = await searchAuthors(query);
    authorResults.set(dialog, authors);
    renderAuthorResults(dialog, authors);

    if (authors.length === 0) {
      updateStatus(dialog, getString("s2-search-no-results"), 100, "fail");
    } else {
      const index = getInput(dialog, AUTHOR_INDEX_ID);
      if (index) {
        index.value = "1";
      }
      updateStatus(
        dialog,
        getString("s2-search-found", { args: { count: authors.length } }),
        100,
        "success",
      );
    }
  } catch (error: any) {
    updateStatus(
      dialog,
      getString("s2-error", {
        args: { message: error.message || String(error) },
      }),
      100,
      "fail",
    );
  } finally {
    setBusy(dialog, false);
  }
}

async function importSelectedAuthorPapers(dialog: DialogHelper): Promise<void> {
  const authors = authorResults.get(dialog) || [];
  if (authors.length === 0) {
    updateStatus(dialog, getString("s2-error-search-first"), 0, "fail");
    return;
  }

  const selectedIndex = getSelectedAuthorIndex(dialog);
  const author = authors[selectedIndex - 1];
  if (!author) {
    updateStatus(dialog, getString("s2-error-invalid-selection"), 0, "fail");
    return;
  }

  const maxPapers = Math.max(
    0,
    Number(getInput(dialog, MAX_PAPERS_ID)?.value || "0"),
  );

  setBusy(dialog, true);
  try {
    updateStatus(
      dialog,
      getString("s2-author-selected", {
        args: {
          name: author.name,
          authorId: author.authorId,
        },
      }),
      0,
    );

    const papers = await fetchAllAuthorPapers(
      author.authorId,
      maxPapers,
      (stage, data) => {
        if (stage === "s2-fetch-page") {
          updateStatus(
            dialog,
            getString("s2-fetch-page", {
              args: {
                offset: String(data?.offset || "0"),
                count: String(data?.count || "0"),
              },
            }),
            10,
          );
        }
      },
    );

    if (papers.length === 0) {
      updateStatus(dialog, getString("s2-no-papers"), 100, "fail");
      return;
    }

    updateStatus(
      dialog,
      getString("s2-fetch-complete", { args: { count: papers.length } }),
      60,
      "success",
    );

    const previewItems = papers.map((paper) => ({
      parsed: paperToParsedCitation(paper),
      entry: formatPaperEntry(paper),
      source: "semantic-scholar" as const,
      selected: true,
    }));

    updateStatus(
      dialog,
      getString("s2-preview-open", {
        args: { count: previewItems.length, name: author.name },
      }),
      100,
      "success",
    );

    const opened = openParsedCitationPreview(
      previewItems,
      `Semantic Scholar: ${author.name}`,
    );
    if (!opened) {
      updateStatus(dialog, getString("s2-preview-open-failed"), 100, "fail");
    }
  } catch (error: any) {
    updateStatus(
      dialog,
      getString("s2-error", {
        args: { message: error.message || String(error) },
      }),
      100,
      "fail",
    );
  } finally {
    setBusy(dialog, false);
  }
}

async function semanticScholarFetch<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  // S2 is the only source here, so wait out 429 cooldowns and retry (retries: 2)
  // rather than skipping. Spacing/backoff is handled by the shared throttle.
  const response = await fetchS2(
    url,
    {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...((init?.headers as Record<string, string>) || {}),
      },
    },
    { retries: 2 },
  );

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Semantic Scholar API HTTP ${response.status}: ${text}`);
  }

  return JSON.parse(text) as T;
}

async function searchAuthors(query: string): Promise<SemanticScholarAuthor[]> {
  if (/^\d+$/.test(query)) {
    const author = await fetchAuthorById(query);
    return author?.authorId ? [author] : [];
  }

  const result = await searchAuthorsByName(query);
  return enrichAuthors(result.data || []);
}

async function fetchAuthorById(
  authorId: string,
): Promise<SemanticScholarAuthor> {
  const encodedId = encodeURIComponent(authorId);
  try {
    return await semanticScholarFetch<SemanticScholarAuthor>(
      `${S2_BASE_URL}/author/${encodedId}?fields=${formatS2Fields(
        AUTHOR_DETAIL_FIELDS,
      )}`,
    );
  } catch (error) {
    if (!isUnsupportedFieldsError(error)) {
      throw error;
    }
    return semanticScholarFetch<SemanticScholarAuthor>(
      `${S2_BASE_URL}/author/${encodedId}?fields=${formatS2Fields(
        AUTHOR_FIELDS_FALLBACK,
      )}`,
    );
  }
}

async function enrichAuthors(
  authors: SemanticScholarAuthor[],
): Promise<SemanticScholarAuthor[]> {
  const ids = authors.map((author) => author.authorId).filter(Boolean);
  if (ids.length === 0) {
    return authors;
  }

  try {
    const details = await fetchAuthorsBatch(ids, AUTHOR_DETAIL_FIELDS);
    return mergeAuthorDetails(authors, details);
  } catch (error) {
    if (!isUnsupportedFieldsError(error)) {
      Zotero.logError(
        error instanceof Error ? error : new Error(String(error)),
      );
      return authors;
    }
  }

  try {
    const details = await fetchAuthorsBatch(ids, AUTHOR_FIELDS);
    return mergeAuthorDetails(authors, details);
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
    return authors;
  }
}

async function fetchAuthorsBatch(
  ids: string[],
  fields: string[],
): Promise<SemanticScholarAuthor[]> {
  return semanticScholarFetch<SemanticScholarAuthor[]>(
    `${S2_BASE_URL}/author/batch?fields=${formatS2Fields(fields)}`,
    {
      method: "POST",
      body: JSON.stringify({ ids }),
    },
  );
}

function mergeAuthorDetails(
  baseAuthors: SemanticScholarAuthor[],
  details: SemanticScholarAuthor[],
): SemanticScholarAuthor[] {
  const detailById = new Map(
    details
      .filter((author) => author?.authorId)
      .map((author) => [author.authorId, author]),
  );
  return baseAuthors.map((author) => ({
    ...author,
    ...(detailById.get(author.authorId) || {}),
  }));
}

async function searchAuthorsByName(query: string): Promise<{
  total?: number;
  data?: SemanticScholarAuthor[];
}> {
  const encodedQuery = encodeURIComponent(query);
  try {
    return await semanticScholarFetch<{
      total?: number;
      data?: SemanticScholarAuthor[];
    }>(
      `${S2_BASE_URL}/author/search?query=${encodedQuery}&limit=10&fields=${formatS2Fields(
        AUTHOR_FIELDS,
      )}`,
    );
  } catch (error) {
    if (!isUnsupportedFieldsError(error)) {
      throw error;
    }
    return semanticScholarFetch<{
      total?: number;
      data?: SemanticScholarAuthor[];
    }>(
      `${S2_BASE_URL}/author/search?query=${encodedQuery}&limit=10&fields=${formatS2Fields(
        AUTHOR_FIELDS_FALLBACK,
      )}`,
    );
  }
}

function formatS2Fields(fields: string[]): string {
  return encodeURIComponent(fields.join(","));
}

function isUnsupportedFieldsError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /unrecognized or unsupported fields/i.test(error.message)
  );
}

function renderAuthorResults(
  dialog: DialogHelper,
  authors: SemanticScholarAuthor[],
): void {
  const container = getResultsContainer(dialog);
  const doc = dialog.window?.document;
  if (!container || !doc) {
    return;
  }

  container.textContent = "";
  if (authors.length === 0) {
    container.textContent = getString("s2-search-no-results");
    return;
  }

  authors.forEach((author, index) => {
    const card = doc.createElement("label");
    card.style.display = "grid";
    card.style.gridTemplateColumns = "24px 1fr";
    card.style.gap = "8px";
    card.style.alignItems = "start";
    card.style.padding = "8px";
    card.style.marginBottom = "8px";
    card.style.border = "1px solid var(--fill-quinary, #d7d7db)";
    card.style.borderRadius = "6px";
    card.style.backgroundColor =
      index === 0
        ? "rgba(47, 125, 225, 0.08)"
        : "var(--fill-secondary, #f8f8f8)";
    card.style.cursor = "pointer";

    const input = doc.createElement("input");
    input.type = "radio";
    input.name = AUTHOR_SELECTION_NAME;
    input.value = String(index + 1);
    input.checked = index === 0;
    input.style.marginTop = "3px";
    input.addEventListener("change", () => {
      const selected = getInput(dialog, AUTHOR_INDEX_ID);
      if (selected) {
        selected.value = input.value;
      }
      highlightSelectedAuthor(dialog);
    });
    card.appendChild(input);

    const content = doc.createElement("div");
    content.appendChild(createAuthorTitle(doc, author, index));
    appendAuthorDetailRows(doc, content, author);

    const papers = formatAuthorRepresentativePapers(author.papers || []);
    if (papers) {
      const pre = doc.createElement("pre");
      pre.textContent = `${getString("s2-author-representative-papers")}:\n${papers}`;
      pre.style.margin = "6px 0 0";
      pre.style.whiteSpace = "pre-wrap";
      pre.style.fontFamily =
        "ui-monospace, SFMono-Regular, Consolas, Liberation Mono, Menlo, monospace";
      pre.style.fontSize = "11px";
      content.appendChild(pre);
    }

    card.appendChild(content);
    container.appendChild(card);
  });
}

function getSelectedAuthorIndex(dialog: DialogHelper): number {
  const checked = getResultsContainer(dialog)?.querySelector<HTMLInputElement>(
    `input[name="${AUTHOR_SELECTION_NAME}"]:checked`,
  );
  if (checked) {
    return Number(checked.value || "1");
  }
  return Number(getInput(dialog, AUTHOR_INDEX_ID)?.value || "1");
}

function createAuthorTitle(
  doc: Document,
  author: SemanticScholarAuthor,
  index: number,
): HTMLDivElement {
  const title = doc.createElement("div");
  title.style.fontWeight = "600";
  title.style.fontSize = "13px";
  title.textContent = `[${index + 1}] ${author.name}  ·  ID: ${author.authorId}`;
  return title;
}

function getAuthorDetailLines(author: SemanticScholarAuthor): string[] {
  const affiliations =
    (author.affiliations || []).filter(Boolean).join("; ") ||
    getString("s2-author-no-affiliations");
  return [
    `${getString("s2-author-affiliations")}: ${affiliations}`,
    getString("s2-author-metrics", {
      args: {
        papers: author.paperCount ?? "-",
        citations: author.citationCount ?? "-",
        hIndex: author.hIndex ?? "-",
      },
    }),
    author.homepage
      ? `${getString("s2-author-homepage")}: ${author.homepage}`
      : "",
    author.url ? `${getString("s2-author-url")}: ${author.url}` : "",
    formatExternalIds(author.externalIds)
      ? `${getString("s2-author-external-ids")}: ${formatExternalIds(
          author.externalIds,
        )}`
      : "",
  ].filter(Boolean);
}

function appendAuthorDetailRows(
  doc: Document,
  container: HTMLElement,
  author: SemanticScholarAuthor,
): void {
  const affiliations =
    (author.affiliations || []).filter(Boolean).join("; ") ||
    getString("s2-author-no-affiliations");
  appendAuthorTextRow(
    doc,
    container,
    `${getString("s2-author-affiliations")}: ${affiliations}`,
  );
  appendAuthorTextRow(
    doc,
    container,
    getString("s2-author-metrics", {
      args: {
        papers: author.paperCount ?? "-",
        citations: author.citationCount ?? "-",
        hIndex: author.hIndex ?? "-",
      },
    }),
  );

  if (author.homepage) {
    appendAuthorLinkRow(
      doc,
      container,
      getString("s2-author-homepage"),
      author.homepage,
    );
  }

  const semanticScholarURL = getSemanticScholarAuthorURL(author);
  if (semanticScholarURL) {
    appendAuthorLinkRow(
      doc,
      container,
      getString("s2-author-url"),
      semanticScholarURL,
    );
  }

  const externalIds = formatExternalIds(author.externalIds);
  if (externalIds) {
    appendAuthorTextRow(
      doc,
      container,
      `${getString("s2-author-external-ids")}: ${externalIds}`,
    );
  }
}

function appendAuthorTextRow(
  doc: Document,
  container: HTMLElement,
  text: string,
): void {
  const div = doc.createElement("div");
  div.textContent = text;
  div.style.marginTop = "2px";
  container.appendChild(div);
}

function appendAuthorLinkRow(
  doc: Document,
  container: HTMLElement,
  label: string,
  rawURL: string,
): void {
  const url = normalizeWebURL(rawURL);
  if (!url) {
    return;
  }

  const div = doc.createElement("div");
  div.style.marginTop = "2px";
  div.appendChild(doc.createTextNode(`${label}: `));

  const link = doc.createElement("a");
  link.href = url;
  link.textContent = rawURL;
  link.title = url;
  link.style.color = "var(--accent-blue, #2f7de1)";
  link.style.textDecoration = "underline";
  link.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    Zotero.launchURL(url);
  });

  div.appendChild(link);
  container.appendChild(div);
}

function getSemanticScholarAuthorURL(author: SemanticScholarAuthor): string {
  return (
    normalizeWebURL(author.url || "") ||
    (author.authorId
      ? `https://www.semanticscholar.org/author/${encodeURIComponent(
          author.authorId,
        )}`
      : "")
  );
}

function normalizeWebURL(rawURL: string): string {
  const trimmed = rawURL.trim();
  if (!trimmed) {
    return "";
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `https://${trimmed}`;
}

function highlightSelectedAuthor(dialog: DialogHelper): void {
  const container = getResultsContainer(dialog);
  if (!container) {
    return;
  }
  const selected = Number(getInput(dialog, AUTHOR_INDEX_ID)?.value || "1");
  Array.from(container.querySelectorAll("label")).forEach((label, index) => {
    (label as HTMLElement).style.backgroundColor =
      index + 1 === selected
        ? "rgba(47, 125, 225, 0.08)"
        : "var(--fill-secondary, #f8f8f8)";
  });
}

function formatAuthorResults(authors: SemanticScholarAuthor[]): string {
  if (authors.length === 0) {
    return getString("s2-search-no-results");
  }

  return authors
    .map((author, index) => {
      const affiliations =
        (author.affiliations || []).filter(Boolean).join("; ") ||
        getString("s2-author-no-affiliations");
      const externalIds = formatExternalIds(author.externalIds);
      const papers = formatAuthorRepresentativePapers(author.papers || []);
      return [
        `[${index + 1}] ${author.name}`,
        `ID: ${author.authorId}`,
        `${getString("s2-author-affiliations")}: ${affiliations}`,
        getString("s2-author-metrics", {
          args: {
            papers: author.paperCount ?? "-",
            citations: author.citationCount ?? "-",
            hIndex: author.hIndex ?? "-",
          },
        }),
        author.homepage
          ? `${getString("s2-author-homepage")}: ${author.homepage}`
          : "",
        author.url ? `${getString("s2-author-url")}: ${author.url}` : "",
        externalIds
          ? `${getString("s2-author-external-ids")}: ${externalIds}`
          : "",
        papers
          ? `${getString("s2-author-representative-papers")}:\n${papers}`
          : "",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n");
}

function formatExternalIds(
  externalIds?: Record<string, string | string[] | number | number[]>,
): string {
  if (!externalIds) {
    return "";
  }
  return Object.entries(externalIds)
    .map(([key, value]) => {
      const normalized = Array.isArray(value)
        ? value.join("; ")
        : String(value);
      return normalized ? `${key}: ${normalized}` : "";
    })
    .filter(Boolean)
    .join(" | ");
}

function formatAuthorRepresentativePapers(
  papers: SemanticScholarPaper[],
): string {
  return papers
    .filter((paper) => paper?.title)
    .sort((a, b) => (b.year || 0) - (a.year || 0))
    .slice(0, 3)
    .map((paper) => {
      const year =
        paper.year ||
        (paper.publicationDate ? paper.publicationDate.slice(0, 4) : "") ||
        getString("s2-author-paper-year-unknown");
      const venue = paper.venue ? ` — ${paper.venue}` : "";
      const doi = paper.externalIds?.DOI ? ` DOI:${paper.externalIds.DOI}` : "";
      return `  - ${year} ${paper.title}${venue}${doi}`;
    })
    .join("\n");
}

async function fetchAllAuthorPapers(
  authorId: string,
  maxPapers: number,
  onProgress?: ImportProgressHandler,
): Promise<SemanticScholarPaper[]> {
  const allPapers: SemanticScholarPaper[] = [];
  let offset = 0;

  while (true) {
    const remaining = maxPapers > 0 ? maxPapers - allPapers.length : 1000;
    if (remaining <= 0) {
      break;
    }

    const limit = Math.min(1000, remaining);
    const fields = [
      "paperId",
      "corpusId",
      "title",
      "year",
      "venue",
      "publicationDate",
      "publicationTypes",
      "publicationVenue",
      "authors",
      "abstract",
      "externalIds",
      "url",
      "citationCount",
      "journal",
    ].join(",");
    const url = `${S2_BASE_URL}/author/${encodeURIComponent(
      authorId,
    )}/papers?offset=${offset}&limit=${limit}&fields=${encodeURIComponent(
      fields,
    )}`;

    const page = await semanticScholarFetch<{
      next?: number;
      data?: SemanticScholarPaper[];
    }>(url);
    const papers = page.data || [];
    allPapers.push(...papers);
    onProgress?.("s2-fetch-page", { offset, count: papers.length });

    if (!page.next || papers.length === 0) {
      break;
    }
    offset = page.next;
  }

  return maxPapers > 0 ? allPapers.slice(0, maxPapers) : allPapers;
}

function formatPaperEntry(paper: SemanticScholarPaper): string {
  const externalIds = paper.externalIds || {};
  return [
    paper.title || getString("import-dialog-untitled"),
    paper.year ? String(paper.year) : "",
    paper.publicationVenue?.name || paper.journal?.name || paper.venue || "",
    externalIds.DOI ? `DOI: ${externalIds.DOI}` : "",
    paper.paperId ? `S2: ${paper.paperId}` : "",
  ]
    .filter(Boolean)
    .join(" | ");
}

function paperToParsedCitation(paper: SemanticScholarPaper): ParsedCitation {
  const externalIds = paper.externalIds || {};
  const publicationTypes = paper.publicationTypes || [];
  const publicationTitle =
    paper.publicationVenue?.name || paper.journal?.name || paper.venue || "";
  const extraParts = [
    paper.paperId ? `Semantic Scholar Paper ID: ${paper.paperId}` : "",
    paper.corpusId ? `Semantic Scholar Corpus ID: ${paper.corpusId}` : "",
    externalIds.ArXiv ? `arXiv: ${externalIds.ArXiv}` : "",
    externalIds.PubMed ? `PMID: ${externalIds.PubMed}` : "",
    externalIds.PubMedCentral ? `PMCID: ${externalIds.PubMedCentral}` : "",
    externalIds.ACL ? `ACL: ${externalIds.ACL}` : "",
    externalIds.MAG ? `MAG: ${externalIds.MAG}` : "",
    paper.citationCount !== undefined
      ? `Semantic Scholar Citations: ${paper.citationCount}`
      : "",
  ].filter(Boolean);

  return {
    itemType: getItemType(publicationTypes, paper),
    title: paper.title || "",
    authors: (paper.authors || []).map((author) =>
      parseAuthorName(author.name || ""),
    ),
    date: paper.publicationDate || (paper.year ? String(paper.year) : ""),
    publicationTitle,
    volume: paper.journal?.volume || "",
    issue: "",
    pages: paper.journal?.pages || "",
    doi: externalIds.DOI || "",
    url: paper.url || "",
    abstractNote: paper.abstract || "",
    publisher: "",
    place: "",
    extra: extraParts.join("\n"),
  };
}

function getItemType(
  publicationTypes: string[],
  paper: SemanticScholarPaper,
): string {
  const normalized = publicationTypes.map((type) => type.toLowerCase());
  if (normalized.some((type) => type.includes("conference"))) {
    return "conferencePaper";
  }
  if (normalized.some((type) => type.includes("booksection"))) {
    return "bookSection";
  }
  if (normalized.some((type) => type.includes("book"))) {
    return "book";
  }
  if (normalized.some((type) => type.includes("review"))) {
    return "journalArticle";
  }
  if (paper.venue || paper.publicationVenue || paper.journal) {
    return "journalArticle";
  }
  return "preprint";
}

function parseAuthorName(name: string) {
  const trimmed = name.trim();
  if (!trimmed) {
    return { firstName: "", lastName: "", creatorType: "author" };
  }

  const commaParts = trimmed.split(/\s*,\s*/);
  if (commaParts.length >= 2) {
    return {
      firstName: commaParts.slice(1).join(" "),
      lastName: commaParts[0],
      creatorType: "author",
    };
  }

  const parts = trimmed.split(/\s+/);
  if (parts.length >= 2) {
    return {
      firstName: parts.slice(0, -1).join(" "),
      lastName: parts[parts.length - 1],
      creatorType: "author",
    };
  }

  return { firstName: "", lastName: trimmed, creatorType: "author" };
}
