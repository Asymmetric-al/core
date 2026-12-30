import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  CHECK_IN_MAX_CHARACTERS,
  CHECK_IN_MAX_REQUEST_BYTES,
  canBeStored,
  countCharacters,
} from "../../../../packages/api/src/check-in/answer";
import {
  GET,
  GET_ENTRY,
  PUT,
} from "../../../../packages/api/src/missionary-portal/check-in";
import { serviceClient } from "./admin/staff-clients";
import { staffRequests, staffRpc } from "./admin/staff-requests";

import type { Caller } from "./admin/organization-funds-fixture";
import type { JsonObject } from "@asym/database/types";

const USER = "00000000-0000-4000-9000-000000000001";
const TENANT = "00000000-0000-4000-8000-0000000000a1";
const REVISION = "00000000-0000-4000-8000-00000000c0c1";
const NEXT = "00000000-0000-4000-8000-00000000c0c2";
const OPERATION = "00000000-0000-4000-8000-00000000c0c3";
const OTHER = "00000000-0000-4000-8000-00000000c0c4";
const PATH = "/api/missionary/check-in";

const ROW = {
  body: "Tired.\nBut glad.",
  revision: REVISION,
  saved_at: "2026-12-27T01:00:00+00:00",
  kept_until: "2027-03-27T01:00:00+00:00",
};

const DRAFT = {
  text: ROW.body,
  revision: REVISION,
  savedAt: ROW.saved_at,
  keptUntil: ROW.kept_until,
};

const database =
  vi.fn<
    (
      name: string,
      args: JsonObject,
    ) => Promise<{ data: unknown; error: unknown }>
  >();

const session = staffRequests(
  "check-in-fixture",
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
    role: onStaff ? "staff" : kind,
    staffRole: onStaff ? "development" : null,
    isTenantAdmin: kind === "administrator",
    assignmentId: "00000000-0000-4000-8000-00000000a0a1",
    revision: "1",
    profileId: "00000000-0000-4000-8000-000000000001",
  };

  return auth;
}

const headers = () => ({
  "content-type": "application/json",
  ...session.headers(),
});

const ask = (path: string) =>
  new NextRequest(`https://app.example.test${path}`, { headers: headers() });

const send = async (body: string | ReadableStream, extra = {}) =>
  await PUT(
    new NextRequest(`https://app.example.test${PATH}`, {
      method: "PUT",
      headers: { ...headers(), ...extra },
      body,
      duplex: "half",
    }),
  );

const save = async (text: unknown, extra: JsonObject = {}) =>
  await send(
    JSON.stringify({
      text,
      expectedRevision: REVISION,
      operationId: OPERATION,
      ...extra,
    }),
  );

const answers = (data: unknown) =>
  database.mockResolvedValue({ data, error: null });

const fails = (code: string) =>
  database.mockResolvedValue({
    data: null,
    error: { code, message: ROW.body, hint: "", details: ROW.body },
  });

const anyText: unknown = expect.any(String);

