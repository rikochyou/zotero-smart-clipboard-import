import { getPref } from "./prefs";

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
