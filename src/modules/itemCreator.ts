import type { ImportProgressHandler } from "./llmClient";
import {
  addAbortListener,
  createAbortError,
  createCompatibleAbortController,
  getAbortSignalForFetch,
  isSignalAborted,
} from "../utils/abort";

export interface Author {
  firstName: string;
  lastName: string;
  creatorType: string;
}

export interface ParsedCitation {
  itemType: string;
  title: string;
  authors: Author[];
  date: string;
  publicationTitle: string;
  volume: string;
  issue: string;
  pages: string;
  doi: string;
  url: string;
  abstractNote: string;
  publisher: string;
  place: string;
  extra: string;
}

const ITEM_TYPE_MAP: Record<string, string> = {
  article: "journalArticle",
  journalArticle: "journalArticle",
  book: "book",
  bookSection: "bookSection",
  inproceedings: "conferencePaper",
  conferencePaper: "conferencePaper",
  incollection: "bookSection",
  inbook: "bookSection",
  phdthesis: "thesis",
  mastersthesis: "thesis",
  thesis: "thesis",
  techreport: "report",
  report: "report",
  preprint: "preprint",
  webpage: "webpage",
  blogPost: "blogPost",
  misc: "document",
  document: "document",
  unpublished: "manuscript",
  manuscript: "manuscript",
  proceedings: "book",
  presentation: "presentation",
};

const DOI_FETCH_TIMEOUT_MS = 12000;

function normalizeItemType(type: string): string {
  return ITEM_TYPE_MAP[type.trim()] || "journalArticle";
}

function getActivePane() {
  return Zotero.getActiveZoteroPane();
}

function setItemFieldSafely(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  item: any,
  field: string,
  value: string | number | undefined,
  onProgress?: ImportProgressHandler,
) {
  if (value === undefined || value === null || value === "") {
    return;
  }

  try {
    item.setField(field, String(value));
  } catch (error: any) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
    onProgress?.("item-field-skipped", {
      field,
      message: error.message || String(error),
    });
  }
}

