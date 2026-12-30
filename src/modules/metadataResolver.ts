import { fetchParsedCitationFromDOI, ParsedCitation } from "./itemCreator";
import { ImportProgressHandler, parseCitation } from "./llmClient";
import {
  addAbortListener,
  createAbortError,
  createCompatibleAbortController,
  getAbortSignalForFetch,
  isAbortError,
  isSignalAborted,
} from "../utils/abort";
import { applyApiKeyHeaders, applyOpenAlexApiKey } from "../utils/apiKeys";
import { fetchS2, isS2RateLimitError } from "../utils/s2Request";

export type MetadataSource =
  | "doi"
  | "crossref"
  | "semantic-scholar"
  | "openalex"
  | "llm"
  | "bibtex";

export interface MetadataResolutionResult {
  parsed: ParsedCitation;
  source: MetadataSource | "multi-source";
  sources: MetadataSource[];
  identifiers: {
    doi?: string;
    pmid?: string;
    arxiv?: string;
  };
}

interface IdentifierSet {
  doi?: string;
  pmid?: string;
  arxiv?: string;
}

const CROSSREF_BASE_URL = "https://api.crossref.org/works";
const S2_BASE_URL = "https://api.semanticscholar.org/graph/v1";
const OPENALEX_BASE_URL = "https://api.openalex.org/works";
const METADATA_FETCH_TIMEOUT_MS = 10000;

