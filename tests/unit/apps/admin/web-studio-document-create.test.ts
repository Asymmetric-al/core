import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLimitForTest } from "../../../fixtures/cms-capacity";
import { webStudioRefusalResponse } from "../../../../apps/admin/src/cms/auth/web-studio-refusal";
import {
  createRequests,
  isDocumentCreate,
  UNCONFIRMED_CREATE,
} from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document-create";

const REFUSAL = "x-asym-web-studio-refusal";
const CHECKED = { "x-asym-web-studio-receipt-checked": "1" };
const KEY = "x-asym-web-studio-save-key";
const LOADED = "x-asym-web-studio-loaded-at";
const id = "31ab3221-0e01-448e-b0a8-93d4ed220158";
const updatedAt = "2026-12-28T01:00:00.000Z";
const path = "/web-studio/api/navigation";
const url = `https://admin.example.org${path}`;

const success = () =>
  Response.json({ doc: { id, updatedAt } }, { status: 201 });

function editor() {
  const creates = createRequests();
  let open = true;

  const leave = () => {
    open = false;
  };

  const calls: {
    key: string | null;
    url: string;
    loaded: string | null;
    method: string;
    body: string;
    at: number;
  }[] = [];

  const answer = vi.fn<() => Promise<Response>>();

  const deliver = async (request: Request) => {
    calls.push({
      key: request.headers.get(KEY),
      loaded: request.headers.get(LOADED),
      url: request.url,
      method: request.method,
      at: Date.now(),
      body: await request.text(),
    });

    return await answer();
  };

  const submit = (
    label = "One",
    scope = "church",
    multipart = false,
    destination = url,
  ) => {
    const body = JSON.stringify({ label });
    const form = new FormData();
    form.set("_payload", body);

    const request = new Request(destination, {
      method: "POST",
      body: multipart ? form : body,
    });

    return creates.send({ request, scope, deliver, isOpen: () => open });
  };

  const loseAll = async (destination = url) => {
    answer.mockRejectedValue(new Error("offline"));
    const pending = submit("One", "church", false, destination);
    await vi.advanceTimersByTimeAsync(15_000);
    const response = await pending;
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: UNCONFIRMED_CREATE,
    });
  };

  return { creates, calls, answer, submit, leave, loseAll };
}

