import { getPref } from "./prefs";
import {
  createAbortError,
  createCompatibleAbortController,
  getAbortSignalForFetch,
  isAbortError,
} from "./abort";

const OPENALEX_HOST = "api.openalex.org";
const SEMANTIC_SCHOLAR_HOST = "api.semanticscholar.org";

export function getSemanticScholarApiKey(): string {
  return (getPref("semanticScholarApiKey") ?? "").trim();
}

export function getOpenAlexApiKey(): string {
  return (getPref("openalexApiKey") ?? "").trim();
}

/**
 * Appends the OpenAlex `api_key` query parameter when a key is configured.
 * The key is optional: it is only needed for premium rate limits, anonymous
 * access works for normal use. See https://openalex.org/premium
 */
export function applyOpenAlexApiKey(url: string): string {
  const apiKey = getOpenAlexApiKey();
  if (!apiKey || getURLHost(url) !== OPENALEX_HOST) {
    return url;
  }
  try {
    const parsed = new URL(url);
    parsed.searchParams.set("api_key", apiKey);
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * Adds the Semantic Scholar `x-api-key` header when a key is configured.
 * A free key provides dedicated rate limits instead of the shared anonymous
 * pool (which frequently responds with HTTP 429). Set it last so it wins over
 * caller-supplied headers.
 * See https://www.semanticscholar.org/product/api
 */
export function applyApiKeyHeaders(
  url: string,
  headers: Record<string, string>,
): Record<string, string> {
  const apiKey = getSemanticScholarApiKey();
  if (apiKey && getURLHost(url) === SEMANTIC_SCHOLAR_HOST) {
    headers["x-api-key"] = apiKey;
  }
  return headers;
}

function getURLHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

export type ApiKeyVerifyResult =
  | { ok: true }
  | {
      ok: false;
      kind: "invalid" | "rate-limited" | "http" | "network";
      status?: number;
      message?: string;
    };

const S2_VERIFY_URL =
  "https://api.semanticscholar.org/graph/v1/paper/DOI:10.1038/nature12373?fields=title";
const OPENALEX_VERIFY_URL =
  "https://api.openalex.org/works?search=drosophila&per-page=1";

/**
 * Checks that a Semantic Scholar key is accepted by the API. A 404 for the
 * probe paper still proves the key passed authentication (invalid keys fail
 * with 401/403).
 */
export async function verifySemanticScholarKey(
  apiKey: string,
  timeoutMs = 10000,
): Promise<ApiKeyVerifyResult> {
  try {
    const response = await requestWithTimeout(
      S2_VERIFY_URL,
      { headers: { Accept: "application/json", "x-api-key": apiKey } },
      timeoutMs,
    );
    if (response.ok || response.status === 404) {
      return { ok: true };
    }
    return classifyVerificationFailure(response.status);
  } catch (error: any) {
    return networkFailure(error);
  }
}

/** Checks that an OpenAlex key is accepted (`api_key` query parameter). */
export async function verifyOpenAlexKey(
  apiKey: string,
  timeoutMs = 10000,
): Promise<ApiKeyVerifyResult> {
  try {
    const url = new URL(OPENALEX_VERIFY_URL);
    url.searchParams.set("api_key", apiKey);
    const response = await requestWithTimeout(
      url.toString(),
      { headers: { Accept: "application/json" } },
      timeoutMs,
    );
    if (response.ok) {
      return { ok: true };
    }
    return classifyVerificationFailure(response.status);
  } catch (error: any) {
    return networkFailure(error);
  }
}

function classifyVerificationFailure(status: number): ApiKeyVerifyResult {
  if (status === 401 || status === 403) {
    return { ok: false, kind: "invalid", status };
  }
  if (status === 429) {
    return { ok: false, kind: "rate-limited", status };
  }
  return { ok: false, kind: "http", status };
}

function networkFailure(error: unknown): ApiKeyVerifyResult {
  const message = error instanceof Error ? error.message : String(error);
  return { ok: false, kind: "network", message };
}

async function requestWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = createCompatibleAbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: getAbortSignalForFetch(controller.signal),
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw createAbortError("Request timed out.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