const S2_PAPER_FIELDS = [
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

export function extractMetadataIdentifiers(text: string): IdentifierSet {
  return {
    doi: extractDOI(text) || undefined,
    pmid: extractPMID(text) || undefined,
    arxiv: extractArxivId(text) || undefined,
  };
}

export async function resolveMetadataFromText(
  text: string,
  initialParsed: ParsedCitation | null,
  onProgress?: ImportProgressHandler,
  signal?: AbortSignal,
  options: { useLLMFallback?: boolean } = {},
): Promise<MetadataResolutionResult | null> {
  const identifiers = {
    ...extractMetadataIdentifiers(text),
    doi:
      normalizeDOI(initialParsed?.doi || "") || extractDOI(text) || undefined,
  };

  if (identifiers.doi) {
    onProgress?.("metadata-identifier-detected", {
      type: "DOI",
      value: identifiers.doi,
    });
  }
  if (identifiers.pmid) {
    onProgress?.("metadata-identifier-detected", {
      type: "PMID",
      value: identifiers.pmid,
    });
  }
  if (identifiers.arxiv) {
    onProgress?.("metadata-identifier-detected", {
      type: "arXiv",
      value: identifiers.arxiv,
    });
  }

  const candidates: Array<{ source: MetadataSource; parsed: ParsedCitation }> =
    [];
  if (initialParsed) {
    candidates.push({ source: "bibtex", parsed: initialParsed });
  }

  if (identifiers.doi) {
    await addCandidate(
      candidates,
      "doi",
      () => fetchParsedCitationFromDOI(identifiers.doi!, onProgress, signal),
      onProgress,
    );
    await addCandidate(
      candidates,
      "crossref",
      () => fetchCrossrefByDOI(identifiers.doi!, signal),
      onProgress,
    );
    await addCandidate(
      candidates,
      "semantic-scholar",
      () => fetchSemanticScholarById("DOI", identifiers.doi!, signal),
      onProgress,
    );
    await addCandidate(
      candidates,
      "openalex",
      () => fetchOpenAlexByDOI(identifiers.doi!, signal),
      onProgress,
    );
  }

  if (identifiers.pmid) {
    await addCandidate(
      candidates,
      "semantic-scholar",
      () => fetchSemanticScholarById("PMID", identifiers.pmid!, signal),
      onProgress,
    );
  }

  if (identifiers.arxiv) {
    await addCandidate(
      candidates,
      "semantic-scholar",
      () => fetchSemanticScholarById("ARXIV", identifiers.arxiv!, signal),
      onProgress,
    );
  }

  if (!identifiers.doi && !identifiers.pmid && !identifiers.arxiv) {
    await addCandidate(
      candidates,
      "crossref",
      () => searchCrossref(text, signal),
      onProgress,
    );
    await addCandidate(
      candidates,
      "semantic-scholar",
      () => searchSemanticScholar(text, signal),
      onProgress,
    );
    await addCandidate(
      candidates,
      "openalex",
      () => searchOpenAlex(text, signal),
      onProgress,
    );
  }

  if (options.useLLMFallback && !hasUsableMetadata(candidates)) {
    onProgress?.("metadata-llm-fallback");
    const llmParsed = await parseCitation(text, onProgress, signal);
    if (llmParsed) {
      candidates.push({ source: "llm", parsed: llmParsed });
      const llmDoi = normalizeDOI(llmParsed.doi || "");
      if (llmDoi && !identifiers.doi) {
        identifiers.doi = llmDoi;
        await addCandidate(
          candidates,
          "doi",
          () => fetchParsedCitationFromDOI(llmDoi, onProgress, signal),
          onProgress,
        );
        await addCandidate(
          candidates,
          "crossref",
          () => fetchCrossrefByDOI(llmDoi, signal),
          onProgress,
        );
        await addCandidate(
          candidates,
          "semantic-scholar",
          () => fetchSemanticScholarById("DOI", llmDoi, signal),
          onProgress,
        );
        await addCandidate(
          candidates,
          "openalex",
          () => fetchOpenAlexByDOI(llmDoi, signal),
          onProgress,
        );
      }
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  const sources = unique(candidates.map((candidate) => candidate.source));
  return {
    parsed: mergeParsedCitations(
      candidates.map((candidate) => candidate.parsed),
    ),
    source: sources.length > 1 ? "multi-source" : sources[0],
    sources,
    identifiers,
  };
}

async function addCandidate(
  candidates: Array<{ source: MetadataSource; parsed: ParsedCitation }>,
  source: MetadataSource,
  getter: () => Promise<ParsedCitation | null>,
  onProgress?: ImportProgressHandler,
): Promise<void> {
  try {
    onProgress?.("metadata-source-query", { source: getSourceLabel(source) });
    const parsed = await getter();
    if (parsed?.title || parsed?.doi) {
      candidates.push({ source, parsed });
      onProgress?.("metadata-source-hit", { source: getSourceLabel(source) });
    } else {
      onProgress?.("metadata-source-miss", { source: getSourceLabel(source) });
    }
  } catch (error: any) {
    if (isAbortError(error)) {
      throw error;
    }
    if (isS2RateLimitError(error)) {
      onProgress?.("metadata-source-rate-limited", {
        source: getSourceLabel(source),
        message: error.message,
      });
      return;
    }
    const message = error.message || String(error);
    onProgress?.(
      /timed out/i.test(message)
        ? "metadata-source-timeout"
        : "metadata-source-error",
      {
        source: getSourceLabel(source),
        message,
      },
    );
  }
}

function hasUsableMetadata(
  candidates: Array<{ source: MetadataSource; parsed: ParsedCitation }>,
): boolean {
  return candidates.some(
    (candidate) => candidate.parsed.title && candidate.source !== "bibtex",
  );
}

async function fetchJSON<T>(url: string, signal?: AbortSignal): Promise<T> {
  const requestURL = applyOpenAlexApiKey(url);
  const response = await fetchWithTimeout(
    (timedSignal) =>
      fetch(requestURL, {
        headers: applyApiKeyHeaders(requestURL, {
          Accept: "application/json",
        }),
        signal: timedSignal,
      }),
    signal,
    METADATA_FETCH_TIMEOUT_MS,
    getURLHost(requestURL),
  );
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${text.slice(0, 500)}`);
  }
  return JSON.parse(text) as T;
}

/**
 * Semantic Scholar requests go through the shared throttle/backoff (see
 * utils/s2Request). retries: 0 means that while S2 is rate-limited we skip it
 * and let Crossref / OpenAlex / the LLM cover the item instead of burning
 * requests against the penalty window.
 */
async function fetchS2JSON<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetchS2(url, {}, { signal, retries: 0 });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${text.slice(0, 500)}`);
  }
  return JSON.parse(text) as T;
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
    if (timedOut && isAbortError(error)) {
      throw new Error(`${label} request timed out after ${timeoutMs / 1000}s`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    removeAbortListener();
  }
}

function getURLHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "metadata source";
  }
}

async function fetchCrossrefByDOI(
  doi: string,
  signal?: AbortSignal,
): Promise<ParsedCitation | null> {
  const data = await fetchJSON<any>(
    `${CROSSREF_BASE_URL}/${encodeURIComponent(doi)}`,
    signal,
  );
  return data?.message ? crossrefWorkToParsed(data.message) : null;
}

async function searchCrossref(
  query: string,
  signal?: AbortSignal,
): Promise<ParsedCitation | null> {
  if (query.trim().length < 20) return null;
  const url = `${CROSSREF_BASE_URL}?query.bibliographic=${encodeURIComponent(
    query.trim().slice(0, 600),
  )}&rows=1`;
  const data = await fetchJSON<any>(url, signal);
  const item = data?.message?.items?.[0];
  return item ? crossrefWorkToParsed(item) : null;
}

