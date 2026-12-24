import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as sdk from "@sentry/nextjs";
import { z } from "zod";

import {
  DELETE as endEmergency,
  GET_REVIEWS as readReviews,
  POST as startEmergency,
  POST_REVIEW as reviewEmergency,
} from "../../../../../../packages/api/src/admin/member-care/emergency-access";
import { reportEmergencyAccess } from "../../../../../../packages/api/src/admin/member-care/emergency-alert";
import {
  GET as readCase,
  GET_LOG as readLog,
  GET_PEOPLE as readPeople,
  PATCH as closeCase,
  POST_ENTRY as addEntry,
  POST_TAKE_OVER as takeOver,
  PUT_PERSON as setPerson,
} from "../../../../../../packages/api/src/admin/member-care/sealed-case";
import {
  GET as readCases,
  POST as startCase,
} from "../../../../../../packages/api/src/admin/member-care/sealed-cases";
import { callerFetch, callerHeaders } from "../organization-funds-fixture";
import { staffRpc } from "../staff-requests";

const Sentry = z
  .object({
    init: z.function({ input: [z.unknown()] }),
    setUser: z.function({ input: [z.unknown()] }),
    addBreadcrumb: z.function({ input: [z.unknown()] }),
    flush: z.function({ input: [z.number()], output: z.promise(z.boolean()) }),
    close: z.function({ input: [z.number()], output: z.promise(z.boolean()) }),
  })
  .parse(sdk);

const answered = z.object({ error: z.string(), code: z.string().optional() });

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const ID = "00000000-0000-4000-8000-0000000000c1";
const OTHER = "00000000-0000-4000-8000-0000000000c2";
const TOKEN = "sealed-care-fixture";
const AT = "2026-12-24T10:00:00+00:00";
const REASON = "She called in tears and nobody on the team can be reached.";

const carer = {
  userId: "00000000-0000-4000-9000-000000000001",
  tenantId: TENANT,
  assignmentId: "00000000-0000-4000-8000-00000000a0a1",
  profileId: "00000000-0000-4000-8000-000000000001",
  email: "carer@example.org",
  revision: "1",
  role: "staff" as const,
  staffRole: "member_care" as const,
  isTenantAdmin: false,
};

type Failure = { code: string; message: string; hint?: string };

const rpc =
  vi.fn<
    (
      name: string,
      args: unknown,
    ) => Promise<{ data: unknown; error: Failure | null }>
  >();

const caseAnswer = {
  id: ID,
  personnel_id: OTHER,
  purpose: "Support after a loss",
  created_at: AT,
  closed_at: null,
  standing: "lead",
  can_take_over: false,
  awaits_review: false,
  emergency: null,
  people: [],
  emergency_people: [],
  entries: [],
  next_before_no: null,
};

const started = { id: ID, expires_at: AT, opened: 1 };

const CALLS = [
  [
    "cases",
    readCases,
    "GET",
    "",
    null,
    "sealed_care_cases",
    { p_personnel_id: ID },
    { cases: [], emergency: null },
    200,
  ],
  [
    "start",
    startCase,
    "POST",
    "",
    { purpose: "Loss", requestId: OTHER },
    "start_sealed_care_case",
    { p_personnel_id: ID, p_request_id: OTHER, p_purpose: "Loss" },
    { id: ID },
    201,
  ],
  [
    "case",
    readCase,
    "GET",
    "?before=7",
    null,
    "sealed_care_case",
    { p_case_id: ID, p_before_no: 7 },
    caseAnswer,
    200,
  ],
  [
    "close",
    closeCase,
    "PATCH",
    "",
    { closed: true },
    "set_sealed_care_case_closed",
    { p_case_id: ID, p_closed: true },
    { changed: true },
    200,
  ],
  [
    "note",
    addEntry,
    "POST",
    "",
    { content: "Hello", correctsNo: 2, requestId: OTHER },
    "add_sealed_care_entry",
    {
      p_case_id: ID,
      p_request_id: OTHER,
      p_content: "Hello",
      p_corrects_no: 2,
    },
    { entry_no: 3 },
    201,
  ],
  [
    "candidates",
    readPeople,
    "GET",
    "",
    null,
    "sealed_care_people",
    { p_case_id: ID },
    { people: [{ user_id: OTHER, name: "Cam" }] },
    200,
  ],
  [
    "person",
    setPerson,
    "PUT",
    "",
    { userId: OTHER, careRole: null },
    "set_sealed_care_participant",
    { p_case_id: ID, p_user_id: OTHER, p_care_role: null },
    { changed: true },
    200,
  ],
  [
    "log",
    readLog,
    "GET",
    `?before=${encodeURIComponent(AT)}&id=${OTHER}`,
    null,
    "sealed_care_case_log",
    { p_case_id: ID, p_before: AT, p_before_id: OTHER },
    { items: [], has_more: false },
    200,
  ],
  [
    "take over",
    takeOver,
    "POST",
    "",
    null,
    "take_over_sealed_care_case",
    { p_case_id: ID },
    { changed: true },
    200,
  ],
  [
    "emergency",
    startEmergency,
    "POST",
    "",
    { reason: REASON, requestId: OTHER },
    "start_sealed_care_emergency",
    { p_personnel_id: ID, p_request_id: OTHER, p_reason: REASON },
    started,
    201,
  ],
  [
    "end",
    endEmergency,
    "DELETE",
    "",
    null,
    "end_sealed_care_emergency",
    { p_emergency_id: ID },
    { changed: true },
    200,
  ],
  [
    "reviews",
    readReviews,
    "GET",
    "",
    null,
    "sealed_care_reviews",
    {},
    { reviews: [] },
    200,
  ],
  [
    "review",
    reviewEmergency,
    "POST",
    "",
    { note: "Asked" },
    "review_sealed_care_emergency",
    { p_review_id: ID, p_note: "Asked", p_saw_take_over: null },
    { changed: true },
    200,
  ],
  [
    "participant's review",
    reviewEmergency,
    "POST",
    "",
    { note: "Asked", sawTakeOver: true },
    "review_sealed_care_emergency",
    { p_review_id: ID, p_note: "Asked", p_saw_take_over: true },
    { changed: true },
    200,
  ],
] as const;

