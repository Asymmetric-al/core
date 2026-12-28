// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, assert, beforeEach, describe, expect, it } from "vitest";

import {
  abortable,
  asked,
  elapse,
  ended,
  live,
  loadDocument,
  openPage,
  reloadDocument,
  SCOPE_A,
  sent,
  server,
  startBrowser,
  stopBrowser,
  unavailable,
} from "./assignment-watch-fixture";
import type { SentRequest } from "./assignment-watch-fixture";

const CARE = "/api/admin/member-care/private-notes";

type BodyController = ReadableStreamDefaultController<Uint8Array>;

beforeEach(() => startBrowser("hidden"));

afterEach(() => {
  cleanup();
  stopBrowser();
});

const note = () => screen.queryByText("private care note");

const care = () => Response.json({ content: "late private care note" });

function answerAfter(ms: number, answer = care) {
  server.other = (request: SentRequest) =>
    abortable(
      request,
      new Promise((resolve) => {
        setTimeout(() => resolve(answer()), ms);
      }),
    );
}

const HEADERS_MS = 40;
const LATE_NOTE = '{"content":"late private care note"}';

function bodyEndsAfter(ms: number, end?: (body: BodyController) => void) {
  server.other = ({ signal }) =>
    new Promise((resolve) => {
      setTimeout(() => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            const text = new TextEncoder().encode(LATE_NOTE);
            controller.enqueue(text.slice(0, 12));

            const rest = setTimeout(() => {
              if (end) {
                end(controller);

                return;
              }

              controller.enqueue(text.slice(12));
              controller.close();
            }, ms - HEADERS_MS);

            signal?.addEventListener("abort", () => {
              clearTimeout(rest);
              controller.error(new DOMException("Aborted", "AbortError"));
            });
          },
        });

        resolve(
          new Response(body, {
            headers: { "content-type": "application/json", etag: '"note-1"' },
          }),
        );
      }, HEADERS_MS);
    });
}

async function expectRefused(response: Response | undefined) {
  assert.isDefined(response);
  expect(response.status).toBe(401);
  expect(response.headers.get("x-asym-scope-refused")).toBe("retired");
  await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
}

type Page = Awaited<ReturnType<typeof openPage>>;

async function retire(page: Page) {
  await act(async () => {
    page.retireDocumentScope();
  });
}

describe("an answer that arrives after the page's scope retired (AL-2671, FR-108)", () => {
  it.each(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"])(
    "is discarded for %s",
    async (method) => {
      const page = await openPage();
      let arrive: ((response: Response) => void) | undefined;
      server.other = () =>
        new Promise((resolve) => {
          arrive = resolve;
        });
      const pending = page.ownApiFetch(CARE, { method });
      await elapse(0);
      expect(sent.map(({ path }) => path)).toContain(CARE);

      await retire(page);
      assert.isDefined(arrive);
      arrive(care());

      await expectRefused(await pending);
    },
  );

  it("does not wait for a read: the request is dropped as the scope retires, and answers the refusal", async () => {
    const page = await openPage();
    server.other = (request) =>
      abortable(request, new Promise<Response>(() => {}));
    const pending = page.ownApiFetch(CARE);
    await elapse(0);

    await retire(page);

    expect(sent.at(-1)?.signal?.aborted).toBe(true);
    await expectRefused(await pending);
  });

  it("does not drop a change on its way to the server", async () => {
    const page = await openPage();
    answerAfter(1000);
    const pending = page.ownApiFetch(CARE, { method: "POST", body: "{}" });
    await elapse(0);

    await retire(page);

    expect(sent.at(-1)?.signal?.aborted ?? false).toBe(false);
    await elapse(1000);
    await expectRefused(await pending);
  });

  it("still drops a read its caller aborts, as an abort and not as a refusal", async () => {
    const page = await openPage();
    server.other = (request) =>
      abortable(request, new Promise<Response>(() => {}));
    const caller = new AbortController();
    const pending = page.ownApiFetch(CARE, { signal: caller.signal });
    await elapse(0);

    caller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(note()).not.toBeNull();
  });

  it("is delivered for a sign-in route, whose own answer can be what ended the session", async () => {
    const page = await openPage();
    let arrive: ((response: Response) => void) | undefined;
    server.other = () =>
      new Promise((resolve) => {
        arrive = resolve;
      });
    const pending = page.ownApiFetch("/api/auth/signout", { method: "POST" });
    await elapse(0);

    await retire(page);
    assert.isDefined(arrive);
    arrive(Response.json({ ok: true }));

    expect((await pending).status).toBe(200);
  });
});

