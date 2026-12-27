import { serviceClient } from "./admin/staff-clients";
import { staffRequests, staffRpc } from "./admin/staff-requests";
import type { Caller } from "./admin/organization-funds-fixture";
import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  GET as staffGET,
  POST as staffPOST,
  PUT as staffPUT,
} from "../../../../packages/api/src/admin/starting-guide";
import {
  GET as missionaryGET,
  GET_ENTRY as entryGET,
  GET_INVITATION as invitationGET,
  PUT_INVITATION as invitationPUT,
} from "../../../../packages/api/src/missionary-portal/starting-guide";

const USER = "00000000-0000-4000-9000-000000000001";
const TENANT = "00000000-0000-4000-8000-0000000000a1";
const COMMAND = "00000000-0000-4000-8000-00000000c0c1";
const CORRELATION = "11111111-1111-4111-8111-111111111111";

const GUIDE = {
  title: "Getting started",
  introduction: "Welcome.",
  suggestions: [{ heading: "Say hello", advice: "Write to one partner." }],
};

const STANDING_ROW = {
  revision: 2,
  state: "available",
  release_number: 1,
  published_at: "2026-12-23T01:00:00Z",
  disabled_at: null,
  draft_saved_at: "2026-12-23T00:59:00Z",
  unpublished_changes: false,
};

const STANDING = {
  revision: 2,
  state: "available",
  releaseNumber: 1,
  publishedAt: "2026-12-23T01:00:00Z",
  disabledAt: null,
  draftSavedAt: "2026-12-23T00:59:00Z",
  unpublishedChanges: false,
};

const database =
  vi.fn<
    (
      name: string,
      args: JsonObject,
    ) => Promise<{ data: unknown; error: unknown }>
  >();

const session = staffRequests(
  "guide-fixture",
  async (url, request) =>
    await staffRpc(url, request, USER, TENANT, async (name, args) =>
      name === "check_staff_session"
        ? { data: null, error: null }
        : await database(name, args),
    ),
);

function caller(kind: "administrator" | "staff" | "missionary" | "donor") {
  const onStaff = kind === "administrator" || kind === "staff";

  const auth: Caller = {
    userId: USER,
    email: "member@example.org",
    tenantId: TENANT,
    role: kind === "missionary" || kind === "donor" ? kind : "staff",
    staffRole: onStaff ? "development" : null,
    isTenantAdmin: kind === "administrator",
    assignmentId: "00000000-0000-4000-8000-00000000a0a1",
    revision: "1",
    profileId: "00000000-0000-4000-8000-000000000001",
  };

  return auth;
}

