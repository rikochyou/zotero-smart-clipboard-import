import { applyApiKeyHeaders } from "./apiKeys";
import {
  addAbortListener,
  createAbortError,
  createCompatibleAbortController,
  getAbortSignalForFetch,
  isAbortError,
  isSignalAborted,
} from "./abort";

/**
 * Shared client-side rate limiter for the Semantic Scholar Graph API.
 *
 * Empirical findings (measured against a real free API key, Dec 2026):
 *  - A valid key is accepted (an invalid key returns HTTP 403), and the
 *    documented introductory limit is 1 request/second across ALL endpoints.
 *  - In practice, bursting or spacing requests only ~1-2s apart still returns
 *    HTTP 429 a large fraction of the time. Once a 429 is triggered, the key
 *    enters a long penalty (~90s) during which even well-spaced requests keep
 *    failing. Spacing requests ~5s apart after a full cooldown was the most
 *    reliable cadence tested (7/8 success vs ~40% failure at 1-2s).
 *
 * Policy implemented here:
 *  - Serialize every S2 request through one queue and keep a generous minimum
 *    spacing between request starts so we do not trip the penalty in the first
 *    place.
 *  - On HTTP 429, open a GLOBAL cooldown with escalating backoff (30s -> 60s ->
 *    90s). While the cooldown is active we do NOT keep spending requests:
 *      * callers with `retries: 0` (metadata resolution, which has Crossref /
 *        OpenAlex / LLM to fall back on) skip S2 immediately;
 *      * callers with `retries > 0` (the S2-only author dialog) wait out the
 *        cooldown and retry.
 *  - A successful request resets the backoff level.
 */

const S2_MIN_SPACING_MS = 5000;
const S2_REQUEST_TIMEOUT_MS = 20000;
const S2_BACKOFF_BASE_MS = 30000;
const S2_BACKOFF_MAX_MS = 90000;
const S2_MAX_BACKOFF_LEVEL = 3;

export class S2RateLimitError extends Error {
  readonly cooldownMs: number;
  constructor(cooldownMs: number) {
    super(
      `Semantic Scholar is rate-limited (HTTP 429). Cooling down for ~${Math.round(
        cooldownMs / 1000,
      )}s before trying again.`,
    );
    this.name = "S2RateLimitError";
    this.cooldownMs = cooldownMs;
  }
}

export function isS2RateLimitError(error: unknown): error is S2RateLimitError {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "S2RateLimitError"
  );
}

// Global state shared by every S2 caller (metadata resolver + author dialog).
let queue: Promise<unknown> = Promise.resolve();
let nextSlotTime = 0;
let cooldownUntil = 0;
let backoffLevel = 0;

export interface S2RequestOptions {
  signal?: AbortSignal;
  /**
   * How many times to wait out a 429 cooldown and retry. 0 = skip S2 while
   * rate-limited (used when other metadata sources are available).
   */
  retries?: number;
}

/**
 * Performs a Semantic Scholar request through the shared throttle. Returns the
 * Response for the caller to inspect. Throws S2RateLimitError when the request
 * is skipped or still rate-limited after retries, and AbortError on cancel.
 */
export function fetchS2(
  url: string,
  init: RequestInit = {},
  options: S2RequestOptions = {},
): Promise<Response> {
  const run = queue.then(() => runThrottled(url, init, options));
  // Keep the queue alive regardless of whether this request succeeds.
  queue = run.catch(() => undefined);
  return run;
}

async function runThrottled(
  url: string,
  init: RequestInit,
  options: S2RequestOptions,
): Promise<Response> {
  const { signal } = options;
  const retries = Math.max(0, options.retries ?? 0);

  // While a cooldown is active, either wait it out (retry mode) or skip.
  const remainingCooldown = cooldownUntil - Date.now();
  if (remainingCooldown > 0) {
    if (retries === 0) {
      throw new S2RateLimitError(remainingCooldown);
    }
    await abortableDelay(remainingCooldown, signal);
  }

  let attempt = 0;
  for (;;) {
    if (isSignalAborted(signal)) {
      throw createAbortError();
    }

    // Enforce the minimum spacing between request starts.
    const spacingWait = nextSlotTime - Date.now();
    if (spacingWait > 0) {
      await abortableDelay(spacingWait, signal);
    }
    nextSlotTime = Date.now() + S2_MIN_SPACING_MS;

    const response = await fetchAttempt(url, init, signal);

    if (response.status !== 429) {
      // Success (or a non-rate-limit error the caller will handle): reset the
      // escalation so a later isolated 429 starts from the base backoff again.
      backoffLevel = 0;
      return response;
    }

    // HTTP 429: open/extend the global cooldown so we stop spending requests.
    backoffLevel = Math.min(backoffLevel + 1, S2_MAX_BACKOFF_LEVEL);
    const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
    const backoffMs = Math.min(
      S2_BACKOFF_MAX_MS,
      S2_BACKOFF_BASE_MS * 2 ** (backoffLevel - 1),
    );
    const cooldownMs = Math.max(retryAfterMs, backoffMs);
    cooldownUntil = Date.now() + cooldownMs;

    if (attempt >= retries) {
      throw new S2RateLimitError(cooldownMs);
    }
    attempt += 1;
    await abortableDelay(cooldownMs, signal);
  }
}

async function fetchAttempt(
  url: string,
  init: RequestInit,
  parentSignal?: AbortSignal,
): Promise<Response> {
  if (isSignalAborted(parentSignal)) {
    throw createAbortError();
  }
  const controller = createCompatibleAbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, S2_REQUEST_TIMEOUT_MS);
  const removeAbortListener = addAbortListener(parentSignal, () =>
    controller.abort(),
  );

  const headers = applyApiKeyHeaders(url, {
    Accept: "application/json",
    ...(init.headers as Record<string, string> | undefined),
  });

  try {
    return await fetch(url, {
      ...init,
      headers,
      signal: getAbortSignalForFetch(controller.signal),
    });
  } catch (error: any) {
    if (timedOut && isAbortError(error)) {
      throw new Error(
        `api.semanticscholar.org request timed out after ${
          S2_REQUEST_TIMEOUT_MS / 1000
        }s`,
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
    removeAbortListener();
  }
}

function parseRetryAfterMs(value: string | null): number {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds > 0) {
    return seconds * 1000;
  }
  const date = Date.parse(value);
  if (!Number.isNaN(date)) {
    return Math.max(0, date - Date.now());
  }
  return 0;
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (isSignalAborted(signal)) {
      reject(createAbortError());
      return;
    }
    const timer = setTimeout(() => {
      removeAbortListener();
      resolve();
    }, ms);
    const removeAbortListener = addAbortListener(signal, () => {
      clearTimeout(timer);
      reject(createAbortError());
    });
  });
}