describe("a slow read on a watched page (AL-2671, FR-108)", () => {
  it("a read answered within 2 seconds is delivered with no question", async () => {
    const page = await openPage();
    answerAfter(2000);
    const pending = page.ownApiFetch(CARE);
    await elapse(2000);

    await expect((await pending).json()).resolves.toEqual({
      content: "late private care note",
    });
    expect(asked()).toHaveLength(0);
  });

  it.each(["GET", "HEAD"])(
    "a slower %s is delivered after a live answer asked for once it arrived",
    async (method) => {
      const page = await openPage();
      answerAfter(2001);
      let delivered = false;

      const pending = page.ownApiFetch(CARE, { method }).then((response) => {
        delivered = true;

        return response;
      });

      let confirm: ((response: Response) => void) | undefined;
      server.assignment = () =>
        new Promise((resolve) => {
          confirm = resolve;
        });
      await elapse(2000);
      expect(asked()).toHaveLength(0);
      await elapse(1);
      expect(asked()).toHaveLength(1);
      expect(asked()[0]?.headers.has("x-asym-activity")).toBe(false);
      expect(delivered).toBe(false);

      assert.isDefined(confirm);
      confirm(live());
      await elapse(0);

      expect((await pending).status).toBe(200);
    },
  );

  it("slow reads that arrive together share one question", async () => {
    const page = await openPage();

    const arrival = new Promise<void>((resolve) => {
      setTimeout(resolve, 3000);
    });

    server.other = async () => {
      await arrival;

      return care();
    };

    const pending = [
      page.ownApiFetch(CARE),
      page.ownApiFetch("/api/admin/member-care/goals"),
      page.ownApiFetch("/api/admin/member-care/activity"),
    ];

    await elapse(3000);

    for (const response of await Promise.all(pending)) {
      expect(response.status).toBe(200);
    }

    expect(asked()).toHaveLength(1);
  });

  it("slow reads that arrive while a question is open share the next one", async () => {
    const page = await openPage();

    const pending = [3000, 3100, 3200, 3300].map((ms) => {
      answerAfter(ms);

      return page.ownApiFetch(`${CARE}?after=${ms}`);
    });

    server.assignment = () =>
      new Promise((resolve) => {
        setTimeout(() => resolve(live()), 1000);
      });
    await elapse(5000);

    for (const response of await Promise.all(pending)) {
      expect(response.status).toBe(200);
    }

    expect(asked()).toHaveLength(2);
  });

  it("a slow read never uses a question asked before it arrived", async () => {
    const page = await openPage();
    answerAfter(3000);
    const first = page.ownApiFetch(CARE);
    await elapse(100);
    const second = page.ownApiFetch("/api/admin/member-care/goals");
    server.assignment = () =>
      new Promise((resolve) => {
        const late = asked().length > 1;
        setTimeout(() => resolve(late ? ended() : live()), 500);
      });

    await elapse(3500);
    expect((await first).status).toBe(200);
    await elapse(500);

    expect(asked()).toHaveLength(2);
    await expectRefused(await second);
  });

  it("is discarded, and the page retired, when the assignment ended", async () => {
    const page = await openPage();
    answerAfter(2500);
    server.assignment = ended;
    const pending = page.ownApiFetch(CARE);
    await elapse(2500);

    await expectRefused(await pending);
    expect(note()).toBeNull();
    expect(reloadDocument).toHaveBeenCalledOnce();
  });

  it("is discarded, and the page retired, when its person is no longer a tenant administrator", async () => {
    const page = await openPage({ ...SCOPE_A, isTenantAdmin: true });
    answerAfter(2500);
    server.assignment = () => live(false);
    const pending = page.ownApiFetch(CARE);
    await elapse(2500);

    await expectRefused(await pending);
    expect(note()).toBeNull();
  });

  it("answers 503, so the query retries, when nothing confirms the assignment", async () => {
    const page = await openPage();
    answerAfter(2500);
    server.assignment = unavailable;
    const pending = page.ownApiFetch(CARE);
    await elapse(2500);

    const response = await pending;
    expect(response.status).toBe(503);
    await expect(response.text()).resolves.not.toContain(
      "late private care note",
    );
    expect(note()).not.toBeNull();
  });

  it("is an abort, and not a failed check, when its caller drops it while the assignment is confirmed", async () => {
    const page = await openPage();
    answerAfter(2500);
    server.assignment = () => new Promise<Response>(() => {});
    const caller = new AbortController();

    const outcome = Promise.allSettled([
      page.ownApiFetch(CARE, { signal: caller.signal }),
    ]);

    await elapse(2500);
    expect(asked()).toHaveLength(1);
    caller.abort();

    await expect(outcome).resolves.toMatchObject([
      { status: "rejected", reason: { name: "AbortError" } },
    ]);
    expect(note()).not.toBeNull();
  });

  it("a slow refusal of the server's carries no record and is delivered as it is", async () => {
    const page = await openPage();
    answerAfter(2500, () =>
      Response.json({ code: "SESSION_EXPIRED" }, { status: 401 }),
    );
    server.assignment = unavailable;
    const pending = page.ownApiFetch(CARE);
    await elapse(2500);

    expect((await pending).status).toBe(401);
    expect(asked()).toHaveLength(0);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])(
    "a slow %s is never held back, so a saved change is never reported as unknown",
    async (method) => {
      const page = await openPage();
      answerAfter(9000);
      server.assignment = unavailable;
      const pending = page.ownApiFetch(CARE, { method });
      await elapse(9000);

      expect((await pending).status).toBe(200);
      expect(asked()).toHaveLength(0);
    },
  );

  it("a page with no watch, such as the donor portal's, delivers a slow read with no question", async () => {
    const page = await loadDocument();
    render(
      <page.DocumentScopeProvider
        scope={SCOPE_A}
        segment={{ name: "/", contains: () => true }}
      >
        <p>private care note</p>
      </page.DocumentScopeProvider>,
    );
    answerAfter(5000);
    const pending = page.ownApiFetch("/api/donor/history");
    await elapse(5000);

    expect((await pending).status).toBe(200);
    expect(asked()).toHaveLength(0);
  });
});