describe("Web Studio create requests", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["pages", "navigation", "forms"])(
    "rejects another create of %s until the form closes",
    async (collection) => {
      const { creates, submit, answer, calls } = editor();
      answer.mockImplementation(async () => success());
      const destination = url.replace("navigation", collection);
      await submit("One", "church", false, destination);

      const repeated = await submit(
        "Two",
        "church",
        true,
        `${destination}?draft=true`,
      );

      expect(repeated.ok).toBe(false);
      expect(calls).toHaveLength(1);
      expect(creates.hasUnconfirmedCreate()).toBe(false);
      creates.close(`/${collection}`);
      await submit("New", "church", false, destination);
      expect(calls).toHaveLength(2);
      expect(calls[1]?.body).toBe('{"label":"New"}');
    },
  );

  it("tracks only the copying editor through success until it closes", async () => {
    const { creates, submit, answer } = editor();
    const action = `/navigation/${id}/duplicate`;
    const notify = vi.fn<() => void>();
    const unsubscribe = creates.subscribe(notify);

    answer.mockResolvedValueOnce(success());

    const pending = submit("One", "church", false, `${url}/${id}/duplicate`);

    expect(notify).toHaveBeenCalledOnce();
    expect(creates.copying(action)).toBe(true);
    expect(creates.copying("/navigation")).toBe(false);
    expect((await pending).ok).toBe(true);
    expect(creates.copying(action)).toBe(true);
    notify.mockClear();
    creates.close(action);
    expect(creates.copying(action)).toBe(false);
    expect(notify).toHaveBeenCalledOnce();
    unsubscribe();
  });

  it("only handles new documents, duplicate and template commands", () => {
    for (const suffix of [
      "pages",
      "navigation",
      "web-studio/create-from-template",
      `navigation/${id}/duplicate`,
      `pages/${id}/duplicate`,
    ]) {
      expect(isDocumentCreate("POST", `/web-studio/api/${suffix}`)).toBe(true);
    }

    expect(
      isDocumentCreate("POST", `/web-studio/api/media/${id}/duplicate`),
    ).toBe(false);

    expect(isDocumentCreate("GET", path)).toBe(false);
    expect(isDocumentCreate("PATCH", `${path}/${id}`)).toBe(false);
    expect(isDocumentCreate("POST", "/web-studio/api/media")).toBe(false);
    expect(
      isDocumentCreate("POST", `/web-studio/api/pages/versions/${id}`),
    ).toBe(false);
  });

  it("stops waiting for a stalled connection within thirty seconds and shares overlapping attempts", async () => {
    const creates = createRequests();
    const request = new Request(url, { method: "POST", body: "{}" });

    const deliver = vi.fn(
      (outgoing: Request) =>
        new Promise<Response>((_resolve, reject) => {
          outgoing.signal.addEventListener("abort", () =>
            reject(new Error("Timed out")),
          );
        }),
    );

    const submit = () => creates.send({ request, scope: "church", deliver });
    const pending = submit();
    const again = submit();
    await vi.advanceTimersByTimeAsync(9999);
    expect(deliver).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(20_001);
    expect((await pending).status).toBe(503);
    expect((await again).status).toBe(503);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(creates.paused("/navigation")).toBe(UNCONFIRMED_CREATE);
  });

  it.each(["network", "server", "unreadable", "no document"])(
    "backs off and sends identical bytes and one key after %s",
    async (failure) => {
      const { answer, submit, calls } = editor();

      const lost = async () => {
        if (failure === "network") {
          throw new Error("offline");
        }

        if (failure === "unreadable") {
          return new Response("<html>");
        }

        return Response.json({}, { status: failure === "server" ? 502 : 200 });
      };

      answer
        .mockImplementationOnce(lost)
        .mockImplementationOnce(lost)
        .mockImplementationOnce(lost)
        .mockImplementationOnce(lost)
        .mockImplementationOnce(lost)
        .mockResolvedValueOnce(success());
      const pending = submit();
      await vi.advanceTimersByTimeAsync(15_000);
      expect((await pending).status).toBe(201);
      expect(calls.map((call) => call.at)).toEqual([
        0, 500, 1500, 3500, 7500, 12_500,
      ]);
      expect(calls[0]?.key).toMatch(/^[a-f0-9-]{36}$/);
      expect(new Set(calls.map((call) => call.key)).size).toBe(1);
      expect(new Set(calls.map((call) => call.body))).toEqual(
        new Set(['{"label":"One"}']),
      );
    },
  );

  it.each([408, 425, 429])(
    "recovers the original menu after a lost reply and a temporary %i response",
    async (status) => {
      const { answer, submit, calls } = editor();

      answer
        .mockRejectedValueOnce(new Error("Lost the reply after commit"))
        .mockResolvedValueOnce(
          new Response(null, { status, headers: { "Retry-After": "2" } }),
        )
        .mockResolvedValueOnce(success());

      const pending = submit();
      await vi.advanceTimersByTimeAsync(2500);
      expect((await pending).status).toBe(201);
      expect(calls.map((call) => call.at)).toEqual([0, 500, 2500]);
      expect(calls[0]?.key).toBeTruthy();

      for (const call of calls) {
        expect(call).toMatchObject({
          key: calls[0]?.key,
          method: "POST",
          body: '{"label":"One"}',
        });
      }
    },
  );

  it("pauses with the same key when the server asks to wait beyond the automatic retry budget", async () => {
    const { answer, submit, calls, creates } = editor();

    answer
      .mockRejectedValueOnce(new Error("Lost the reply after commit"))
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { "Retry-After": "60" } }),
      )
      .mockResolvedValueOnce(success());

    const pending = submit();
    await vi.advanceTimersByTimeAsync(61_000);
    expect((await pending).status).toBe(503);
    expect(creates.paused("/navigation")).toMatch(
      /couldn.t confirm.*server is busy/,
    );
    expect(calls).toHaveLength(2);
    expect((await submit()).status).toBe(201);
    expect(calls).toHaveLength(3);
    expect(new Set(calls.map((call) => call.key)).size).toBe(1);
    expect(creates.paused("/navigation")).toBeNull();
  });

  it.each([3000, 9000])(
    "accepts a %ims answer on both the first and manual attempts",
    async (delay) => {
      const creates = createRequests();
      const request = new Request(url, { method: "POST", body: "{}" });

      const deliver = vi.fn(
        (outgoing: Request) =>
          new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => resolve(success()), delay);

            outgoing.signal.addEventListener("abort", () => {
              clearTimeout(timer);
              reject(new Error("Too soon"));
            });
          }),
      );

      const submit = () => creates.send({ request, scope: "church", deliver });

      const first = submit();
      await vi.advanceTimersByTimeAsync(30_000);
      expect((await first).status).toBe(201);
      expect(deliver).toHaveBeenCalledOnce();
      creates.close("/navigation");
      deliver.mockResolvedValueOnce(webStudioRefusalResponse("no_session"));
      await submit();
      const retry = submit();
      await vi.advanceTimersByTimeAsync(30_000);
      expect((await retry).status).toBe(201);
      expect(deliver).toHaveBeenCalledTimes(3);
    },
  );

  it("never starts an automatic attempt outside the first twenty seconds", async () => {
    const { answer, submit, calls } = editor();

    answer.mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 5400);
      });

      return new Response(null, { status: 503 });
    });

    const pending = submit();
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await pending).status).toBe(503);
    expect(calls.map((call) => call.at)).toEqual([0, 5900, 12_300, 19_700]);
  });

  it("keeps the menu key when its page drawer submits and closes", async () => {
    const { creates, submit, answer, calls, loseAll } = editor();
    await loseAll();
    answer.mockImplementation(async () => success());
    const page = url.replace("navigation", "pages");
    await submit("Page", "church", false, page);
    creates.close("/pages");
    await submit();
    expect(calls.at(-1)?.key).toBe(calls[0]?.key);
    expect(calls.at(-2)?.key).not.toBe(calls[0]?.key);
  });

  it("keeps an unconfirmed copy separate from Save and forgets it only on document close", async () => {
    const { creates, submit, answer, calls, loseAll } = editor();
    const copy = `${url}/${id}/duplicate`;
    const copyPath = `/navigation/${id}/duplicate`;
    await loseAll(copy);
    expect(creates.paused("/navigation")).toBeFalsy();
    expect(creates.paused(copyPath)).toBe(UNCONFIRMED_CREATE);
    creates.close("/pages");
    answer.mockResolvedValueOnce(success());
    await submit("One", "church", false, copy);
    expect(calls.at(-1)?.key).toBe(calls[0]?.key);
    await loseAll(copy);
    const prior = calls.at(-1)?.key;
    creates.close(copyPath);
    answer.mockResolvedValueOnce(success());
    await submit("One", "church", false, copy);
    expect(calls.at(-1)?.key).not.toBe(prior);
  });

  it("confirms the previous request before sending changed text, and corrects a refusal on the same document", async () => {
    const { answer, submit, calls, loseAll } = editor();
    await loseAll();

    answer
      .mockResolvedValueOnce(success())
      .mockResolvedValueOnce(
        Response.json(
          { message: "Choose a label" },
          { status: 400, headers: CHECKED },
        ),
      )
      .mockResolvedValueOnce(success());

    expect((await submit("Two")).status).toBe(400);
    expect((await submit("Three")).ok).toBe(true);
    expect(
      calls
        .slice(6)
        .map(({ method, url: address, loaded, body }) => [
          method,
          address,
          loaded,
          body,
        ]),
    ).toEqual([
      ["POST", url, null, '{"label":"One"}'],
      ["PATCH", `${url}/${id}`, updatedAt, '{"label":"Two"}'],
      ["PATCH", `${url}/${id}`, updatedAt, '{"label":"Three"}'],
    ]);
    expect(calls[6]?.key).toBe(calls[0]?.key);
    expect(new Set(calls.slice(6).map((call) => call.key)).size).toBe(3);
  });

  it("bases a correction on our receipt even if the replay shows a newer edit", async () => {
    const { answer, submit, calls, loseAll } = editor();
    await loseAll();
    const later = "2026-12-28T02:00:00.000Z";

    answer
      .mockResolvedValueOnce(
        Response.json(
          { doc: { id, updatedAt: later } },
          {
            status: 201,
            headers: { "x-asym-web-studio-acknowledged-at": updatedAt },
          },
        ),
      )
      .mockImplementation(async () =>
        Response.json(
          { errors: [{ data: { code: "stale_document" } }] },
          { status: 409, headers: CHECKED },
        ),
      );

    expect((await submit("Two")).status).toBe(409);
    expect(calls.at(-1)).toMatchObject({
      method: "PATCH",
      loaded: updatedAt,
      body: '{"label":"Two"}',
    });
    expect((await submit("Three")).status).toBe(409);
    expect(calls.at(-1)).toMatchObject({
      method: "PATCH",
      loaded: updatedAt,
      body: '{"label":"Three"}',
    });
  });

  it("looks up a missing follow-up answer before sending more edits", async () => {
    const { answer, submit, calls, loseAll } = editor();
    await loseAll();
    answer.mockResolvedValueOnce(success());
    const second = submit("Two");
    await vi.waitFor(() => expect(calls.at(-1)?.method).toBe("PATCH"));
    await vi.advanceTimersByTimeAsync(15_000);
    const response = await second;
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error:
        "This was created. We couldn't confirm your latest changes. Check your connection, then try again.",
    });
    answer.mockImplementation(async () => success());
    await submit("Three");
    expect(calls.slice(7).every((call) => call.method === "PATCH")).toBe(true);
    expect(calls.at(-2)?.key).toBe(calls[7]?.key);
    expect(calls.at(-1)?.body).toBe('{"label":"Three"}');
  });

  it.each([
    {
      status: 403,
      reasons: [new Response(null, { status: 410 })],
      asked: ["POST", "PATCH", "POST"],
    },
    {
      status: 404,
      reasons: [new Response(null, { status: 410 })],
      asked: ["POST", "PATCH", "POST"],
    },
    { status: 410, reasons: [], asked: ["POST", "PATCH"] },
  ])(
    "starts afresh with the typed text after a deleted correction target ($status)",
    async ({ status, reasons, asked }) => {
      const { answer, submit, calls, loseAll } = editor();
      await loseAll();
      const lost = calls.length;

      for (const reply of [
        success(),
        new Response(null, { status }),
        ...reasons,
        success(),
      ]) {
        answer.mockResolvedValueOnce(reply);
      }

      const gone = await submit("Two");
      expect(gone.status).toBe(410);
      await expect(gone.json()).resolves.toMatchObject({
        message: "This was saved and has since been deleted.",
      });

      const questions = calls.slice(lost);
      expect(questions.map((call) => call.method)).toEqual(asked);

      for (const call of questions.filter(({ method }) => method === "POST")) {
        expect(call).toMatchObject({
          key: calls[0]?.key,
          body: '{"label":"One"}',
        });
      }

      await submit("Two");
      expect(calls.at(-1)).toMatchObject({
        method: "POST",
        url,
        body: '{"label":"Two"}',
      });
      expect(calls.at(-1)?.key).not.toBe(calls[0]?.key);
    },
  );

  it.each([201, 403])(
    "keeps correcting the same menu when a refusal was not about deletion (%i)",
    async (status) => {
      const { answer, submit, calls, loseAll } = editor();
      await loseAll();
      answer
        .mockResolvedValueOnce(success())
        .mockResolvedValueOnce(new Response(null, { status: 403 }))
        .mockResolvedValueOnce(
          status === 201 ? success() : new Response(null, { status }),
        )
        .mockResolvedValueOnce(success());
      expect((await submit("Two")).status).toBe(403);
      expect((await submit("Two")).status).toBe(201);
      expect(calls.at(-1)).toMatchObject({
        method: "PATCH",
        url: `${url}/${id}`,
        body: '{"label":"Two"}',
      });
    },
  );

  it.each([
    [403, "no_selection"],
    [403, null],
    [400, null],
    [404, null],
    [409, "scope_mismatch"],
    [409, "site_mismatch"],
  ] as const)(
    "recovers one menu after a lost reply and a %i refusal (%s) before receipt lookup",
    async (status, refusal) => {
      const { creates, submit, calls, answer } = editor();

      const denied = () =>
        refusal
          ? webStudioRefusalResponse(refusal)
          : Response.json({ message: "Forbidden" }, { status });

      answer
        .mockRejectedValueOnce(new Error("Lost the reply after commit"))
        .mockResolvedValueOnce(denied())
        .mockResolvedValueOnce(denied())
        .mockResolvedValueOnce(success())
        .mockResolvedValueOnce(success());

      const first = submit();
      await vi.advanceTimersByTimeAsync(500);
      const refused = await first;
      expect(refused.status).toBe(status);
      expect(refused.headers.get(REFUSAL)).toBe(refusal);
      await expect(refused.json()).resolves.toEqual({
        error: creates.paused("/navigation"),
        errors: [],
      });
      expect(creates.paused("/navigation")).not.toMatch(/reload/i);
      expect(creates.paused("/navigation")).toContain(
        "You won't get a second one.",
      );
      expect((await submit("Two")).status).toBe(status);
      expect((await submit("Two")).ok).toBe(true);
      expect(calls).toHaveLength(5);

      for (const call of calls.slice(0, 4)) {
        expect(call).toMatchObject({
          method: "POST",
          key: calls[0]?.key,
          body: '{"label":"One"}',
        });
      }

      expect(calls.at(-1)).toMatchObject({
        method: "PATCH",
        url: `${url}/${id}`,
        body: '{"label":"Two"}',
        loaded: updatedAt,
      });
      expect(creates.paused("/navigation")).toBeNull();
    },
  );

  it.each(["POST", "PATCH"])(
    "sends shorter words after a 413 on the same %s bytes",
    async (method) => {
      const { answer, calls, submit, loseAll, creates } = editor();

      if (method === "PATCH") {
        await loseAll();
        answer.mockResolvedValueOnce(success());
      }

      answer
        .mockRejectedValueOnce(new Error("Lost reply"))
        .mockImplementation(async () =>
          (calls.at(-1)?.body.length ?? 0) > 2048
            ? new Response(null, { status: 413 })
            : success(),
        );
      const sending = submit("a".repeat(4096));
      await vi.waitFor(() => expect(calls.at(-1)?.method).toBe(method));
      await vi.advanceTimersByTimeAsync(15_000);
      expect((await sending).status).toBe(413);
      expect(creates.hasUnconfirmedCreate()).toBe(false);
      expect(calls.at(-1)?.body).toBe(calls.at(-2)?.body);
      expect(calls.at(-1)?.key).toBe(calls.at(-2)?.key);
      const before = calls.length;
      expect((await submit("Short")).ok).toBe(true);
      expect(calls).toHaveLength(before + 1);
      expect(calls.at(-1)).toMatchObject({
        method,
        body: '{"label":"Short"}',
        loaded: method === "POST" ? null : updatedAt,
      });
      expect(calls.at(-1)?.key).not.toBe(calls.at(-2)?.key);
    },
  );

  it.each(["POST", "PATCH"])(
    "goes on with shorter words once the lost %s turns out too large",
    async (method) => {
      const { answer, calls, submit, loseAll, creates } = editor();

      if (method === "PATCH") {
        await loseAll();
        answer.mockResolvedValueOnce(success());
      }

      answer.mockRejectedValue(new Error("Lost reply"));
      const sending = submit("a".repeat(4096));
      await vi.advanceTimersByTimeAsync(15_000);
      expect((await sending).status).toBe(503);
      expect(creates.hasUnconfirmedCreate()).toBe(true);
      const before = calls.length;

      const seen: (string | null)[] = [];
      const shown: (string | null | undefined)[] = [];

      creates.subscribe(() => {
        seen.push(creates.paused("/navigation"));
      });

      answer.mockReset().mockImplementation(async () => {
        if ((calls.at(-1)?.body.length ?? 0) > 2048) {
          return new Response(null, { status: 413 });
        }

        shown.push(seen.at(-1));

        return success();
      });

      expect((await submit("Short")).ok).toBe(true);
      expect(shown).toEqual([
        method === "POST"
          ? null
          : "This was created. Saving your latest changes.",
      ]);
      expect(calls).toHaveLength(before + 2);
      expect(calls[before]?.body).toBe(calls[before - 1]?.body);
      expect(calls[before]?.key).toBe(calls[before - 1]?.key);
      expect(calls.at(-1)).toMatchObject({
        method,
        body: '{"label":"Short"}',
        loaded: method === "POST" ? null : updatedAt,
      });
      expect(calls.at(-1)?.key).not.toBe(calls[before]?.key);
      expect(creates.paused("/navigation")).toBeNull();
    },
  );

  it.each(["POST", "PATCH"])(
    "sends no shorter words once the person has left the form of the lost %s",
    async (method) => {
      const { answer, calls, submit, leave, loseAll } = editor();

      if (method === "PATCH") {
        await loseAll();
        answer.mockResolvedValueOnce(success());
      }

      answer.mockRejectedValue(new Error("Lost reply"));
      const sending = submit("a".repeat(4096));
      await vi.advanceTimersByTimeAsync(15_000);
      expect((await sending).status).toBe(503);
      const before = calls.length;

      answer.mockReset().mockImplementation(async () => {
        leave();

        return new Response(null, { status: 413 });
      });

      expect((await submit("Short")).status).toBe(413);
      expect(calls).toHaveLength(before + 1);
      expect(calls.at(-1)?.key).toBe(calls[before - 1]?.key);
    },
  );

  it.each([408, 425, 429])(
    "distinguishes an answered %i from a lost creation",
    async (status) => {
      const { answer, submit, creates } = editor();
      answer
        .mockResolvedValueOnce(
          new Response(null, { status, headers: { "Retry-After": "60" } }),
        )
        .mockResolvedValueOnce(webStudioRefusalResponse("no_session"));
      await submit();
      expect(creates.paused("/navigation")).toContain("This was not created.");
      expect(creates.paused("/navigation")).toContain("The server is busy.");
      await submit();
      expect(creates.paused("/navigation")).not.toMatch(
        /couldn.t confirm|may already/i,
      );
    },
  );

  it.each([
    [
      "text that is too large",
      () => new Response(null, { status: 413 }),
      "This is too large to save.",
    ],
    [
      "a marked field",
      () =>
        Response.json(
          { errors: [{ data: { errors: [{ path: "label" }] } }] },
          { status: 400 },
        ),
      "Fix the marked fields and save again.",
    ],
    [
      "a newer version",
      () =>
        Response.json(
          {
            errors: [
              {
                data: {
                  code: "stale_document",
                  collection: "navigation",
                  id,
                  loadedAt: updatedAt,
                  savedAt: "2026-12-28T01:05:00.000Z",
                },
              },
            ],
          },
          { status: 409 },
        ),
      "It was changed somewhere else since then. Copy anything you want to keep, then open it from the list.",
    ],
  ])(
    "names the creation and the reason when a correction is refused for %s",
    async (_name, refusal, reason) => {
      const { answer, submit, creates, loseAll } = editor();
      await loseAll();
      answer.mockResolvedValueOnce(success()).mockResolvedValueOnce(refusal());
      await submit("Changed");
      const shown = creates.paused("/navigation");
      expect(shown).toContain(
        "This was created. Your latest changes are not saved.",
      );
      expect(shown).toContain(reason);
      expect(shown).not.toMatch(/couldn.t confirm/);
    },
  );

  it("keeps a JSON create through sign-in without showing a connection failure", async () => {
    const { creates, submit, calls, answer } = editor();

    answer
      .mockResolvedValueOnce(webStudioRefusalResponse("no_session"))
      .mockResolvedValueOnce(success())
      .mockResolvedValueOnce(success());

    const refused = await submit();
    expect(refused.status).toBe(401);
    expect(refused.headers.get(REFUSAL)).toBe("no_session");
    await expect(refused.json()).resolves.toEqual({
      error: creates.paused("/navigation"),
      errors: [],
    });
    expect(creates.paused("/navigation")).toContain(
      "Copy your text first, then sign in again.",
    );
    expect(creates.paused("/navigation")).toContain("This was not created.");
    await submit("Two");
    expect(calls.map(({ method, body }) => [method, body])).toEqual([
      ["POST", '{"label":"One"}'],
      ["POST", '{"label":"One"}'],
      ["PATCH", '{"label":"Two"}'],
    ]);
    expect(calls[1]?.key).toBe(calls[0]?.key);
  });

  it.each([
    [401, "no_session"],
    [409, "scope_mismatch"],
    [409, "site_mismatch"],
  ] as const)(
    "reports the current refusal %i when checking a missing menu",
    async (status, reason) => {
      const { submit, answer, loseAll } = editor();
      await loseAll();

      answer
        .mockResolvedValueOnce(success())
        .mockResolvedValueOnce(new Response(null, { status: 403 }))
        .mockResolvedValueOnce(
          new Response(null, { status, headers: { [REFUSAL]: reason } }),
        );

      const reply = await submit("Two");
      expect(reply.status).toBe(status);
      expect(reply.headers.get(REFUSAL)).toBe(reason);
    },
  );

  it("says that it couldn't confirm the change when a refusal can't be explained, and corrects the same menu later", async () => {
    const { creates, submit, calls, answer, loseAll } = editor();
    await loseAll();
    const before = calls.length;

    answer
      .mockResolvedValueOnce(success())
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockRejectedValue(new Error("offline"));

    const pending = submit("Two");

    await vi.waitFor(() =>
      expect(calls.slice(before).map(({ method }) => method)).toEqual([
        "POST",
        "PATCH",
        "POST",
      ]),
    );

    await vi.advanceTimersByTimeAsync(15_000);
    expect((await pending).status).toBe(503);
    expect(creates.paused("/navigation")).toContain("This was created.");

    answer.mockReset().mockResolvedValue(success());
    expect((await submit("Two")).status).toBe(201);
    expect(calls.at(-1)).toMatchObject({
      method: "PATCH",
      url: `${url}/${id}`,
      body: '{"label":"Two"}',
    });
  });

  it("does not ask about deletion when the organization is already unavailable", async () => {
    const { submit, calls, answer, loseAll } = editor();
    await loseAll();
    const before = calls.length;

    answer
      .mockResolvedValueOnce(success())
      .mockResolvedValueOnce(
        new Response(null, {
          status: 403,
          headers: { [REFUSAL]: "no_selection" },
        }),
      )
      .mockResolvedValueOnce(success());

    expect((await submit("Two")).status).toBe(403);
    expect(calls.slice(before).map(({ method }) => method)).toEqual([
      "POST",
      "PATCH",
    ]);
  });

  it("stops waiting for a retry as soon as the form closes", async () => {
    const { creates, submit, answer, calls } = editor();
    answer.mockRejectedValue(new Error("offline"));
    const pending = submit();
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toHaveLength(1);
    creates.close("/navigation");
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    expect((await pending).status).toBe(503);
    expect(calls).toHaveLength(1);
  });

  it("uses the profile to time out a creation and to stop starting retries", async () => {
    setLimitForTest("save.createRequestTime", 100);
    setLimitForTest("save.createRetryTime", 650);
    const { submit, answer, calls } = editor();
    answer.mockImplementation(async () => await Promise.race<Response>([]));
    const pending = submit();
    await vi.advanceTimersByTimeAsync(700);
    expect(calls.map(({ at }) => at)).toEqual([0, 600]);
    await vi.runAllTimersAsync();
    expect((await pending).status).toBe(503);
    expect(calls).toHaveLength(2);
  });

  it("stops retrying a correction at its own deadline after recovering a creation", async () => {
    const { submit, answer, calls, loseAll } = editor();
    await loseAll();
    setLimitForTest("save.correctionRetryTime", 400);
    const before = calls.length;
    answer.mockResolvedValueOnce(success());
    const pending = submit("Two");
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await pending).status).toBe(503);
    expect(calls.slice(before).map(({ method }) => method)).toEqual([
      "POST",
      "PATCH",
    ]);
  });

  it("gives the correction and deletion check their own time after a slow confirmation", async () => {
    const { submit, answer, loseAll, calls } = editor();
    await loseAll();

    const slow = async (reply: Response) => {
      vi.setSystemTime(Date.now() + 9200);

      return reply;
    };

    const busy = () => slow(new Response(null, { status: 503 }));

    answer
      .mockImplementationOnce(busy)
      .mockImplementationOnce(busy)
      .mockImplementationOnce(async () => success())
      .mockImplementationOnce(
        async () => await slow(new Response(null, { status: 403 })),
      )
      .mockResolvedValueOnce(new Response(null, { status: 410 }));

    const pending = submit("Two");
    await vi.advanceTimersByTimeAsync(2000);
    expect((await pending).status).toBe(410);
    expect(calls.slice(-2).map(({ method }) => method)).toEqual([
      "PATCH",
      "POST",
    ]);
  });

  it("retains the key through sign-in and recognizes equivalent multipart form bodies", async () => {
    const { submit, calls, answer } = editor();
    answer
      .mockResolvedValueOnce(webStudioRefusalResponse("no_session"))
      .mockResolvedValueOnce(success());
    expect((await submit("One", "church", true)).status).toBe(401);
    expect((await submit("One", "church", true)).status).toBe(201);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.key).toBe(calls[1]?.key);
    expect(calls[0]?.body).toBe(calls[1]?.body);
  });

  it.each(["close", "organization"])(
    "forgets an unconfirmed request on %s",
    async (action) => {
      const { creates, submit, calls, answer, loseAll } = editor();
      await loseAll();

      if (action === "close") {
        creates.close("/navigation");
      }

      answer.mockResolvedValueOnce(success());
      await submit("New", action === "close" ? "church" : "other");
      expect(calls[6]?.key).not.toBe(calls[0]?.key);
      expect(calls[6]?.body).toBe('{"label":"New"}');
    },
  );

  it.each([400, 403, 404, 409, 410, 413, 423])(
    "ends on a definite %i refusal",
    async (status) => {
      const { submit, calls, answer } = editor();
      answer
        .mockResolvedValueOnce(
          new Response(null, {
            status,
            headers: status === 423 ? CHECKED : undefined,
          }),
        )
        .mockResolvedValueOnce(success());
      expect((await submit()).status).toBe(status);
      await submit();
      expect(calls).toHaveLength(2);
      expect(calls[0]?.key).not.toBe(calls[1]?.key);
    },
  );
});