function crossrefWorkToParsed(work: any): ParsedCitation {
  const dateParts =
    work.published?.["date-parts"]?.[0] ||
    work["published-print"]?.["date-parts"]?.[0] ||
    work["published-online"]?.["date-parts"]?.[0] ||
    work.issued?.["date-parts"]?.[0] ||
    [];
  return {
    itemType: crossrefTypeToItemType(work.type || ""),
    title: firstString(work.title),
    authors: Array.isArray(work.author)
      ? work.author.map((author: any) => ({
          firstName: author.given || "",
          lastName: author.family || author.name || "",
          creatorType: "author",
        }))
      : [],
    date: dateParts.length ? dateParts.filter(Boolean).join("-") : "",
    publicationTitle:
      firstString(work["container-title"]) || firstString(work.event?.name),
    volume: work.volume || "",
    issue: work.issue || "",
    pages: work.page || "",
    doi: normalizeDOI(work.DOI || ""),
    url: work.URL || "",
    abstractNote: stripTags(work.abstract || ""),
    publisher: work.publisher || "",
    place: "",
    extra: [
      work.ISBN?.length ? `ISBN: ${work.ISBN.join("; ")}` : "",
      work.ISSN?.length ? `ISSN: ${work.ISSN.join("; ")}` : "",
      "Source: Crossref",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

async function fetchSemanticScholarById(
  idType: "DOI" | "PMID" | "ARXIV",
  id: string,
  signal?: AbortSignal,
): Promise<ParsedCitation | null> {
  const paperId = `${idType}:${encodeURIComponent(id)}`;
  const data = await fetchS2JSON<any>(
    `${S2_BASE_URL}/paper/${paperId}?fields=${encodeURIComponent(
      S2_PAPER_FIELDS,
    )}`,
    signal,
  );
  return data?.paperId || data?.title
    ? semanticScholarPaperToParsed(data)
    : null;
}

async function searchSemanticScholar(
  query: string,
  signal?: AbortSignal,
): Promise<ParsedCitation | null> {
  if (query.trim().length < 20) return null;
  // Rate limiting / 429 backoff is handled by the shared fetchS2 throttle.
  const data = await fetchS2JSON<any>(
    `${S2_BASE_URL}/paper/search?query=${encodeURIComponent(
      query.trim().slice(0, 400),
    )}&limit=1&fields=${encodeURIComponent(S2_PAPER_FIELDS)}`,
    signal,
  );
  const paper = data?.data?.[0];
  return paper ? semanticScholarPaperToParsed(paper) : null;
}

function semanticScholarPaperToParsed(paper: any): ParsedCitation {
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
    paper.citationCount !== undefined
      ? `Semantic Scholar Citations: ${paper.citationCount}`
      : "",
    "Source: Semantic Scholar",
  ].filter(Boolean);
  return {
    itemType: semanticScholarItemType(publicationTypes, paper),
    title: paper.title || "",
    authors: (paper.authors || []).map((author: any) =>
      parseAuthorName(author.name || ""),
    ),
    date: paper.publicationDate || (paper.year ? String(paper.year) : ""),
    publicationTitle,
    volume: paper.journal?.volume || "",
    issue: "",
    pages: paper.journal?.pages || "",
    doi: normalizeDOI(externalIds.DOI || ""),
    url: paper.url || "",
    abstractNote: paper.abstract || "",
    publisher: "",
    place: "",
    extra: extraParts.join("\n"),
  };
}

async function fetchOpenAlexByDOI(
  doi: string,
  signal?: AbortSignal,
): Promise<ParsedCitation | null> {
  const openAlexId = encodeURIComponent(`https://doi.org/${doi}`);
  const data = await fetchJSON<any>(
    `${OPENALEX_BASE_URL}/${openAlexId}`,
    signal,
  );
  return data?.id || data?.title ? openAlexWorkToParsed(data) : null;
}

async function searchOpenAlex(
  query: string,
  signal?: AbortSignal,
): Promise<ParsedCitation | null> {
  if (query.trim().length < 20) return null;
  const data = await fetchJSON<any>(
    `${OPENALEX_BASE_URL}?search=${encodeURIComponent(
      query.trim().slice(0, 400),
    )}&per-page=1`,
    signal,
  );
  const work = data?.results?.[0];
  return work ? openAlexWorkToParsed(work) : null;
}

function openAlexWorkToParsed(work: any): ParsedCitation {
  const location = work.primary_location || work.best_oa_location || {};
  const source = location.source || {};
  const biblio = work.biblio || {};
  const pages =
    biblio.first_page && biblio.last_page
      ? `${biblio.first_page}-${biblio.last_page}`
      : biblio.first_page || "";
  return {
    itemType: openAlexTypeToItemType(work.type || ""),
    title: work.title || work.display_name || "",
    authors: Array.isArray(work.authorships)
      ? work.authorships.map((authorship: any) =>
          parseAuthorName(authorship.author?.display_name || ""),
        )
      : [],
    date: work.publication_date || (work.publication_year || "").toString(),
    publicationTitle: source.display_name || "",
    volume: biblio.volume || "",
    issue: biblio.issue || "",
    pages,
    doi: normalizeDOI(work.doi || work.ids?.doi || ""),
    url: work.doi || location.landing_page_url || work.id || "",
    abstractNote: reconstructOpenAlexAbstract(work.abstract_inverted_index),
    publisher: source.host_organization_name || "",
    place: "",
    extra: [
      work.id ? `OpenAlex: ${work.id}` : "",
      work.ids?.pmid ? `PMID: ${String(work.ids.pmid).split("/").pop()}` : "",
      "Source: OpenAlex",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

function mergeParsedCitations(citations: ParsedCitation[]): ParsedCitation {
  const merged = emptyParsedCitation();
  for (const citation of citations) {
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
      if (key === "authors" || key === "extra") continue;
      if (!String(merged[key] || "").trim() && citation[key]) {
        (merged as any)[key] = citation[key];
      }
    }
    if (merged.authors.length === 0 && citation.authors?.length) {
      merged.authors = citation.authors;
    }
  }
  merged.extra = unique(
    citations.flatMap((citation) =>
      String(citation.extra || "")
        .split(/\n+/)
        .filter(Boolean),
    ),
  ).join("\n");
  return merged;
}

function emptyParsedCitation(): ParsedCitation {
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

function normalizeDOI(value: string): string {
  return value
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "");
}

function extractDOI(text: string): string | null {
  const match = text.match(/\b10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+/);
  return match ? normalizeDOI(match[0].replace(/[.,;)\]]+$/, "")) : null;
}

function extractPMID(text: string): string | null {
  const match = text.match(/\bPMID\s*:?\s*(\d{6,9})\b/i);
  return match ? match[1] : null;
}

function extractArxivId(text: string): string | null {
  const match = text.match(
    /(?:arXiv:\s*|arxiv\.org\/(?:abs|pdf)\/)([a-z-]+\/\d{7}|\d{4}\.\d{4,5})(v\d+)?/i,
  );
  return match ? `${match[1]}${match[2] || ""}` : null;
}

function crossrefTypeToItemType(type: string): string {
  if (type.includes("proceedings")) return "conferencePaper";
  if (type.includes("book-chapter")) return "bookSection";
  if (type.includes("book")) return "book";
  if (type.includes("posted-content")) return "preprint";
  if (type.includes("dissertation")) return "thesis";
  if (type.includes("report")) return "report";
  return "journalArticle";
}

function semanticScholarItemType(types: string[], paper: any): string {
  const normalized = types.map((type) => type.toLowerCase());
  if (normalized.some((type) => type.includes("conference"))) {
    return "conferencePaper";
  }
  if (normalized.some((type) => type.includes("booksection"))) {
    return "bookSection";
  }
  if (normalized.some((type) => type.includes("book"))) return "book";
  if (paper.venue || paper.publicationVenue || paper.journal) {
    return "journalArticle";
  }
  return "preprint";
}

function openAlexTypeToItemType(type: string): string {
  if (type.includes("book-chapter")) return "bookSection";
  if (type.includes("book")) return "book";
  if (type.includes("dissertation")) return "thesis";
  if (type.includes("preprint")) return "preprint";
  if (type.includes("report")) return "report";
  return "journalArticle";
}

function parseAuthorName(name: string) {
  const trimmed = name.trim();
  if (!trimmed) return { firstName: "", lastName: "", creatorType: "author" };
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

function reconstructOpenAlexAbstract(index: Record<string, number[]>): string {
  if (!index) return "";
  const words: string[] = [];
  for (const [word, positions] of Object.entries(index)) {
    for (const position of positions) {
      words[position] = word;
    }
  }
  return words.filter(Boolean).join(" ");
}

function stripTags(value: string): string {
  return value.replace(/<[^>]+>/g, "").trim();
}

function firstString(value: any): string {
  return Array.isArray(value) ? value[0] || "" : value || "";
}

function unique<T>(values: T[]): T[] {
  return Array.from(new Set(values.filter(Boolean)));
}

function getSourceLabel(source: MetadataSource): string {
  switch (source) {
    case "doi":
      return "doi.org";
    case "crossref":
      return "Crossref";
    case "semantic-scholar":
      return "Semantic Scholar";
    case "openalex":
      return "OpenAlex";
    case "llm":
      return "LLM";
    case "bibtex":
      return "BibTeX";
    default:
      return source;
  }
}