describe("a read whose headers come at once and whose body is slow (AL-2671, FR-108)", () => {
  it("is discarded, and the page retired, when the assignment ended before the body did", async () => {
    const page = await openPage();
    bodyEndsAfter(2500);
    const pending = page.ownApiFetch(CARE);
    await elapse(HEADERS_MS);
    server.assignment = ended;
    await elapse(2500 - HEADERS_MS - 1);
    expect(asked()).toHaveLength(0);
    await elapse(1);

    await expectRefused(await pending);
    expect(asked()).toHaveLength(1);
    expect(note()).toBeNull();
    expect(reloadDocument).toHaveBeenCalledOnce();
  });

  it("answers 503 when nothing confirms the assignment", async () => {
    const page = await openPage();
    bodyEndsAfter(2500);
    server.assignment = unavailable;
    const pending = page.ownApiFetch(CARE);
    await elapse(2500);

    const response = await pending;
    expect(response.status).toBe(503);
    await expect(response.text()).resolves.not.toContain("late");
    expect(asked()).toHaveLength(1);
    expect(note()).not.toBeNull();
  });

  it.each([
    { ms: 2000, questions: 0 },
    { ms: 2001, questions: 1 },
  ])(
    "is delivered whole after $questions questions when the body ends after $ms ms and the assignment is live",
    async ({ ms, questions }) => {
      const page = await openPage();
      bodyEndsAfter(ms);
      const pending = page.ownApiFetch(CARE);
      await elapse(ms);

      const response = await pending;
      expect(response.status).toBe(200);
      expect(response.headers.get("etag")).toBe('"note-1"');
      await expect(response.json()).resolves.toEqual({
        content: "late private care note",
      });
      expect(asked()).toHaveLength(questions);
    },
  );

  it("answers the refusal when the scope retires while the body arrives, with no wait for the rest", async () => {
    const page = await openPage();
    bodyEndsAfter(60_000);
    const pending = page.ownApiFetch(CARE);
    await elapse(1000);

    await retire(page);

    await expectRefused(await pending);
    expect(asked()).toHaveLength(0);
  });

  it("is an abort, and not a refusal, when its caller drops it while the body arrives", async () => {
    const page = await openPage();
    bodyEndsAfter(60_000);
    const caller = new AbortController();

    const outcome = Promise.allSettled([
      page.ownApiFetch(CARE, { signal: caller.signal }),
    ]);

    await elapse(1000);
    caller.abort();

    await expect(outcome).resolves.toMatchObject([
      { status: "rejected", reason: { name: "AbortError" } },
    ]);
    expect(asked()).toHaveLength(0);
    expect(note()).not.toBeNull();
  });

  it("fails as the connection did when the body breaks off", async () => {
    const page = await openPage();
    bodyEndsAfter(2500, (body) => body.error(new TypeError("network error")));

    const outcome = Promise.allSettled([page.ownApiFetch(CARE)]);

    await elapse(2500);

    await expect(outcome).resolves.toMatchObject([
      { status: "rejected", reason: { message: "network error" } },
    ]);
    expect(asked()).toHaveLength(0);
    expect(note()).not.toBeNull();
  });
});

