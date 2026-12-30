type AbortListener = EventListenerOrEventListenerObject | null;

const FALLBACK_ABORT_SIGNAL_MARKER = "__smartClipboardFallbackAbortSignal";

interface FallbackAbortSignalShape {
  aborted: boolean;
  onabort: ((this: AbortSignal, ev: Event) => unknown) | null;
  addEventListener(
    type: string,
    listener: AbortListener,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: AbortListener,
    options?: boolean | EventListenerOptions,
  ): void;
  dispatchEvent(event: Event): boolean;
  [FALLBACK_ABORT_SIGNAL_MARKER]: true;
  __dispatchAbort(): void;
}

class FallbackAbortSignal implements FallbackAbortSignalShape {
  readonly [FALLBACK_ABORT_SIGNAL_MARKER] = true;
  aborted = false;
  onabort: ((this: AbortSignal, ev: Event) => unknown) | null = null;
  private listeners = new Set<AbortListener>();

  addEventListener(type: string, listener: AbortListener): void {
    if (type !== "abort" || !listener) return;
    this.listeners.add(listener);
  }

  removeEventListener(type: string, listener: AbortListener): void {
    if (type !== "abort" || !listener) return;
    this.listeners.delete(listener);
  }

  dispatchEvent(event: Event): boolean {
    if (event.type !== "abort") return true;
    for (const listener of Array.from(this.listeners)) {
      invokeAbortListener(listener, this, event);
    }
    return true;
  }

  __dispatchAbort(): void {
    if (this.aborted) return;
    this.aborted = true;
    const event = createAbortEvent(this);
    if (this.onabort) {
      invokeAbortListener(this.onabort, this, event);
    }
    this.dispatchEvent(event);
  }
}

class FallbackAbortController {
  readonly signal = new FallbackAbortSignal() as unknown as AbortSignal;

  abort(): void {
    (this.signal as unknown as FallbackAbortSignalShape).__dispatchAbort();
  }
}

export function createCompatibleAbortController(): AbortController {
  const Ctor = getAbortControllerConstructor();
  if (Ctor) {
    return new Ctor();
  }
  return new FallbackAbortController() as unknown as AbortController;
}

export function createAbortError(
  message = "The operation was aborted.",
): Error {
  const Ctor = getDOMExceptionConstructor();
  if (Ctor) {
    return new Ctor(message, "AbortError");
  }
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

export function getAbortSignalForFetch(
  signal: AbortSignal | undefined,
): AbortSignal | undefined {
  if (!signal || isFallbackAbortSignal(signal)) {
    return undefined;
  }

  // In Zotero's bootstrap sandbox, AbortController can be absent while a DOM
  // window still provides one. A cross-realm signal is useful for our own
  // cancellation chain, but some fetch implementations reject it at runtime.
  // Only pass same-global AbortSignal to fetch; otherwise timeout is enforced
  // by Promise.race and the underlying request is allowed to settle later.
  const GlobalAbortSignal = (globalThis as unknown as Record<string, unknown>)
    .AbortSignal;
  if (
    typeof GlobalAbortSignal === "function" &&
    signal instanceof (GlobalAbortSignal as new (...args: never[]) => unknown)
  ) {
    return signal;
  }

  return undefined;
}

export function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    String((error as { name?: unknown }).name) === "AbortError"
  );
}

export function isSignalAborted(signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted);
}

export function addAbortListener(
  signal: AbortSignal | undefined,
  listener: () => void,
): () => void {
  if (!signal?.addEventListener) {
    return () => undefined;
  }
  const abortListener = listener as EventListener;
  signal.addEventListener("abort", abortListener, { once: true });
  return () => signal.removeEventListener("abort", abortListener);
}

function isFallbackAbortSignal(signal: AbortSignal): boolean {
  return Boolean(
    (signal as unknown as Record<string, unknown>)[
      FALLBACK_ABORT_SIGNAL_MARKER
    ],
  );
}

function getAbortControllerConstructor(): (new () => AbortController) | null {
  const globalCtor = (globalThis as unknown as Record<string, unknown>)
    .AbortController;
  if (typeof globalCtor === "function") {
    return globalCtor as new () => AbortController;
  }

  const zoteroWindowCtor = getZoteroWindowGlobal("AbortController");
  if (typeof zoteroWindowCtor === "function") {
    return zoteroWindowCtor as new () => AbortController;
  }

  const hiddenWindowCtor = getHiddenDOMWindowGlobal("AbortController");
  if (typeof hiddenWindowCtor === "function") {
    return hiddenWindowCtor as new () => AbortController;
  }

  return null;
}

function getDOMExceptionConstructor():
  | (new (message?: string, name?: string) => DOMException)
  | null {
  const globalCtor = (globalThis as unknown as Record<string, unknown>)
    .DOMException;
  if (typeof globalCtor === "function") {
    return globalCtor as new (message?: string, name?: string) => DOMException;
  }

  const zoteroWindowCtor = getZoteroWindowGlobal("DOMException");
  if (typeof zoteroWindowCtor === "function") {
    return zoteroWindowCtor as new (
      message?: string,
      name?: string,
    ) => DOMException;
  }

  const hiddenWindowCtor = getHiddenDOMWindowGlobal("DOMException");
  if (typeof hiddenWindowCtor === "function") {
    return hiddenWindowCtor as new (
      message?: string,
      name?: string,
    ) => DOMException;
  }

  return null;
}

function getZoteroWindowGlobal(name: string): unknown {
  try {
    const win = Zotero.getMainWindow?.();
    return win ? (win as unknown as Record<string, unknown>)[name] : undefined;
  } catch {
    return undefined;
  }
}

function getHiddenDOMWindowGlobal(name: string): unknown {
  try {
    const appShellService = (
      (Components.classes as unknown as Record<string, unknown>)[
        "@mozilla.org/appshell/appShellService;1"
      ] as {
        getService(service: unknown): { hiddenDOMWindow?: Window };
      }
    ).getService(
      (Components.interfaces as unknown as Record<string, unknown>)
        .nsIAppShellService,
    );
    const win = appShellService.hiddenDOMWindow;
    return win ? (win as unknown as Record<string, unknown>)[name] : undefined;
  } catch {
    return undefined;
  }
}

function createAbortEvent(target: FallbackAbortSignal): Event {
  const EventCtor =
    ((globalThis as unknown as Record<string, unknown>).Event as
      | (new (type: string) => Event)
      | undefined) ??
    (getZoteroWindowGlobal("Event") as
      | (new (type: string) => Event)
      | undefined);

  if (typeof EventCtor === "function") {
    return new EventCtor("abort");
  }

  return {
    type: "abort",
    target,
    currentTarget: target,
  } as unknown as Event;
}

function invokeAbortListener(
  listener: AbortListener,
  signal: FallbackAbortSignal,
  event: Event,
): void {
  if (!listener) return;
  if (typeof listener === "function") {
    listener.call(signal as unknown as AbortSignal, event);
  } else if ("handleEvent" in listener) {
    (listener as { handleEvent(event: Event): void }).handleEvent(event);
  }
}