export async function createItemFromParsedData(
  data: ParsedCitation,
  onProgress?: ImportProgressHandler,
): Promise<number> {
  const itemType = normalizeItemType(data.itemType);
  onProgress?.("item-create", { itemType });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const item = new (Zotero.Item as any)(itemType);

  const fields: Record<string, string> = {
    title: data.title,
    date: data.date,
    publicationTitle: data.publicationTitle,
    volume: data.volume,
    issue: data.issue,
    pages: data.pages,
    DOI: data.doi,
    url: data.url,
    abstractNote: data.abstractNote,
    publisher: data.publisher,
    place: data.place,
    extra: data.extra,
  };

  for (const [key, value] of Object.entries(fields)) {
    setItemFieldSafely(item, key, value, onProgress);
  }

  if (data.authors.length > 0) {
    const creators = data.authors.map((a) => ({
      firstName: a.firstName || "",
      lastName: a.lastName || "",
      creatorType: a.creatorType || "author",
    }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (item as any).setCreators(creators);
  }

  onProgress?.("item-save");
  const itemId = await item.saveTx();
  if (itemId === false) {
    throw new Error("Failed to save item");
  }

  const pane = getActivePane();
  const selectedCollection = pane?.getSelectedCollection();
  if (selectedCollection) {
    onProgress?.("item-add-collection", {
      collection: selectedCollection.name,
    });
    const savedItem = Zotero.Items.get(itemId);
    savedItem.addToCollection(selectedCollection.id);
    await savedItem.saveTx();
  }

  onProgress?.("item-saved", { itemId });
  return itemId;
}

function cslToParsedCitation(cslData: any): ParsedCitation {
  const typeMap: Record<string, string> = {
    "article-journal": "journalArticle",
    book: "book",
    chapter: "bookSection",
    "paper-conference": "conferencePaper",
    thesis: "thesis",
    report: "report",
    webpage: "webpage",
    post: "blogPost",
  };
  const itemType = typeMap[cslData.type] || "journalArticle";
  const issued = cslData.issued?.["date-parts"]?.[0];

  const extraParts: string[] = [];
  const extraFields = ["ISBN", "ISSN", "PMID", "PMCID", "arXiv"];
  for (const f of extraFields) {
    if (cslData[f]) extraParts.push(`${f}: ${cslData[f]}`);
  }

  return {
    itemType,
    title: cslData.title || "",
    publicationTitle: cslData["container-title"] || "",
    volume: cslData.volume || "",
    issue: cslData.issue || "",
    pages: cslData.page || "",
    doi: cslData.DOI || "",
    url: cslData.URL || "",
    abstractNote: cslData.abstract || "",
    publisher: cslData.publisher || "",
    place: cslData["publisher-place"] || "",
    date: issued ? String(issued[0] || "") : "",
    authors: Array.isArray(cslData.author)
      ? cslData.author.map((a: any) => ({
          firstName: a.given || "",
          lastName: a.family || "",
          creatorType: "author",
        }))
      : [],
    extra: extraParts.join("\n"),
  };
}

export async function fetchParsedCitationFromDOI(
  doi: string,
  onProgress?: ImportProgressHandler,
  signal?: AbortSignal,
): Promise<ParsedCitation> {
  const url = `https://doi.org/${encodeURIComponent(doi)}`;
  const headers = { Accept: "application/vnd.citationstyles.csl+json" };

  onProgress?.("doi-request", { doi });
  const response = await fetchWithTimeout(
    (timedSignal) =>
      fetch(url, { headers, redirect: "follow", signal: timedSignal }),
    signal,
    DOI_FETCH_TIMEOUT_MS,
    "doi.org",
  ).catch((error: any) => {
    const message = error.message || String(error);
    if (/timed out/i.test(message)) {
      onProgress?.("doi-timeout", { message });
    }
    throw error;
  });
  onProgress?.("doi-response", {
    status: response.status,
    statusText: response.statusText,
  });
  if (!response.ok) {
    throw new Error(
      `DOI resolution failed (${response.status}): ${response.statusText}`,
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onProgress?.("doi-read-response");
  const cslData: any = await response.json();
  return cslToParsedCitation(cslData);
}

async function fetchWithTimeout<T>(
  fetcher: (signal?: AbortSignal) => Promise<T>,
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
  label: string,
): Promise<T> {
  if (isSignalAborted(parentSignal)) {
    throw createAbortError();
  }

  const controller = createCompatibleAbortController();
  let timedOut = false;
  let rejectTimeout: (reason?: unknown) => void = () => undefined;
  let rejectAbort: (reason?: unknown) => void = () => undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    rejectTimeout = reject;
  });
  const abortPromise = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
    rejectTimeout(
      new Error(`${label} request timed out after ${timeoutMs / 1000}s`),
    );
  }, timeoutMs);
  const removeAbortListener = addAbortListener(parentSignal, () => {
    controller.abort();
    rejectAbort(createAbortError());
  });

  try {
    return await Promise.race([
      fetcher(getAbortSignalForFetch(controller.signal)),
      timeoutPromise,
      abortPromise,
    ]);
  } catch (error: any) {
    if (timedOut && String(error?.name || "") === "AbortError") {
      const message = `${label} request timed out after ${timeoutMs / 1000}s`;
      throw new Error(message);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    removeAbortListener();
  }
}

export async function importFromDOI(
  doi: string,
  onProgress?: ImportProgressHandler,
  signal?: AbortSignal,
): Promise<number> {
  const parsed = await fetchParsedCitationFromDOI(doi, onProgress, signal);
  return createItemFromParsedData(parsed, onProgress);
}

export async function importFromURL(
  url: string,
  onProgress?: ImportProgressHandler,
  signal?: AbortSignal,
): Promise<number> {
  const doiMatch = url.match(
    /doi\.org\/(10\.\d{4,}\/[-._;()/:A-Za-z0-9]+)/i,
  );
  if (doiMatch) {
    onProgress?.("url-doi-detected", { doi: doiMatch[1] });
    return importFromDOI(doiMatch[1], onProgress, signal);
  }
  throw new Error(
    "Direct URL import is not yet supported. Copy the DOI or citation text instead.",
  );
}

export function parseBibTeXEntry(text: string): ParsedCitation | null {
  const lines = text.split("\n");
  const firstLine = lines[0].trim();

  const typeMatch = firstLine.match(/@(\w+)\{/);
  if (!typeMatch) return null;

  const bibType = typeMatch[1].toLowerCase();

  const fields: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    const m = line.match(/^\s*(\w+)\s*=\s*[{"']?(.+?)[}"']?,?\s*$/);
    if (m) {
      const key = m[1].toLowerCase();
      let value = m[2].replace(/[{}]/g, "").trim();
      value = value.replace(/\\([&%$#_{}~^\\])/g, "$1");
      if (value.endsWith(",")) value = value.slice(0, -1);
      fields[key] = value;
    }
  }

  function parseAuthors(raw: string): Author[] {
    if (!raw) return [];
    return raw.split(/\s+and\s+/).map((name) => {
      const parts = name.trim().split(/,\s*/);
      if (parts.length >= 2) {
        return {
          firstName: parts[1].trim(),
          lastName: parts[0].trim(),
          creatorType: "author",
        };
      }
      const words = name.trim().split(/\s+/);
      if (words.length >= 2) {
        return {
          firstName: words.slice(0, -1).join(" "),
          lastName: words[words.length - 1],
          creatorType: "author",
        };
      }
      return { firstName: "", lastName: name.trim(), creatorType: "author" };
    });
  }

  return {
    itemType: bibType,
    title: fields.title || "",
    authors: parseAuthors(fields.author),
    date: fields.year || fields.date || "",
    publicationTitle:
      fields.journal || fields.booktitle || fields.publisher || "",
    volume: fields.volume || "",
    issue: fields.number || "",
    pages: fields.pages || "",
    doi: fields.doi || "",
    url: fields.url || "",
    abstractNote: fields.abstract || "",
    publisher: fields.publisher || "",
    place: fields.address || "",
    extra: fields.isbn ? `ISBN: ${fields.isbn}` : "",
  };
}