function ask(path: string, method: "GET" | "PUT" | "POST", body?: JsonObject) {
  return new NextRequest(`https://app.example.test${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-request-id": CORRELATION,
      ...session.headers(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const readStaff = async () =>
  await staffGET(ask("/api/admin/starting-guide", "GET"));

const save = async (extra: JsonObject = {}) =>
  await staffPUT(
    ask("/api/admin/starting-guide", "PUT", {
      draft: GUIDE,
      expectedRevision: 1,
      commandId: COMMAND,
      ...extra,
    }),
  );

const change = async (body: JsonObject) =>
  await staffPOST(ask("/api/admin/starting-guide", "POST", body));

const PUBLISH = { action: "publish", expectedRevision: 1, commandId: COMMAND };

const DISABLE = { action: "disable", releaseNumber: 1, commandId: COMMAND };

const row = (outcome: string) => ({
  data: { outcome, release_number: 1, current: STANDING_ROW },
  error: null,
});

const problem = (code: string) => ({
  data: null,
  error: { code, message: "refused", hint: null, details: null },
});

const anyText: unknown = expect.any(String);

describe("AL-2147: the starting guide's routes", () => {
  beforeEach(() => {
    database.mockReset();
    session.select(caller("administrator"));
  });

  it("gives staff the standing and the draft, and never caches it", async () => {
    database.mockResolvedValue({
      data: { ...STANDING_ROW, draft: GUIDE },
      error: null,
    });
    const answer = await readStaff();
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("private, no-store");
    await expect(answer.json()).resolves.toEqual({
      standing: STANDING,
      draft: GUIDE,
    });
    expect(serviceClient).not.toHaveBeenCalled();
  });

  it("answers with no draft before anybody wrote one", async () => {
    database.mockResolvedValue({
      data: {
        ...STANDING_ROW,
        revision: 0,
        state: "not_offered",
        release_number: null,
        published_at: null,
        draft_saved_at: null,
        draft: null,
      },
      error: null,
    });
    await expect((await readStaff()).json()).resolves.toMatchObject({
      standing: { state: "not_offered", revision: 0 },
      draft: null,
    });
  });

  it("sends each change with the caller's own organization", async () => {
    database.mockResolvedValue(row("applied"));

    for (const answer of [
      await save(),
      await change(PUBLISH),
      await change(DISABLE),
    ]) {
      expect(answer.status).toBe(200);
      await expect(answer.json()).resolves.toEqual({
        outcome: "applied",
        standing: STANDING,
      });
    }

    expect(database.mock.calls).toEqual([
      [
        "save_workspace_guide_draft",
        {
          p_tenant_id: TENANT,
          p_draft: GUIDE,
          p_expected_revision: 1,
          p_command_id: COMMAND,
        },
      ],
      [
        "publish_workspace_guide",
        {
          p_tenant_id: TENANT,
          p_expected_revision: 1,
          p_command_id: COMMAND,
          p_correlation_id: anyText,
        },
      ],
      [
        "disable_workspace_guide",
        {
          p_tenant_id: TENANT,
          p_release_number: 1,
          p_command_id: COMMAND,
          p_correlation_id: anyText,
        },
      ],
    ]);
  });

  it.each(["stale", "semantic_conflict", "draft_not_ready"])(
    "refuses %s with 409 and its own code",
    async (outcome) => {
      database.mockResolvedValue(row(outcome));
      const answer = await change(PUBLISH);
      expect(answer.status).toBe(409);
      await expect(answer.json()).resolves.toMatchObject({ code: outcome });
    },
  );

  it("sends where the guide stands now with every stale answer", async () => {
    database.mockResolvedValue(row("stale"));

    for (const answer of [
      await save(),
      await change(PUBLISH),
      await change(DISABLE),
    ]) {
      expect(answer.status).toBe(409);
      expect(answer.headers.get("cache-control")).toBe("private, no-store");
      await expect(answer.json()).resolves.toEqual({
        code: "stale",
        error: anyText,
        requestId: anyText,
        standing: STANDING,
      });
    }
  });

  it.each([
    ["a NUL character", { title: "a\0b" }],
    ["half an emoji", { title: "\uD83D" }],
    ["a title over its limit", { title: "x".repeat(121) }],
    ["an unknown field", { link: "https://example.org" }],
    [
      "too many suggestions",
      {
        suggestions: Array.from({ length: 21 }, () => ({
          heading: "a",
          advice: "b",
        })),
      },
    ],
  ])("refuses %s before it reaches the database", async (_, extra) => {
    const answer = await save({ draft: { ...GUIDE, ...extra } });
    expect(answer.status).toBe(400);
    expect(database).not.toHaveBeenCalled();
  });

  it("counts characters as people do: 120 emoji fit in a title", async () => {
    database.mockResolvedValue(row("applied"));
    const draft = { ...GUIDE, title: "🙂".repeat(120) };
    expect((await save({ draft })).status).toBe(200);
  });

  it("refuses a body that names another organization or an unknown action", async () => {
    expect((await save({ tenantId: USER })).status).toBe(400);
    expect((await change({ ...PUBLISH, action: "erase" })).status).toBe(400);
    expect(database).not.toHaveBeenCalled();
  });

  it.each(["staff", "missionary", "donor"] as const)(
    "turns away %s without the capability before the database",
    async (kind) => {
      session.select(caller(kind));

      for (const answer of [
        await readStaff(),
        await save(),
        await change(PUBLISH),
        await change(DISABLE),
      ]) {
        expect([401, 403, 404]).toContain(answer.status);
      }

      expect(database).not.toHaveBeenCalled();
    },
  );

  it("says a change was not made only when the database proves it", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined);
    database.mockResolvedValue(problem("40001"));
    await expect((await save()).json()).resolves.toMatchObject({
      error: "The change wasn’t made. Try again.",
    });
    database.mockResolvedValue(problem("08006"));
    const unsure = await save();
    expect(unsure.status).toBe(503);
    await expect(unsure.text()).resolves.toContain("couldn’t be confirmed");
  });

  it("gives a missionary the offered guide and nothing about its handling", async () => {
    session.select(caller("missionary"));
    database.mockResolvedValue({
      data: { outcome: "offered", guide: GUIDE },
      error: null,
    });

    const whole = await missionaryGET(
      ask("/api/missionary/starting-guide", "GET"),
    );

    expect(whole.headers.get("cache-control")).toBe("private, no-store");
    await expect(whole.json()).resolves.toEqual({
      state: "offered",
      guide: GUIDE,
    });

    const entry = await entryGET(
      ask("/api/missionary/starting-guide/entry", "GET"),
    );

    await expect(entry.json()).resolves.toEqual({
      state: "offered",
      title: "Getting started",
    });
    expect(new Set(database.mock.calls.map(([name]) => name))).toEqual(
      new Set(["read_offered_starting_guide"]),
    );
  });

  it("tells a failed read apart from no guide", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined);
    session.select(caller("missionary"));
    database.mockResolvedValue({
      data: { outcome: "not_offered" },
      error: null,
    });

    const none = await missionaryGET(
      ask("/api/missionary/starting-guide", "GET"),
    );

    await expect(none.json()).resolves.toEqual({ state: "not_offered" });

    for (const broken of [problem("57014"), { data: {}, error: null }]) {
      database.mockResolvedValue(broken);

      const answer = await missionaryGET(
        ask("/api/missionary/starting-guide", "GET"),
      );

      expect(answer.status).toBe(503);
    }
  });

  it.each(["administrator", "donor"] as const)(
    "does not serve the missionary's read to a %s",
    async (kind) => {
      session.select(caller(kind));

      const answer = await missionaryGET(
        ask("/api/missionary/starting-guide", "GET"),
      );

      expect([401, 403, 404]).toContain(answer.status);
      expect(database).not.toHaveBeenCalled();
    },
  );

  describe("the invitation on Home", () => {
    const INVITATION = "/api/missionary/starting-guide/invitation";
    const read = async () => await invitationGET(ask(INVITATION, "GET"));

    const choose = async (body: JsonObject) =>
      await invitationPUT(ask(INVITATION, "PUT", body));

    beforeEach(() => {
      session.select(caller("missionary"));
    });

    it("reads and changes the caller's own choice, and never caches it", async () => {
      for (const hidden of [true, false]) {
        database.mockResolvedValue({ data: hidden, error: null });

        for (const answer of [await read(), await choose({ hidden })]) {
          expect(answer.status).toBe(200);
          expect(answer.headers.get("cache-control")).toBe("private, no-store");
          await expect(answer.json()).resolves.toEqual({ hidden });
        }

        expect(database.mock.calls).toEqual([
          ["starting_guide_invitation_hidden", { p_tenant_id: TENANT }],
          [
            "set_starting_guide_invitation_hidden",
            { p_tenant_id: TENANT, p_hidden: hidden },
          ],
        ]);
        database.mockClear();
      }
    });

    it.each([
      {},
      { hidden: "yes" },
      { hidden: null },
      { hidden: true, userId: USER },
    ])("refuses the body %j before the database", async (body) => {
      expect((await choose(body)).status).toBe(400);
      expect(database).not.toHaveBeenCalled();
    });

    it("says so when the choice can't be read or saved", async () => {
      vi.spyOn(console, "error").mockReturnValue(undefined);

      for (const broken of [problem("57014"), { data: null, error: null }]) {
        database.mockResolvedValue(broken);
        const unread = await read();
        expect(unread.status).toBe(503);
        await expect(unread.text()).resolves.toContain("couldn’t be read");
        const unsaved = await choose({ hidden: true });
        expect(unsaved.status).toBe(503);
        await expect(unsaved.text()).resolves.toContain("couldn’t be saved");
      }

      database.mockResolvedValue(problem("42501"));
      expect((await read()).status).toBe(404);
      expect((await choose({ hidden: true })).status).toBe(404);
    });

    it.each(["administrator", "staff", "donor"] as const)(
      "turns away a %s before the database",
      async (kind) => {
        session.select(caller(kind));

        for (const answer of [await read(), await choose({ hidden: true })]) {
          expect([401, 403, 404]).toContain(answer.status);
        }

        expect(database).not.toHaveBeenCalled();
      },
    );
  });
});
