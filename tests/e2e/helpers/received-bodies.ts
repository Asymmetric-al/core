declare global {
  interface Window {
    __asymReceived?: PageCopy[];
    __asymAwaiting?: number;
  }
}

export type PageCopy = {
  method: string;
  url: string;
  status: number;
  text: string;
  done: boolean;
  error?: string;
};

export type ReceivedBody = { url: string; status: number } & (
  | { text: string }
  | { unread: string }
  | { leftWithItsDocument: true }
);

export function bodyFromPageCopy(
  response: { url: string; status: number },
  copy: PageCopy | undefined,
): ReceivedBody {
  if (!copy) {
    return { ...response, unread: "no copy of it in the page" };
  }

  if (copy.error !== undefined) {
    return { ...response, unread: `the page's read failed: ${copy.error}` };
  }

  if (!copy.done) {
    return { ...response, unread: "the page had not received it whole" };
  }

  return { ...response, text: copy.text };
}

export function copyFetchBodies() {
  if (window.__asymReceived) {
    return;
  }

  window.__asymReceived = [];
  window.__asymAwaiting = 0;
  const original = window.fetch.bind(window);

  const receive = async (input: RequestInfo | URL, init?: RequestInit) => {
    const counted = !new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    ).has("next-action");

    if (counted) {
      window.__asymAwaiting = (window.__asymAwaiting ?? 0) + 1;
    }

    let response: Response;

    try {
      response = await original(input, { ...init, signal: null });
    } finally {
      if (counted) {
        window.__asymAwaiting = (window.__asymAwaiting ?? 1) - 1;
      }
    }

    const copy: PageCopy = {
      method: (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase(),
      url: response.url,
      status: response.status,
      text: "",
      done: false,
    };

    window.__asymReceived?.push(copy);
    const reader = response.clone().body?.getReader();

    if (!reader) {
      copy.done = true;

      return response;
    }

    const decoder = new TextDecoder();

    const drain = async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();

          if (done) {
            break;
          }

          copy.text += decoder.decode(value, { stream: true });
        }
      } catch (error: unknown) {
        copy.error = error instanceof Error ? error.message : String(error);
      } finally {
        copy.done = true;
      }
    };

    drain().catch(() => undefined);

    return response;
  };

  window.fetch = async (input, init) => {
    const own = input instanceof Request ? input.signal : null;
    const signal = init?.signal === undefined ? own : init.signal;

    if (!signal) {
      return await receive(input, init);
    }

    signal.throwIfAborted();
    const cancelled = Promise.withResolvers<never>();
    signal.addEventListener("abort", () => cancelled.reject(signal.reason), {
      once: true,
    });

    const response = await Promise.race([
      receive(input, init),
      cancelled.promise,
    ]);

    for (const read of [
      "arrayBuffer",
      "blob",
      "formData",
      "json",
      "text",
    ] as const) {
      const whole = response[read].bind(response);
      Object.defineProperty(response, read, {
        value: () => Promise.race([whole(), cancelled.promise]),
      });
    }

    return response;
  };
}

export function trackOpenDocument<Call>() {
  const callerOf = new Map<Call, number>();
  let callingDocument = 0;
  let openDocument = 0;

  return {
    called: (call: Call) => {
      callerOf.set(call, callingDocument);
    },
    leaving: () => {
      openDocument += 1;
    },
    opened: () => {
      openDocument += 1;
      callingDocument = openDocument;
    },
    isFromOpenDocument: (call: Call) => callerOf.get(call) === openDocument,
  };
}