describe("AL-2141: the private check-in's routes", () => {
  beforeEach(() => {
    database.mockReset();
    session.select(caller("missionary"));
  });

  it("gives the writer their own text, on their own session, and never caches it", async () => {
    answers({ outcome: "offered", days: 90, draft: ROW });
    const answer = await GET(ask(PATH));
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("private, no-store");
    await expect(answer.json()).resolves.toEqual({
      state: "offered",
      keptDays: 90,
      draft: DRAFT,
    });
    expect(database.mock.calls).toEqual([
      ["read_check_in_draft", { p_tenant_id: TENANT }],
    ]);
    expect(serviceClient).not.toHaveBeenCalled();
  });

  it("marks retained text as read-only when writing is withdrawn", async () => {
    answers({ outcome: "offered", days: 90, draft: ROW, read_only: true });
    await expect((await GET(ask(PATH))).json()).resolves.toEqual({
      state: "offered",
      keptDays: 90,
      draft: DRAFT,
      readOnly: true,
    });
  });

  it("says whether check-ins are offered without reading one", async () => {
    for (const [data, state] of [
      [true, "offered"],
      [false, "not_offered"],
    ]) {
      answers(data);

      await expect(
        (await GET_ENTRY(ask(`${PATH}/entry`))).json(),
      ).resolves.toEqual({ state });
    }

    expect(new Set(database.mock.calls.map(([name]) => name))).toEqual(
      new Set(["check_ins_offered"]),
    );
  });

  it("rejects a non-boolean entry answer without exposing its contents", async () => {
    const logged = vi.spyOn(console, "error").mockReturnValue(undefined);

    for (const data of ["false", null, { body: ROW.body }]) {
      answers(data);
      const answer = await GET_ENTRY(ask(`${PATH}/entry`));
      expect(answer.status).toBe(503);
      await expect(answer.text()).resolves.not.toContain("Tired");
    }

    expect(JSON.stringify(logged.mock.calls)).not.toContain("Tired");
  });

  it("reserves an empty revision without acknowledging any writing", async () => {
    answers({ outcome: "ready", revision: REVISION });
    const answer = await save("", { expectedRevision: null });

    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("private, no-store");
    await expect(answer.json()).resolves.toEqual({
      state: "ready",
      revision: REVISION,
    });
    expect(database.mock.calls).toEqual([
      [
        "save_check_in_draft",
        {
          p_tenant_id: TENANT,
          p_body: "",
          p_expected_revision: null,
          p_operation_id: OPERATION,
        },
      ],
    ]);
  });

  it("saves the text on the revision it was written on", async () => {
    answers({ outcome: "saved", days: 90, draft: { ...ROW, revision: NEXT } });
    const answer = await save(ROW.body);
    expect(answer.status).toBe(200);
    await expect(answer.json()).resolves.toEqual({
      keptDays: 90,
      draft: { ...DRAFT, revision: NEXT },
    });
    expect(database.mock.calls).toEqual([
      [
        "save_check_in_draft",
        {
          p_tenant_id: TENANT,
          p_body: ROW.body,
          p_expected_revision: REVISION,
          p_operation_id: OPERATION,
        },
      ],
    ]);
  });

  it("answers a conflict with the stored text, or with none when it is gone (AC28-C30-03)", async () => {
    for (const [stored, draft, operationId] of [
      [ROW, DRAFT, OTHER],
      [null, null, OTHER],
      [null, null, null],
    ] as const) {
      answers({
        outcome: "conflict",
        days: 90,
        draft: stored,
        operation_id: operationId,
      });
      const answer = await save("Mine");
      expect(answer.status).toBe(409);
      expect(answer.headers.get("cache-control")).toBe("private, no-store");
      await expect(answer.json()).resolves.toEqual({
        code: "conflict",
        error: anyText,
        requestId: anyText,
        keptDays: 90,
        draft,
        operationId,
      });
    }
  });

  it("keeps an empty revision distinct from no row after another device clears", async () => {
    const blank = { days: 90, draft: null, blank_revision: NEXT };
    const expected = { keptDays: 90, draft: null, blankRevision: NEXT };
    answers({ outcome: "offered", ...blank });
    await expect((await GET(ask(PATH))).json()).resolves.toEqual({
      state: "offered",
      ...expected,
    });
    answers({ outcome: "conflict", operation_id: OTHER, ...blank });
    const answer = await save("", { expectedRevision: null });
    expect(answer.status).toBe(409);
    await expect(answer.json()).resolves.toMatchObject({
      code: "conflict",
      operationId: OTHER,
      ...expected,
    });
    answers({ outcome: "saved", ...blank });
    await expect((await save("")).json()).resolves.toEqual(expected);
  });

  it("recovers a conflict with PostgreSQL IDs that have no UUID version bits", async () => {
    const revision = "00000000-0000-0000-0000-00000000c0c1";
    const operationId = "00000000-0000-0000-0000-00000000c0c2";
    const other = "00000000-0000-0000-0000-00000000c0c3";
    answers({
      outcome: "conflict",
      days: 90,
      draft: null,
      blank_revision: revision,
      operation_id: other,
    });
    const answer = await save("Mine", { operationId });
    expect(answer.status).toBe(409);
    await expect(answer.json()).resolves.toMatchObject({
      code: "conflict",
      operationId: other,
      blankRevision: revision,
    });
  });

  it("takes nothing while no period is set (AC28-C33-05)", async () => {
    answers({ outcome: "not_offered" });
    await expect((await GET(ask(PATH))).json()).resolves.toEqual({
      state: "not_offered",
    });
    const answer = await save("Mine");
    expect(answer.status).toBe(409);
    await expect(answer.json()).resolves.toMatchObject({ code: "not_offered" });
  });

  it("never confuses an empty reservation with a confirmed save or deletion", async () => {
    const logged = vi.spyOn(console, "error").mockReturnValue(undefined);
    answers({ outcome: "ready", revision: REVISION });
    expect((await save("Mine")).status).toBe(503);
    expect((await save("")).status).toBe(503);
    answers({ outcome: "saved", days: 90, draft: null });
    expect((await save("", { expectedRevision: null })).status).toBe(503);
    expect((await save("Mine")).status).toBe(503);
    expect((await save("")).status).toBe(503);
    answers({
      outcome: "saved",
      days: 90,
      draft: null,
      blank_revision: REVISION,
    });
    expect((await save("")).status).toBe(503);
    answers({ outcome: "saved", days: 90, draft: null, blank_revision: NEXT });
    const cleared = await save("");
    expect(cleared.status).toBe(200);
    await expect(cleared.json()).resolves.toEqual({
      keptDays: 90,
      draft: null,
      blankRevision: NEXT,
    });
    answers({ outcome: "saved", days: 90, draft: ROW });
    expect((await save("")).status).toBe(503);
    expect((await save("Mine")).status).toBe(503);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(ROW.body);
  });

  it("counts Unicode scalar values and refuses one too many, never cutting it (AC28-C33-03)", async () => {
    const family = "👨‍👩‍👧";
    expect(countCharacters(family)).toBe(5);
    expect(countCharacters("e\u0301")).toBe(2);

    for (const unit of ["🙂", "ก", "é", "\n"]) {
      const full = unit.repeat(CHECK_IN_MAX_CHARACTERS);
      answers({
        outcome: "saved",
        days: 90,
        draft: { ...ROW, body: full, revision: NEXT },
      });
      expect((await save(full)).status).toBe(200);
      expect(database).toHaveBeenLastCalledWith(
        "save_check_in_draft",
        expect.objectContaining({ p_body: full }),
      );
      database.mockClear();

      const refused = await save(`${full}x`);
      expect(refused.status).toBe(400);
      await expect(refused.json()).resolves.toMatchObject({
        code: "too_long",
        error: "A check-in holds at most 4,000 characters.",
      });
      expect(database).not.toHaveBeenCalled();
    }
  });

  it("refuses what the database can't hold and a body that says more than it may", async () => {
    expect(canBeStored("half \uD83D")).toBe(false);

    for (const answer of [
      await save("a\0b"),
      await save("half \uD83D"),
      await save(null),
      await save("Mine", { tenantId: USER }),
      await save("Mine", { expectedRevision: "1" }),
      await save("Mine", { expectedRevision: null }),
      await save("Mine", { operationId: "1" }),
      await send(JSON.stringify({ text: "Mine", expectedRevision: REVISION })),
      await send("{"),
    ]) {
      expect(answer.status).toBe(400);
    }

    expect(database).not.toHaveBeenCalled();
  });

  it("keeps an interrupted upload retryable without reporting a server failure", async () => {
    const logged = vi.spyOn(console, "error").mockReturnValue(undefined);

    const upload = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"text":"Tired'));
      },
      pull(controller) {
        controller.error(new Error("Connection lost"));
      },
    });

    const answer = await send(upload);

    expect(answer.status).toBe(408);
    expect(answer.headers.get("cache-control")).toContain("no-store");
    await expect(answer.text()).resolves.not.toContain("Tired");
    expect(database).not.toHaveBeenCalled();
    expect(logged).not.toHaveBeenCalled();
  });

  it("stops a request over 256 KiB, declared or not (AC28-C33-02)", async () => {
    const padded = (bytes: number) =>
      JSON.stringify({
        text: "Mine",
        expectedRevision: REVISION,
        operationId: OPERATION,
      }).padEnd(bytes);

    const streamed = (text: string) => new Blob([text]).stream();
    answers({
      outcome: "saved",
      days: 90,
      draft: { ...ROW, body: "Mine", revision: NEXT },
    });

    for (const body of [
      padded(CHECK_IN_MAX_REQUEST_BYTES),
      streamed(padded(CHECK_IN_MAX_REQUEST_BYTES)),
    ]) {
      expect((await send(body)).status).toBe(200);
    }

    database.mockClear();

    for (const [body, extra] of [
      [
        padded(CHECK_IN_MAX_REQUEST_BYTES + 1),
        { "content-length": String(CHECK_IN_MAX_REQUEST_BYTES + 1) },
      ],
      [streamed(padded(CHECK_IN_MAX_REQUEST_BYTES + 1)), {}],
    ] as const) {
      const refused = await send(body, extra);
      expect(refused.status).toBe(413);
      await expect(refused.json()).resolves.toMatchObject({
        code: "too_large",
      });
    }

    expect(database).not.toHaveBeenCalled();
  });

  it("logs a failure without a word of the text", async () => {
    const logged = vi.spyOn(console, "error").mockReturnValue(undefined);
    fails("57014");
    const refused = [await save(ROW.body), await GET(ask(PATH))];
    answers({ outcome: "saved", days: 90, draft: { body: ROW.body } });
    refused.push(await save(ROW.body));

    for (const answer of refused) {
      expect(answer.status).toBe(503);
      await expect(answer.text()).resolves.not.toContain("Tired");
    }

    expect(logged).toHaveBeenCalledTimes(refused.length);
    expect(JSON.stringify(logged.mock.calls)).not.toContain("Tired");
  });

  it("answers a person whose access ended like a stranger", async () => {
    fails("42501");

    for (const answer of [
      await GET(ask(PATH)),
      await GET_ENTRY(ask(`${PATH}/entry`)),
      await save("Mine"),
    ]) {
      expect(answer.status).toBe(404);
      expect(answer.headers.get("x-asym-route-refusal")).toBe("1");
    }
  });

  it.each(["administrator", "staff", "donor"] as const)(
    "turns away a %s before the database",
    async (kind) => {
      session.select(caller(kind));

      for (const answer of [
        await GET(ask(PATH)),
        await GET_ENTRY(ask(`${PATH}/entry`)),
        await save("Mine"),
      ]) {
        expect([401, 403, 404]).toContain(answer.status);
      }

      expect(database).not.toHaveBeenCalled();
    },
  );
});
