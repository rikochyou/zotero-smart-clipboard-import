import { testLLMConnection } from "./llmClient";
import { getString } from "../utils/locale";
import { setPref } from "../utils/prefs";
import {
  verifyOpenAlexKey,
  verifySemanticScholarKey,
  type ApiKeyVerifyResult,
} from "../utils/apiKeys";

const TEST_BUTTON_SUFFIX = "testConnection";
const COPY_LOG_BUTTON_SUFFIX = "copyConnectionLog";
const TEST_STATUS_SUFFIX = "testConnectionStatus";
const TEST_API_KEYS_BUTTON_SUFFIX = "testApiKeys";
const TEST_API_KEYS_STATUS_SUFFIX = "testApiKeysStatus";

export function registerPrefsScripts(_window: Window) {
  if (!addon.data.prefs) {
    addon.data.prefs = {
      window: _window,
      columns: [],
      rows: [],
    };
  } else {
    addon.data.prefs.window = _window;
  }

  bindConnectionTest(_window);
  bindCopyLog(_window);
  bindApiKeysTest(_window);
}

function prefElementID(key: string): string {
  return `zotero-prefpane-${addon.data.config.addonRef}-${key}`;
}

function getInput(window: Window, key: string): HTMLInputElement | null {
  return window.document.getElementById(
    prefElementID(key),
  ) as HTMLInputElement | null;
}

function getStatus(window: Window): HTMLTextAreaElement | null {
  return window.document.getElementById(
    prefElementID(TEST_STATUS_SUFFIX),
  ) as HTMLTextAreaElement | null;
}

function appendStatus(
  window: Window,
  message: string,
  type: "info" | "success" | "fail" = "info",
) {
  const status = getStatus(window);
  if (!status) {
    return;
  }

  const now = new Date().toLocaleTimeString();
  const prefix =
    type === "success" ? "[OK]" : type === "fail" ? "[ERROR]" : "[INFO]";
  status.value += `${status.value ? "\n" : ""}${now} ${prefix} ${message}`;
  status.scrollTop = status.scrollHeight;
  status.style.color =
    type === "success"
      ? "var(--accent-green, #168038)"
      : type === "fail"
        ? "var(--accent-red, #d70022)"
        : "";
}

function resetStatus(window: Window) {
  const status = getStatus(window);
  if (status) {
    status.value = "";
    status.style.color = "";
  }
}

function bindConnectionTest(window: Window) {
  const button = window.document.getElementById(
    prefElementID(TEST_BUTTON_SUFFIX),
  ) as HTMLButtonElement | null;
  if (!button || button.dataset.smartClipboardImportBound === "true") {
    return;
  }

  button.dataset.smartClipboardImportBound = "true";
  button.addEventListener(
    "click",
    () => void runConnectionTest(window, button),
  );
}

function bindCopyLog(window: Window) {
  const button = window.document.getElementById(
    prefElementID(COPY_LOG_BUTTON_SUFFIX),
  ) as HTMLButtonElement | null;
  if (!button || button.dataset.smartClipboardImportBound === "true") {
    return;
  }

  button.dataset.smartClipboardImportBound = "true";
  button.addEventListener("click", () => {
    const log = getStatus(window)?.value || "";
    if (!log.trim()) {
      appendStatus(window, getString("connection-test-copy-empty"), "fail");
      return;
    }
    copyTextToClipboard(log);
    appendStatus(window, getString("connection-test-copy-success"), "success");
  });
}

function copyTextToClipboard(text: string) {
  try {
    Zotero.Utilities.Internal.copyTextToClipboard(text);
  } catch {
    new ztoolkit.Clipboard().addText(text, "text/plain").copy();
  }
}