describe("what a caller on a watched page can still do with a read (AL-2671, FR-108)", () => {
  const bytes = Uint8Array.from([0, 255, 128, 10, 13]);

  it.each([
    {
      as: "arrayBuffer",
      read: (response: Response) => response.arrayBuffer(),
    },
    {
      as: "blob",
      read: async (response: Response) => {
        const blob = await response.blob();
        expect(blob.type).toBe("application/pdf");

        return await blob.arrayBuffer();
      },
    },
    {
      as: "a second clone",
      read: (response: Response) => response.clone().arrayBuffer(),
    },
  ])("read its bytes unchanged as $as", async ({ read }) => {
    const page = await openPage();
    answerAfter(
      2500,
      () =>
        new Response(bytes, { headers: { "content-type": "application/pdf" } }),
    );
    const pending = page.ownApiFetch(CARE);
    await elapse(2500);

    const response = await pending;
    expect(response.bodyUsed).toBe(false);
    expect(new Uint8Array(await read(response))).toEqual(bytes);
  });

  it.each([
    { method: "GET", status: 204 },
    { method: "HEAD", status: 200 },
  ])(
    "get a $status with no body from a slow $method",
    async ({ method, status }) => {
      const page = await openPage();
      answerAfter(2500, () => new Response(null, { status }));
      const pending = page.ownApiFetch(CARE, { method });
      await elapse(2500);

      const response = await pending;
      expect(response.status).toBe(status);
      await expect(response.text()).resolves.toBe("");
      expect(asked()).toHaveLength(1);
    },
  );
});
