import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createRequests,
  isDocumentCreate,
  UNCONFIRMED_CREATE,
} from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document-create";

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

  const submit = (label = "One", scope = "church", multipart = false) => {
    const body = JSON.stringify({ label });
    const form = new FormData();
    form.set("_payload", body);

    const request = new Request(url, {
      method: "POST",
      body: multipart ? form : body,
    });

    return creates.send({ request, scope, deliver });
  };

  const loseAll = async () => {
    answer.mockRejectedValue(new Error("offline"));
    const pending = submit();
    await vi.advanceTimersByTimeAsync(15_000);
    const response = await pending;
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: UNCONFIRMED_CREATE,
    });
  };

  return { creates, calls, answer, submit, loseAll };
}

describe("Web Studio create requests", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.useRealTimers();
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

  it("stops waiting for a stalled connection within fifteen seconds and shares overlapping attempts", async () => {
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
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await pending).status).toBe(503);
    expect((await again).status).toBe(503);
    expect(deliver).toHaveBeenCalledTimes(4);
    expect(creates.paused()).toBe(true);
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
        .mockResolvedValueOnce(success());
      const pending = submit();
      await vi.advanceTimersByTimeAsync(15_000);
      expect((await pending).status).toBe(201);
      expect(calls.map((call) => call.at)).toEqual([0, 500, 1500, 3500]);
      expect(calls[0]?.key).toMatch(/^[a-f0-9-]{36}$/);
      expect(new Set(calls.map((call) => call.key)).size).toBe(1);
      expect(new Set(calls.map((call) => call.body))).toEqual(
        new Set(['{"label":"One"}']),
      );
    },
  );

  it("confirms the previous request before sending changed text, and corrects a refusal on the same document", async () => {
    const { answer, submit, calls, loseAll } = editor();
    await loseAll();

    answer
      .mockResolvedValueOnce(success())
      .mockResolvedValueOnce(
        Response.json({ message: "Choose a label" }, { status: 400 }),
      )
      .mockResolvedValueOnce(success());

    expect((await submit("Two")).status).toBe(400);
    expect((await submit("Three")).ok).toBe(true);
    expect(
      calls
        .slice(4)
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
    expect(calls[4]?.key).toBe(calls[0]?.key);
    expect(new Set(calls.slice(4).map((call) => call.key)).size).toBe(3);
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
          { status: 409 },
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
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await second).status).toBe(503);
    answer.mockImplementation(async () => success());
    await submit("Three");
    expect(calls.slice(5).every((call) => call.method === "PATCH")).toBe(true);
    expect(calls.at(-2)?.key).toBe(calls[5]?.key);
    expect(calls.at(-1)?.body).toBe('{"label":"Three"}');
  });

  it("retains the key through sign-in and recognizes equivalent multipart form bodies", async () => {
    const { submit, calls, answer } = editor();
    answer
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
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
        creates.close();
      }

      answer.mockResolvedValueOnce(success());
      await submit("New", action === "close" ? "church" : "other");
      expect(calls[4]?.key).not.toBe(calls[0]?.key);
      expect(calls[4]?.body).toBe('{"label":"New"}');
    },
  );

  it.each([400, 403, 404, 409, 410, 413, 423])(
    "ends on a definite %i refusal",
    async (status) => {
      const { submit, calls, answer } = editor();
      answer
        .mockResolvedValueOnce(new Response(null, { status }))
        .mockResolvedValueOnce(success());
      expect((await submit()).status).toBe(status);
      await submit();
      expect(calls).toHaveLength(2);
      expect(calls[0]?.key).not.toBe(calls[1]?.key);
    },
  );
});
