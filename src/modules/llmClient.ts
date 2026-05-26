import { getPref } from "../utils/prefs";
import {
  addAbortListener,
  createAbortError,
  createCompatibleAbortController,
  getAbortSignalForFetch,
  isAbortError,
  isSignalAborted,
} from "../utils/abort";

export type ImportProgressHandler = (
  stage: string,
  data?: Record<string, unknown>,
) => void;

export interface LLMConnectionConfig {
  endpoint: string;
  apiKey: string;
  model: string;
}

export interface LLMConnectionTestResult {
  ok: boolean;
  status?: number;
  statusText?: string;
  message: string;
  detail?: string;
}

interface Author {
  firstName: string;
  lastName: string;
  creatorType: string;
}

interface ParsedCitation {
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

const SYSTEM_PROMPT = `You are a citation parser. Extract structured bibliographic data from the given text.

Return a JSON object with these fields (use empty strings for missing data):
- itemType: one of "journalArticle", "book", "bookSection", "conferencePaper", "thesis", "report", "preprint", "webpage", "blogPost", "document"
- title: full title of the work
- authors: array of {firstName, lastName, creatorType: "author"} (for editors use "editor")
- date: year as string, e.g. "2020"
- publicationTitle: journal name, book title, or conference name
- volume: volume number as string
- issue: issue number as string
- pages: page range, e.g. "123-130"
- doi: DOI without URL prefix, e.g. "10.1038/nature12373"
- url: full URL if available
- abstractNote: abstract text if present in the input
- publisher: publisher name
- place: place of publication
- extra: any other useful info (ISBN, arXiv ID, etc.)

Map the citation to the most specific itemType. For arXiv preprints, use "preprint" or "journalArticle" based on context.

Return only the final JSON object in message.content. Do not put the answer in reasoning_content.`;

const LLM_CONNECTION_TIMEOUT_MS = 45000;
const LLM_PARSE_TIMEOUT_MS = 90000;

function getLLMConfig(config?: Partial<LLMConnectionConfig>): LLMConnectionConfig {
  return {
    endpoint: (config?.endpoint ?? getPref("llmEndpoint") ?? "").trim(),
    apiKey: (config?.apiKey ?? getPref("llmApiKey") ?? "").trim(),
    model: (config?.model ?? getPref("llmModel") ?? "").trim(),
  };
}

function getMissingConfigMessage({
  endpoint,
  apiKey,
  model,
}: LLMConnectionConfig): string | null {
  const missing: string[] = [];
  if (!endpoint) missing.push("endpoint");
  if (!apiKey) missing.push("API key");
  if (!model) missing.push("model");
  return missing.length > 0 ? `Missing ${missing.join(", ")}` : null;
}

function trimResponseText(text: string): string {
  return text.trim().slice(0, 8000);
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
    rejectTimeout(new Error(`${label} timed out after ${timeoutMs / 1000}s`));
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
      throw new Error(`${label} timed out after ${timeoutMs / 1000}s`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    removeAbortListener();
  }
}

export async function testLLMConnection(
  config?: Partial<LLMConnectionConfig>,
  onProgress?: ImportProgressHandler,
): Promise<LLMConnectionTestResult> {
  const llmConfig = getLLMConfig(config);
  const missingMessage = getMissingConfigMessage(llmConfig);
  if (missingMessage) {
    return {
      ok: false,
      message: missingMessage,
    };
  }

  const { endpoint, apiKey, model } = llmConfig;


  onProgress?.("connection-request", { endpoint, model });
  const response = await fetchWithTimeout(
    (signal) =>
      fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        signal,
        body: JSON.stringify({
          model,
          messages: [
            {
              role: "user",
              content:
                'Connectivity test. Reply with exactly: {"ok":true}',
            },
          ],
          max_tokens: 256,
          temperature: 0,
        }),
      }),
    undefined,
    LLM_CONNECTION_TIMEOUT_MS,
    "LLM connection test",
  );

  onProgress?.("connection-response", {
    status: response.status,
    statusText: response.statusText,
  });

  const bodyText = await response.text();
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      statusText: response.statusText,
      message: `HTTP ${response.status}: ${response.statusText}`,
      detail: trimResponseText(bodyText),
    };
  }

  onProgress?.("connection-parse-response");
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data: any = JSON.parse(bodyText);
    const choice = data.choices?.[0];
    const message = choice?.message;
    if (!Array.isArray(data.choices) || !message) {
      return {
        ok: false,
        status: response.status,
        statusText: response.statusText,
        message:
          "HTTP request succeeded, but response is not an OpenAI-compatible chat completion.",
        detail: trimResponseText(bodyText),
      };
    }

    return {
      ok: true,
      status: response.status,
      statusText: response.statusText,
      message: "OK",
      detail: trimResponseText(
        message.content ||
          `OpenAI-compatible chat completion response received. finish_reason=${choice.finish_reason || ""}`,
      ),
    };
  } catch (error: any) {
    return {
      ok: false,
      status: response.status,
      statusText: response.statusText,
      message: `Failed to parse JSON response: ${error.message || String(error)}`,
      detail: trimResponseText(bodyText),
    };
  }
}

export async function parseCitation(
  text: string,
  onProgress?: ImportProgressHandler,
  signal?: AbortSignal,
): Promise<ParsedCitation | null> {
  onProgress?.("llm-config");
  const { endpoint, apiKey, model } = getLLMConfig();

  if (!endpoint || !apiKey) {
    throw new Error(
      "LLM API not configured. Please set endpoint and API key in preferences.",
    );
  }


  onProgress?.("llm-request", { endpoint, model });
  const response = await fetchWithTimeout(
    (timedSignal) =>
      fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        signal: timedSignal,
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: text },
          ],
          response_format: { type: "json_object" },
          max_tokens: 4000,
          temperature: 0,
        }),
      }),
    signal,
    LLM_PARSE_TIMEOUT_MS,
    "LLM parse",
  );

  onProgress?.("llm-response", {
    status: response.status,
    statusText: response.statusText,
  });
  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`LLM API error ${response.status}: ${errText}`);
  }

  onProgress?.("llm-read-response");
  const responseText = await response.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: any = JSON.parse(responseText);
  const choice = data.choices?.[0];
  const message = choice?.message;
  const content = message?.content;
  if (!content) {
    throw new Error(
      [
        "Empty response from LLM API message.content.",
        choice?.finish_reason ? `finish_reason=${choice.finish_reason}.` : "",
        message?.reasoning_content
          ? `reasoning_content=${String(message.reasoning_content).slice(0, 1000)}`
          : "",
        `raw_response=${trimResponseText(responseText)}`,
      ]
        .filter(Boolean)
        .join(" "),
    );
  }

  onProgress?.("llm-parse-json");
  const parsed = JSON.parse(content);
  return {
    itemType: parsed.itemType || "journalArticle",
    title: parsed.title || "",
    authors: Array.isArray(parsed.authors) ? parsed.authors : [],
    date: parsed.date || "",
    publicationTitle: parsed.publicationTitle || "",
    volume: parsed.volume || "",
    issue: parsed.issue || "",
    pages: parsed.pages || "",
    doi: parsed.doi || "",
    url: parsed.url || "",
    abstractNote: parsed.abstractNote || "",
    publisher: parsed.publisher || "",
    place: parsed.place || "",
    extra: parsed.extra || "",
  };
}