async function runConnectionTest(window: Window, button: HTMLButtonElement) {
  resetStatus(window);

  const endpoint = getInput(window, "llmEndpoint")?.value.trim() || "";
  const apiKey = getInput(window, "llmApiKey")?.value.trim() || "";
  const model = getInput(window, "llmModel")?.value.trim() || "";

  if (!endpoint || !apiKey || !model) {
    appendStatus(window, getString("connection-test-missing-config"), "fail");
    return;
  }

  setPref("llmEndpoint", endpoint);
  setPref("llmApiKey", apiKey);
  setPref("llmModel", model);

  button.disabled = true;
  appendStatus(window, getString("connection-test-starting"));
  appendStatus(window, getString("connection-test-settings-saved"));

  try {
    const result = await testLLMConnection(
      { endpoint, apiKey, model },
      (stage, data) => {
        switch (stage) {
          case "connection-request":
            appendStatus(
              window,
              getString("connection-test-sending", {
                args: { model: String(data?.model || "") },
              }),
            );
            break;
          case "connection-response":
            appendStatus(
              window,
              getString("connection-test-response", {
                args: {
                  status: String(data?.status || ""),
                  statusText: String(data?.statusText || ""),
                },
              }),
            );
            break;
          case "connection-parse-response":
            appendStatus(window, getString("connection-test-parsing"));
            break;
          default:
            break;
        }
      },
    );

    if (result.ok) {
      appendStatus(window, getString("connection-test-success"), "success");
      return;
    }

    appendStatus(
      window,
      getString("connection-test-failed", {
        args: { message: result.message },
      }),
      "fail",
    );

    if (result.status === 404) {
      appendStatus(window, getString("connection-test-404-hint"), "fail");
    }

    if (result.detail) {
      appendStatus(
        window,
        getString("connection-test-detail", {
          args: { detail: result.detail },
        }),
        "fail",
      );
    }
  } catch (error: any) {
    appendStatus(
      window,
      getString("connection-test-failed", {
        args: { message: error.message || String(error) },
      }),
      "fail",
    );
  } finally {
    button.disabled = false;
  }
}

function bindApiKeysTest(window: Window) {
  const button = window.document.getElementById(
    prefElementID(TEST_API_KEYS_BUTTON_SUFFIX),
  ) as HTMLButtonElement | null;
  if (!button || button.dataset.smartClipboardImportBound === "true") {
    return;
  }

  button.dataset.smartClipboardImportBound = "true";
  button.addEventListener("click", () => void runApiKeysTest(window, button));
}

function getApiKeysStatus(window: Window): HTMLInputElement | null {
  return window.document.getElementById(
    prefElementID(TEST_API_KEYS_STATUS_SUFFIX),
  ) as HTMLInputElement | null;
}

function setApiKeysStatus(
  window: Window,
  message: string,
  type: "info" | "success" | "fail" = "info",
) {
  const status = getApiKeysStatus(window);
  if (!status) {
    return;
  }
  status.value = message;
  status.style.color =
    type === "success"
      ? "var(--accent-green, #168038)"
      : type === "fail"
        ? "var(--accent-red, #d70022)"
        : "";
}

async function runApiKeysTest(window: Window, button: HTMLButtonElement) {
  const s2Key = getInput(window, "semanticScholarApiKey")?.value.trim() || "";
  const openAlexKey = getInput(window, "openalexApiKey")?.value.trim() || "";

  if (!s2Key && !openAlexKey) {
    setApiKeysStatus(window, getString("api-key-test-no-keys"), "fail");
    return;
  }

  setPref("semanticScholarApiKey", s2Key);
  setPref("openalexApiKey", openAlexKey);

  button.disabled = true;
  setApiKeysStatus(window, getString("api-key-test-running"));

  try {
    const parts: string[] = [];
    let failed = false;

    if (s2Key) {
      const result = await verifySemanticScholarKey(s2Key);
      parts.push(describeApiKeyResult("s2", result));
      failed = failed || !result.ok;
    }
    if (openAlexKey) {
      const result = await verifyOpenAlexKey(openAlexKey);
      parts.push(describeApiKeyResult("openalex", result));
      failed = failed || !result.ok;
    }

    setApiKeysStatus(window, parts.join("  "), failed ? "fail" : "success");
  } finally {
    button.disabled = false;
  }
}

function describeApiKeyResult(
  prefix: "s2" | "openalex",
  result: ApiKeyVerifyResult,
): string {
  if (result.ok) {
    return getString(`api-key-test-${prefix}-ok`);
  }
  switch (result.kind) {
    case "invalid":
      return getString(`api-key-test-${prefix}-invalid`, {
        args: { status: String(result.status || "") },
      });
    case "rate-limited":
      return getString(`api-key-test-${prefix}-ratelimited`);
    case "http":
      return getString(`api-key-test-${prefix}-http`, {
        args: { status: String(result.status || "") },
      });
    default:
      return getString(`api-key-test-${prefix}-network`, {
        args: { message: result.message || "" },
      });
  }
}
