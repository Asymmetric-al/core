import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  bodyFromPageCopy,
  copyFetchBodies,
  pairAnswers,
  takeCopies,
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

describe("taking the copies out of the page", () => {
  const LIMIT = 5000;
  const POLL = "http://127.0.0.1/api/assignment";
  const ADDRESS = "POST http://127.0.0.1/web-studio";
  let page: Pick<Window, "__asymReceived" | "__asymAwaiting">;

  const takeAsThePageHandsThemOver = async () =>
    structuredClone(await takeCopies(LIMIT));

  beforeEach(() => {
    vi.useFakeTimers();
    page = { __asymAwaiting: 0, __asymReceived: [] };
    vi.stubGlobal("window", page);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("leaves a poll whole that answers right after the last look", async () => {
    const first = copy({ text: "first" });
    const poll = copy({ url: POLL, done: false });
    page.__asymReceived = [first];

    const taken = takeAsThePageHandsThemOver();
    page.__asymReceived.push(poll);

    await expect(taken).resolves.toEqual([first]);

    const next = takeAsThePageHandsThemOver();
    Object.assign(poll, { text: "poll", done: true });
    await vi.advanceTimersByTimeAsync(LIMIT);

    await expect(next).resolves.toEqual([copy({ url: POLL, text: "poll" })]);
  });

  it("waits for a poll that began while an earlier answer was still being read", async () => {
    const first = copy({ done: false });
    const poll = copy({ url: POLL, done: false });
    page.__asymReceived = [first];

    const taken = takeAsThePageHandsThemOver();
    page.__asymAwaiting = 1;
    Object.assign(first, { text: "first", done: true });
    await vi.advanceTimersByTimeAsync(1000);

    page.__asymAwaiting = 0;
    page.__asymReceived.push(poll);
    await vi.advanceTimersByTimeAsync(1000);
    Object.assign(poll, { text: "poll", done: true });
    await vi.advanceTimersByTimeAsync(1000);

    await expect(taken).resolves.toEqual([
      copy({ text: "first" }),
      copy({ url: POLL, text: "poll" }),
    ]);
  });

  it("hands over an answer that never came whole, and the audit calls it unread", async () => {
    page.__asymReceived = [copy({ text: "half", done: false })];

    const taken = takeAsThePageHandsThemOver();
    await vi.advanceTimersByTimeAsync(LIMIT);
    const [half] = await taken;

    expect(bodyFromPageCopy(response, half)).toEqual({
      ...response,
      unread: "the page had not received it whole",
    });
  });

  it("looks again for the copy of an answer that was reported after the page handed over", async () => {
    const reported = [{ ...response, key: ADDRESS }];
    page.__asymReceived = [copy({ text: "first" })];

    const copies = vi.fn(async () => {
      const taken = await takeAsThePageHandsThemOver();

      if (copies.mock.calls.length === 1) {
        reported.push({ key: `GET ${POLL}`, status: 200, url: POLL });
        page.__asymReceived = [
          copy({ method: "GET", url: POLL, text: "poll" }),
        ];
      }

      return taken;
    });

    const paired = pairAnswers({
      answered: () => reported.splice(0),
      copies,
      limit: LIMIT,
    });

    await vi.advanceTimersByTimeAsync(LIMIT);

    await expect(paired).resolves.toEqual({
      bodies: [
        { ...response, text: "first" },
        { status: 200, text: "poll", url: POLL },
      ],
      unclaimed: [],
    });
  });

  it("calls an answer unread whose copy never comes, and keeps the copies nobody reported", async () => {
    const reported = [{ ...response, key: ADDRESS }];
    page.__asymReceived = [copy({ url: POLL, text: "poll" })];

    const paired = pairAnswers({
      answered: () => reported.splice(0),
      copies: takeAsThePageHandsThemOver,
      limit: LIMIT,
    });

    await vi.advanceTimersByTimeAsync(LIMIT);

    await expect(paired).resolves.toEqual({
      bodies: [{ ...response, unread: "no copy of it in the page" }],
      unclaimed: [copy({ url: POLL, text: "poll" })],
    });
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