const session = { fresh: true };

type Handler = (typeof CALLS)[number][1];

async function database(url: URL, request: Request): Promise<Response> {
  const name = url.pathname.slice("/rest/v1/rpc/".length);

  if (name === "check_staff_session") {
    if (!session.fresh) {
      return Response.json({
        state: "active",
        user_id: carer.userId,
        session_id: "session",
        proof: null,
      });
    }

    return await staffRpc(url, request, carer.userId, TENANT, rpc);
  }

  const { data, error } = await rpc(name, await request.json());

  return Response.json(error ?? data, { status: error ? 400 : 200 });
}

function serve(staffRole: "finance" | "member_care" = "member_care") {
  vi.stubGlobal("fetch", callerFetch({ ...carer, staffRole }, database, TOKEN));
}

async function ask(
  handler: Handler,
  method: string,
  search = "",
  body: unknown = null,
  id = ID,
) {
  const handle: (
    request: NextRequest,
    context: { params: Promise<{ id: string }> },
  ) => Promise<Response> = handler;

  return await handle(
    new NextRequest(`https://admin.asymmetric.al/api/x${search}`, {
      method,
      headers: {
        ...callerHeaders(carer, TOKEN),
        ...(body !== null && { "content-type": "application/json" }),
        "x-asym-name-tenant": "core",
      },
      ...(body !== null && { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ id }) },
  );
}

beforeEach(() => {
  rpc.mockReset();
  session.fresh = true;
  serve();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("sealed Member Care routes (AL-2899)", () => {
  it.each(CALLS)(
    "%s: asks the database as the caller and never stores the answer",
    async (_name, handler, method, search, body, fn, args, answer, status) => {
      rpc.mockResolvedValue({ data: answer, error: null });
      const response = await ask(handler, method, search, body);
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toContain("no-store");
      await expect(response.json()).resolves.toEqual(answer);
      expect(rpc.mock.calls).toEqual([[fn, args]]);
    },
  );

  it("reads the first page of a case and of its log without a cursor, and no page for half a cursor", async () => {
    rpc.mockResolvedValueOnce({ data: caseAnswer, error: null });
    const firstNotes = await ask(readCase, "GET");
    expect(firstNotes.status).toBe(200);
    rpc.mockResolvedValueOnce({
      data: { items: [], has_more: false },
      error: null,
    });
    const firstLog = await ask(readLog, "GET");
    expect(firstLog.status).toBe(200);
    expect(rpc.mock.calls).toEqual([
      ["sealed_care_case", { p_case_id: ID, p_before_no: null }],
      [
        "sealed_care_case_log",
        { p_case_id: ID, p_before: null, p_before_id: null },
      ],
    ]);
    const half = await ask(readLog, "GET", `?id=${OTHER}`);
    expect(half.status).toBe(404);
  });

  it.each(CALLS.filter(([name]) => name !== "reviews"))(
    "%s: answers an id that is no id like an unknown case, before the database",
    async (_name, handler, method, _search, body) => {
      rpc.mockResolvedValue({
        data: null,
        error: { code: "P0002", message: "Not found" },
      });

      const unknown = await ask(handler, method, "", body);
      rpc.mockClear();
      const malformed = await ask(handler, method, "", body, "x");
      expect(malformed.status).toBe(404);
      expect(unknown.status).toBe(404);
      expect(answered.parse(await malformed.json())).toEqual(
        answered.parse(await unknown.json()),
      );
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it.each(CALLS)(
    "%s: refuses staff without Member Care access before the database",
    async (_name, handler, method, search, body) => {
      serve("finance");
      const response = await ask(handler, method, search, body);
      expect(response.status).toBe(403);
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it("asks for a fresh sign-in before emergency access, and for nothing else", async () => {
    session.fresh = false;

    const refused = await ask(startEmergency, "POST", "", {
      reason: REASON,
      requestId: OTHER,
    });

    expect(refused.status).toBe(403);
    expect(answered.parse(await refused.json()).code).toBe(
      "FRESH_PROOF_REQUIRED",
    );
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValue({
      data: { cases: [], emergency: null },
      error: null,
    });
    const read = await ask(readCases, "GET");
    expect(read.status).toBe(200);
  });

  it.each([
    ["SEALED_CARE_OWN_RECORD", 403, "your own record"],
    ["SEALED_CARE_LEAD_ONLY", 403, "Only a lead"],
    ["SEALED_CARE_READ_ONLY", 403, "not write"],
    ["SEALED_CARE_CLOSED", 409, "closed"],
    ["SEALED_CARE_PERSON", 409, "can’t be on the case"],
    ["SEALED_CARE_LAST_LEAD", 409, "needs a lead"],
    ["SEALED_CARE_HAS_LEAD", 409, "has a lead"],
    ["SEALED_CARE_USE_REVIEWED", 409, "start emergency access again"],
    ["SEALED_CARE_REVIEW_CHANGED", 409, "This changed. Read it again."],
    ["SEALED_CARE_REVIEW_FIRST", 409, "after somebody has reviewed"],
    ["SEALED_CARE_REQUEST_REUSED", 409, "already sent"],
  ])("says what to do about %s", async (hint, status, words) => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "55000", message: "Refused", hint },
    });
    const response = await ask(takeOver, "POST");
    expect(response.status).toBe(status);
    const said = answered.parse(await response.json());
    expect(said.code).toBe(hint);
    expect(said.error).toContain(words);
  });

  it.each(["42501", "22004"])(
    "answers 403 when access ended during the request (%s)",
    async (code) => {
      rpc.mockResolvedValue({ data: null, error: { code, message: "x" } });
      const response = await ask(readCase, "GET");
      expect(response.status).toBe(403);
    },
  );

  it("keeps the words of a database failure to itself", async () => {
    const said = vi.spyOn(console, "error").mockReturnValue();
    rpc.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: "Lantern-word" },
    });
    const response = await ask(readCase, "GET");
    expect(response.status).toBe(500);
    await expect(response.text()).resolves.not.toContain("Lantern-word");
    expect(JSON.stringify(said.mock.calls)).not.toContain("Lantern-word");
  });

  it.each([
    [startCase, { purpose: " " }],
    [startCase, { purpose: "x".repeat(201) }],
    [startEmergency, { reason: "urgent" }],
    [startEmergency, { reason: "!".repeat(40) }],
    [startEmergency, { reason: "x".repeat(1001) }],
    [addEntry, { content: "" }],
    [addEntry, { content: "x".repeat(20_001) }],
    [setPerson, { userId: OTHER, careRole: "emergency" }],
    [reviewEmergency, { note: " " }],
    [reviewEmergency, { note: "Asked", sawTakeOver: "no" }],
  ] as const)("refuses unusable input %# in words", async (handler, body) => {
    const response = await ask(handler, "POST", "", body);
    expect(response.status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("tells the error tracker only which organization used emergency access, and nothing when it was refused", async () => {
    const envelopes: unknown[] = [];
    Sentry.init({
      dsn: "https://public@example.invalid/1",
      defaultIntegrations: false,
      transport: () => ({
        send: async (envelope: unknown) => {
          envelopes.push(envelope);

          return { statusCode: 200 };
        },
        flush: async () => true,
      }),
    });
    Sentry.setUser({ id: carer.userId });
    Sentry.addBreadcrumb({ message: `read ${ID}` });

    rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "55000", message: "x", hint: "SEALED_CARE_OWN_RECORD" },
    });
    await ask(startEmergency, "POST", "", {
      reason: REASON,
      requestId: OTHER,
    });
    await Sentry.flush(1000);
    expect(envelopes).toEqual([]);

    rpc.mockResolvedValueOnce({ data: started, error: null });
    await ask(startEmergency, "POST", "", {
      reason: REASON,
      requestId: OTHER,
    });
    await Sentry.flush(1000);
    await Sentry.close(1000);
    expect(envelopes).toHaveLength(1);
    const sent = JSON.stringify(envelopes);
    expect(sent).toContain("Member Care emergency access started");
    expect(sent).toContain(`"organizationId":"${TENANT}"`);

    for (const secret of [ID, carer.userId, carer.email, REASON, "/api/x"]) {
      expect(sent).not.toContain(secret);
    }
  });

  it("does not let a failing error tracker stop emergency access", () => {
    const said = vi.spyOn(console, "error").mockReturnValue();
    reportEmergencyAccess(TENANT, () => {
      throw new Error("Lantern-word");
    });
    expect(said.mock.calls).toEqual([
      ["[member-care] emergency_alert_unavailable"],
    ]);
  });
});
