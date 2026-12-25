import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bodyFromPageCopy,
  copyFetchBodies,
  trackOpenDocument,
} from "../../e2e/helpers/received-bodies";

import type { PageCopy } from "../../e2e/helpers/received-bodies";

const response = { url: "POST /web-studio", status: 200 };

function copy(overrides: Partial<PageCopy>): PageCopy {
  return {
    method: "POST",
    url: "http://127.0.0.1/web-studio",
    status: 200,
    text: "",
    done: true,
    ...overrides,
  };
}

describe("a body the page copied", () => {
  it("is unread when the page's read of it failed half way", () => {
    expect(
      bodyFromPageCopy(
        response,
        copy({ text: '0:{"items":[{"title":"Alpha', error: "network error" }),
      ),
    ).toEqual({
      ...response,
      unread: "the page's read failed: network error",
    });
  });

  it("is unread when the page had not received it whole", () => {
    expect(
      bodyFromPageCopy(
        response,
        copy({ text: '0:{"items":[{"title":"Alpha', done: false }),
      ),
    ).toEqual({ ...response, unread: "the page had not received it whole" });
  });

  it("is unread when the page holds no copy of it", () => {
    expect(bodyFromPageCopy(response, undefined)).toEqual({
      ...response,
      unread: "no copy of it in the page",
    });
  });

  it("is the empty text when the page read an empty body whole", () => {
    expect(bodyFromPageCopy(response, copy({ text: "" }))).toEqual({
      ...response,
      text: "",
    });
  });

  it("is its whole text when the page read it whole", () => {
    expect(
      bodyFromPageCopy(response, copy({ text: '0:{"items":[]}' })),
    ).toEqual({ ...response, text: '0:{"items":[]}' });
  });
});

describe("the copies a page keeps of what it fetched", () => {
  const HEADS = "http://127.0.0.1/web-studio/api/web-studio/heads";
  const BODY = '{"docs":[{"title":"Alpha"}]}';

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function pageWithServer() {
    const headers = Promise.withResolvers<undefined>();
    const rest = Promise.withResolvers<undefined>();
    const asked: string[] = [];

    const answer = async (signal: AbortSignal | null | undefined) => {
      await headers.promise;
      signal?.throwIfAborted();

      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          signal?.addEventListener("abort", () =>
            controller.error(signal.reason),
          );
        },
        async pull(controller) {
          await rest.promise;

          if (!signal?.aborted) {
            controller.enqueue(new TextEncoder().encode(BODY));
            controller.close();
          }
        },
      });

      return new Response(body, { status: 503 });
    };

    const page = {
      fetch: (input: string, init?: RequestInit) => {
        asked.push(input);

        const stopped = Promise.withResolvers<never>();
        init?.signal?.addEventListener("abort", () =>
          stopped.reject(init.signal?.reason),
        );

        return Promise.race([answer(init?.signal), stopped.promise]);
      },
    };

    vi.stubGlobal("window", page);
    copyFetchBodies();

    return {
      asked,
      sendHeaders: () => headers.resolve(undefined),
      sendRest: () => rest.resolve(undefined),
    };
  }

  const wholeCopy: unknown = expect.objectContaining({
    method: "GET",
    status: 503,
    text: BODY,
    done: true,
  });

  it("hold the whole body of a call the page cancelled while its answer was on the way", async () => {
    const server = pageWithServer();
    const cancel = new AbortController();
    const call = window.fetch(HEADS, { signal: cancel.signal });
    cancel.abort();

    await expect(call).rejects.toBe(cancel.signal.reason);
    expect(window.__asymAwaiting).toBe(1);

    server.sendHeaders();
    server.sendRest();

    await vi.waitFor(() => expect(window.__asymReceived).toEqual([wholeCopy]));
    expect(window.__asymAwaiting).toBe(0);
  });

  it("hold the whole body of a call the page cancelled between its headers and its body, which the page itself never gets", async () => {
    const server = pageWithServer();
    const cancel = new AbortController();
    server.sendHeaders();
    const answered = await window.fetch(HEADS, { signal: cancel.signal });
    const read = answered.text();
    cancel.abort();
    server.sendRest();

    await expect(read).rejects.toBe(cancel.signal.reason);
    await vi.waitFor(() => expect(window.__asymReceived).toEqual([wholeCopy]));
  });

  it("leave an answer the page did not cancel as it was", async () => {
    const server = pageWithServer();
    server.sendHeaders();
    server.sendRest();

    const answered = await window.fetch(HEADS, {
      signal: new AbortController().signal,
    });

    expect(answered.status).toBe(503);
    await expect(answered.text()).resolves.toBe(BODY);
    await vi.waitFor(() => expect(window.__asymReceived).toEqual([wholeCopy]));
  });

  it("stay empty for a call cancelled before it was sent", async () => {
    const server = pageWithServer();
    const signal = AbortSignal.abort();

    await expect(window.fetch(HEADS, { signal })).rejects.toBe(signal.reason);
    expect(server.asked).toEqual([]);
    expect(window.__asymReceived).toEqual([]);
    expect(window.__asymAwaiting).toBe(0);
  });
});

describe("the document a call belongs to", () => {
  it("is the open one, until the test asks for the next page", () => {
    const documents = trackOpenDocument<string>();
    documents.called("own call");

    expect(documents.isFromOpenDocument("own call")).toBe(true);

    documents.leaving();

    expect(documents.isFromOpenDocument("own call")).toBe(false);
  });

  it("is the page being left while the next one has not opened", () => {
    const documents = trackOpenDocument<string>();
    documents.leaving();
    documents.called("late poll of the old page");

    expect(documents.isFromOpenDocument("late poll of the old page")).toBe(
      false,
    );
  });

  it("is the next page once that has opened", () => {
    const documents = trackOpenDocument<string>();
    documents.leaving();
    documents.called("late poll of the old page");
    documents.opened();
    documents.called("call of the new page");

    expect(documents.isFromOpenDocument("late poll of the old page")).toBe(
      false,
    );
    expect(documents.isFromOpenDocument("call of the new page")).toBe(true);
  });
});
