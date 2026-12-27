// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sessionEndsAndThePersonReturns } from "../../helpers/session-return";
import { isString } from "../../helpers/workflow-values";
import { useCreateLinkedCrmNote } from "../../../../packages/database/hooks/admin-crm-detail";
import { useAdminCrmNotesGrid } from "../../../../packages/database/hooks/admin-crm-notes";
import { isCrmNoteOutcomeUnknown } from "../../../../packages/database/hooks/crm-note-submission";
import {
  forgetUnconfirmedChange,
  hasUnconfirmedChange,
} from "../../../../packages/database/session-hold";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const LIST = {
  configured: true,
  filters: { search: null },
  hasMore: false,
  limit: 50,
  missing: [],
  mode: "local",
  nextCursor: null,
  rollback: { existingCrmPath: "/crm" },
  rows: [],
  sort: { direction: "desc", field: "updatedAt" },
};

let replies: (() => Promise<Response>)[] = [];
const posted: { key: string | null; body: unknown }[] = [];

beforeEach(() => {
  getQueryClient().clear();
  replies = [];
  posted.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path: string, init: RequestInit = {}) => {
      if (init.method !== "POST") {
        return Response.json(LIST);
      }

      if (!isString(init.body)) {
        throw new TypeError("Expected a JSON request body");
      }

      posted.push({
        key: new Headers(init.headers).get("idempotency-key"),
        body: JSON.parse(init.body),
      });
      const next = replies.shift();

      if (!next) {
        throw new Error("no reply queued");
      }

      return await next();
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

function Wrapper({ children }: { children: ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}

const saved = () =>
  Promise.resolve(Response.json({ note: { id: "note" } }, { status: 201 }));

const lost = () => Promise.reject(new TypeError("Failed to fetch"));

async function attempt<Result>(run: () => Promise<Result>) {
  await act(async () => {
    await run().catch(() => undefined);
  });
}

describe("one submission key for each CRM note the screen submits", () => {
  it.each([
    [
      "the notes page",
      () => {
        const { result } = renderHook(() => useAdminCrmNotesGrid(), {
          wrapper: Wrapper,
        });

        return (input: { title: string; body: string }) =>
          result.current.createNote(input);
      },
    ],
    [
      "the record drawer",
      () => {
        const { result } = renderHook(
          () => useCreateLinkedCrmNote("record-1"),
          { wrapper: Wrapper },
        );

        return (input: { title: string; body: string }) =>
          result.current.mutateAsync({
            ...input,
            linkedRecordId: "record-1",
            linkedRecordType: "donor_profile",
          });
      },
    ],
  ])(
    "%s sends the same key when it retries a submission and a new one for the next",
    async (_screen, mount) => {
      const create = mount();
      const note = { title: "Visit", body: "Family is well." };
      replies.push(lost, saved, saved, lost, saved);
      await attempt(() => create(note));
      await attempt(() => create(note));
      await attempt(() => create(note));
      await attempt(() => create({ ...note, body: "Changed" }));
      await attempt(() => create({ ...note, body: "Changed again" }));
      const keys = posted.map((post) => post.key);
      expect(keys).toHaveLength(5);

      for (const key of keys) {
        expect(key).toMatch(UUID);
      }

      expect(keys[1]).toBe(keys[0]);
      expect(keys[2]).not.toBe(keys[1]);
      expect(keys[3]).not.toBe(keys[2]);
      expect(keys[4]).not.toBe(keys[3]);

      for (const post of posted) {
        expect(post.body).not.toHaveProperty("idempotencyKey");
      }
    },
  );

  it("produces the same idempotency key when retrying a payload with reordered properties or undefined keys", async () => {
    const { result } = renderHook(() => useAdminCrmNotesGrid(), {
      wrapper: Wrapper,
    });

    replies.push(lost, lost, saved, saved);

    const note = {
      title: "Visit",
      body: "Family is well.",
      visibility: undefined,
    };

    await attempt(() => result.current.createNote(note));
    await attempt(() =>
      result.current.createNote({
        body: "Family is well.",
        title: "Visit",
      }),
    );
    await attempt(() =>
      result.current.createNote({
        body: "Family is well.",
        title: "Visit",
      }),
    );
    await attempt(() =>
      result.current.createNote({
        title: "Visit",
        body: "Family is well.",
      }),
    );

    const keys = posted.map((post) => post.key);
    expect(keys).toHaveLength(4);

    for (const key of keys) {
      expect(key).toMatch(UUID);
    }

    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
    expect(keys[3]).not.toBe(keys[2]);
  });

  it.each([
    ["network failure", () => Promise.reject(new TypeError("Failed to fetch"))],
    [
      "503 response",
      () =>
        Promise.resolve(
          Response.json({ error: "Service unavailable" }, { status: 503 }),
        ),
    ],
    [
      "408 timeout",
      () =>
        Promise.resolve(
          Response.json({ error: "Request timeout" }, { status: 408 }),
        ),
    ],
    [
      "non-JSON 400 error body",
      () =>
        Promise.resolve(
          new Response("Bad Gateway", {
            status: 400,
            headers: { "content-type": "text/plain" },
          }),
        ),
    ],
    [
      "unreadable 201 receipt",
      () => Promise.resolve(Response.json({ ok: true }, { status: 201 })),
    ],
  ])("marks %s as an unconfirmed outcome", async (_label, reply) => {
    const { result } = renderHook(() => useAdminCrmNotesGrid(), {
      wrapper: Wrapper,
    });

    replies.push(reply);
    const errors: Error[] = [];

    await act(async () => {
      try {
        await result.current.createNote({
          title: "Visit",
          body: "Family is well.",
        });
      } catch (error) {
        if (!(error instanceof Error)) {
          throw new TypeError("Expected an Error", { cause: error });
        }

        errors.push(error);
      }
    });

    const [caught] = errors;
    expect(isCrmNoteOutcomeUnknown(caught)).toBe(true);
  });

  it("treats definite 4xx JSON refusals as confirmed refusals, not unknown outcomes", async () => {
    const { result } = renderHook(() => useAdminCrmNotesGrid(), {
      wrapper: Wrapper,
    });

    replies.push(() =>
      Promise.resolve(
        Response.json({ error: "Note title is required." }, { status: 422 }),
      ),
    );
    const errors: Error[] = [];

    await act(async () => {
      try {
        await result.current.createNote({
          title: "Visit",
          body: "Family is well.",
        });
      } catch (error) {
        if (!(error instanceof Error)) {
          throw new TypeError("Expected an Error", { cause: error });
        }

        errors.push(error);
      }
    });

    const [caught] = errors;
    expect(isCrmNoteOutcomeUnknown(caught)).toBe(false);

    if (!caught) {
      throw new TypeError("Expected an Error");
    }

    expect(caught.message).toBe("Note title is required.");
  });

  it("mints a fresh key for the same text after clearing a pending unconfirmed submission", async () => {
    const { result } = renderHook(() => useAdminCrmNotesGrid(), {
      wrapper: Wrapper,
    });

    const note = { title: "Visit", body: "Family is well." };
    replies.push(lost, saved);

    await act(async () => {
      await expect(result.current.createNote(note)).rejects.toThrow(
        /may have been saved/,
      );
    });
    act(() => {
      result.current.clearPendingNote();
    });
    await act(async () => {
      await result.current.createNote(note);
    });

    expect(posted).toHaveLength(2);
    expect(posted[0]?.key).toMatch(UUID);
    expect(posted[1]?.key).toMatch(UUID);
    expect(posted[1]?.key).not.toBe(posted[0]?.key);
  });
});

describe("a second note for a record while the first is being saved", () => {
  const noteOf = (body: string) => ({
    title: "Visit",
    body,
    linkedRecordId: "record-1",
    linkedRecordType: "donor_profile" as const,
  });

  async function submitTwo() {
    const { result } = renderHook(() => useCreateLinkedCrmNote("record-1"), {
      wrapper: Wrapper,
    });

    const first = Promise.withResolvers<Response>();
    replies.push(() => first.promise, saved, saved);
    let results: Promise<PromiseSettledResult<unknown>[]> = Promise.resolve([]);
    await act(async () => {
      results = Promise.allSettled([
        result.current.mutateAsync(noteOf("First")),
        result.current.mutateAsync(noteOf("Second")),
      ]);
    });
    expect(posted).toHaveLength(1);

    return {
      result,
      finish: async () => {
        await act(async () => {
          first.resolve(await saved());
          await results;
        });

        return (await results).map(({ status }) => status);
      },
    };
  }

  const bodies = () => posted.map(({ body }) => body);

  it("goes out when its turn comes", async () => {
    const { finish } = await submitTwo();

    await expect(finish()).resolves.toEqual(["fulfilled", "fulfilled"]);
    expect(bodies()).toMatchObject([{ body: "First" }, { body: "Second" }]);
    expect(hasUnconfirmedChange()).toBe(false);
  });

  it("fails and says so when the session ended before its turn, and goes out when it is submitted again", async () => {
    const { result, finish } = await submitTwo();
    sessionEndsAndThePersonReturns();

    await expect(finish()).resolves.toEqual(["fulfilled", "rejected"]);
    expect(bodies()).toMatchObject([{ body: "First" }]);
    expect(hasUnconfirmedChange()).toBe(true);
    forgetUnconfirmedChange();

    await act(async () => {
      await result.current.mutateAsync(noteOf("Second"));
    });
    expect(bodies()).toMatchObject([{ body: "First" }, { body: "Second" }]);
  });
});
