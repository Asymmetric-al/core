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
