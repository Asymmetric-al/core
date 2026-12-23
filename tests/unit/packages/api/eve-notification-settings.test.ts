import { eveCookie, eveRequest, stubEveSession } from "./eve-route-fixture";
import { jsonObjectSchema } from "../../../../packages/database/types/json";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, test, vi } from "vitest";
import { z } from "zod";

import { eveRpcClient } from "./eve-rpc-client";
import type { EveRpcReply } from "./eve-rpc-client";
import { defined } from "../../../../packages/api/tests/fixtures/defined";
import { SupabaseQuery } from "../../../../packages/api/tests/fixtures/supabase-query";

import { createEngagedEveKillSwitchState } from "../../../../packages/api/src/eve/governance/types";
import {
  setEveNotificationRecipient,
  updateEveNotificationChannel,
} from "../../../../packages/api/src/eve/notifications/store";
import { fakeServiceClient } from "../../../fixtures/fake-service-client";

import type { CommandClient } from "../../../../packages/api/src/posts/command-client";
import type { AuthContext } from "@asym/auth/context";
import {
  GET as readSettings,
  PATCH as saveSettings,
  createEveNotificationPatch,
} from "../../../../packages/api/src/eve/notifications/route";

type SessionState = {
  auth: AuthContext | null;
  service: ReturnType<typeof serviceKey> | null;
  scopes: unknown[];
  sessionCalls: { name: string; args: Parameters<CommandClient["rpc"]>[1] }[];
  replies: Partial<Record<string, EveRpcReply>>;
};

function directoryQuery(reply: EveRpcReply) {
  const filters: [string, unknown][] = [];
  let pageFrom: number | null = null;
  let pageTo: number | null = null;

  const execute = async () => {
    if (reply.error !== null || !Array.isArray(reply.data)) {
      return reply;
    }

    let rows = z
      .array(z.record(z.string(), z.unknown()))
      .parse(reply.data)
      .filter((row) => filters.every(([col, val]) => row[col] === val));

    if (pageFrom !== null && pageTo !== null) {
      rows = rows.slice(pageFrom, pageTo + 1);
    }

    return { data: rows, error: null };
  };

  class DirectoryQuery extends SupabaseQuery<EveRpcReply> {
    protected result() {
      return execute();
    }

    eq(column: string, value: unknown) {
      filters.push([column, value]);

      return this;
    }

    order() {
      return this;
    }

    range(from: number, to: number) {
      pageFrom = from;
      pageTo = to;

      return this;
    }
  }

  return new DirectoryQuery();
}

const state = vi.hoisted((): SessionState => ({
  auth: null,
  service: null,
  scopes: [],
  sessionCalls: [],
  replies: {},
}));

function GET(req: NextRequest) {
  return eveRequest(req, readSettings);
}

function PATCH(req: NextRequest) {
  const auth = defined(state.auth);

  return eveRequest(
    req,
    auth.assignment
      ? saveSettings
      : createEveNotificationPatch(async () => auth),
  );
}

async function answer(url: URL, req: Request) {
  state.scopes.push({
    tenantId: req.headers.get("x-asym-tenant"),
    assignmentId: req.headers.get("x-asym-assignment"),
  });
  const params = url.searchParams;

  if (req.method === "GET") {
    const name = url.pathname.slice("/rest/v1/".length);

    if (
      !url.pathname.startsWith("/rest/v1/") ||
      ![
        "eve_notification_channel_configs",
        "eve_notification_recipient_configs",
        "eve_notification_records",
      ].includes(name) ||
      params.get("tenant_id") !== `eq.${TENANT}`
    ) {
      throw new Error(`Unexpected notification table ${name}`);
    }

    const query = defined(state.service).from(name);
    query
      .select(z.string().parse(params.get("select")))
      .eq("tenant_id", TENANT);
    const [key, direction] = z.string().parse(params.get("order")).split(".");
    query.order(defined(key), { ascending: direction !== "desc" });

    if (params.has("offset")) {
      const offset = Number(params.get("offset"));
      query.range(offset, offset + Number(params.get("limit")) - 1);
    } else if (params.has("limit")) {
      query.limit(Number(params.get("limit")));
    }

    const { data, error } = await query;

    return Response.json(error ?? data, { status: error ? 400 : 200 });
  }

  const name = url.pathname.slice("/rest/v1/rpc/".length);
  const args = jsonObjectSchema.parse(await req.json());
  state.sessionCalls.push({ name, args });
  const reply = defined(state.replies[name]);

  if (name === "tenant_member_directory") {
    z.strictObject({ p_tenant_id: z.literal(TENANT) }).parse(args);

    const offset = z.coerce
      .number()
      .int()
      .nonnegative()
      .parse(params.get("offset"));

    const limit = z.coerce.number().int().positive().parse(params.get("limit"));

    if (
      params.get("role") !== "eq.staff" ||
      params.get("is_tenant_admin") !== "eq.true" ||
      params.get("order") !== "membership_id.asc"
    ) {
      throw new Error("Unexpected directory filters");
    }

    const { data, error } = await directoryQuery(reply)
      .eq("role", "staff")
      .eq("is_tenant_admin", true)
      .order()
      .range(offset, offset + limit - 1);

    return Response.json(error ?? data, { status: error ? 400 : 200 });
  }

  if (name === "platform_operator_session") {
    z.strictObject({}).parse(args);
  } else if (
    name === "read_eve_governance_snapshot_for_session" ||
    name === "tenant_operators"
  ) {
    z.strictObject({ p_tenant_id: z.literal(TENANT) }).parse(args);
  }

  return Response.json(reply.error ?? reply.data, {
    status: reply.error ? 400 : 200,
  });
}

const TENANT = "00000000-0000-0000-0000-000000000001";
const ASSIGNMENT = "33333333-3333-4333-8333-333333333333";
const USER = "44444444-4444-4444-8444-444444444444";
const PROFILE = "55555555-5555-4555-8555-555555555555";
const RECIPIENT = "66666666-6666-4666-8666-666666666666";
const REQUEST_ID = "77777777-7777-4777-8777-777777777777";
const OTHER_TENANT = "22222222-2222-4222-8222-222222222222";

const scopedOperator = {
  isAuthenticated: true,
  userId: USER,
  email: "operator@example.test",
  tenantId: TENANT,
  profileId: PROFILE,
  role: "admin",
  memberships: [
    {
      tenantId: TENANT,
      role: "staff",
      staffRole: "finance",
      isActive: true,
      isTenantAdmin: true,
    },
  ],
  assignment: {
    assignmentId: ASSIGNMENT,
    userId: USER,
    tenantId: TENANT,
    revision: "1",
    membershipRole: "staff",
    staffRole: "finance",
    isTenantAdmin: true,
  },
} satisfies AuthContext;

const storedEmail = {
  tenant_id: TENANT,
  channel: "email",
  enabled: true,
  paused: false,
  minimum_severity: "low",
  rich_detail_enabled: false,
  destination_key: "platform-owners",
  dedupe_window_seconds: 21_600,
  max_attempts: 3,
  retry_base_seconds: 60,
  policy_version: 2,
};

const otherTenantEmail = {
  ...storedEmail,
  tenant_id: OTHER_TENANT,
  enabled: false,
  paused: true,
  minimum_severity: "critical",
  rich_detail_enabled: true,
  destination_key: "other-organization-owners",
  policy_version: 7,
};

const onlyOwnEmail = {
  channel: "email",
  enabled: true,
  paused: false,
  minimumSeverity: "low",
  richDetailEnabled: false,
  destinationKey: "platform-owners",
  policyVersion: 2,
};

const channelResponse = z.looseObject({
  channels: z.array(z.looseObject({ channel: z.string() })),
});

const receipt = z.object({ requestId: z.string() });

function emailRows(body: z.infer<typeof channelResponse>) {
  return body.channels.filter((row) => row.channel === "email");
}

function serviceKey() {
  return fakeServiceClient({
    memberships: [
      {
        id: ASSIGNMENT,
        user_id: USER,
        tenant_id: TENANT,
        role: "staff",
        staff_role: "finance",
        is_tenant_admin: true,
        is_active: true,
      },
    ],
    tables: {
      eve_governance_state: [
        {
          id: "global",
          release_enabled: true,
          emergency_off: false,
          kill_switch_state: createEngagedEveKillSwitchState(),
          policy_status: "ready",
          policy_summary: null,
          state_version: 9,
          updated_at: "2026-12-01T00:00:00.000Z",
        },
      ],
      eve_notification_channel_configs: [storedEmail, otherTenantEmail],
      eve_notification_recipient_configs: [],
      eve_notification_records: [],
      profiles: [
        {
          id: PROFILE,
          user_id: USER,
          email: "operator.before@example.test",
          display_name: "Operator",
          full_name: null,
          tenant_id: TENANT,
        },
      ],
    },
    logins: [{ id: USER, email: "operator@example.test" }],
  });
}

function request(method: "GET" | "PATCH", body?: unknown, cookie = true) {
  const headers = new Headers({
    "content-type": "application/json",
    host: "localhost",
    "x-forwarded-proto": "http",
  });

  const auth = defined(state.auth);
  headers.set("x-asym-role-class", "staff");
  stubEveSession(
    {
      userId: USER,
      email: scopedOperator.email,
      profileId: PROFILE,
      tenantId: TENANT,
      assignmentId: ASSIGNMENT,
      role: "staff",
      staffRole: "finance",
      revision: "1",
      isTenantAdmin: auth.assignment?.isTenantAdmin ?? true,
    },
    answer,
    () => Boolean(auth.assignment),
  );

  if (cookie) {
    headers.set("cookie", eveCookie(USER, false));
  }

  return new NextRequest("http://localhost/api/admin/eve/notifications", {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const commandCalls = () =>
  state.sessionCalls.filter(
    (call) =>
      call.name !== "platform_operator_session" &&
      call.name !== "read_eve_governance_snapshot_for_session" &&
      call.name !== "tenant_member_directory" &&
      call.name !== "tenant_operators",
  );

let service: ReturnType<typeof serviceKey>;

beforeEach(() => {
  service = serviceKey();
  state.service = service;
  state.auth = scopedOperator;
  state.scopes.length = 0;
  state.sessionCalls.length = 0;
  state.replies = {
    platform_operator_session: { data: { operator_id: USER }, error: null },
    read_eve_governance_snapshot_for_session: {
      data: {
        release_enabled: true,
        emergency_off: false,
        kill_switch_state: createEngagedEveKillSwitchState(),
        policy_status: "ready",
        policy_summary: null,
        state_version: 9,
        updated_at: "2026-12-01T00:00:00.000Z",
      },
      error: null,
    },
    tenant_member_directory: {
      data: [
        {
          profile_id: PROFILE,
          user_id: USER,
          email: "operator@example.test",
          display_name: "Operator",
          full_name: null,
          role: "staff",
          staff_role: "finance",
          is_tenant_admin: true,
          is_active: true,
        },
      ],
      error: null,
    },
    tenant_operators: {
      data: [
        {
          id: PROFILE,
          display_name: "Operator",
          email: "operator@example.test",
        },
      ],
      error: null,
    },
    set_eve_notification_channel: {
      data: { channel: "email", updated: true },
      error: null,
    },
    set_eve_notification_recipient: {
      data: { profileId: RECIPIENT, enabled: true, optedOut: false },
      error: null,
    },
  };
});

describe("Eve notification settings run as the caller's own command (AL-2681, B)", () => {
  it("the store sends only the change and the request id: no organization, no actor, a null for each setting left out", async () => {
    const { client: sessionClient, rpc } = eveRpcClient({
      data: { channel: "discord", updated: true },
      error: null,
    });

    await updateEveNotificationChannel({
      channel: "discord",
      paused: false,
      requestId: REQUEST_ID,
      sessionClient,
    });
    expect(rpc).toHaveBeenCalledWith("set_eve_notification_channel", {
      p_channel: "discord",
      p_enabled: null,
      p_paused: false,
      p_minimum_severity: null,
      p_rich_detail_enabled: null,
      p_request_id: REQUEST_ID,
    });

    const { client: recipientClient, rpc: recipientRpc } = eveRpcClient({
      data: { profileId: RECIPIENT, enabled: false, optedOut: true },
      error: null,
    });

    await setEveNotificationRecipient({
      profileId: RECIPIENT,
      enabled: false,
      optedOut: true,
      requestId: REQUEST_ID,
      sessionClient: recipientClient,
    });
    expect(recipientRpc).toHaveBeenCalledWith(
      "set_eve_notification_recipient",
      {
        p_profile_id: RECIPIENT,
        p_enabled: false,
        p_opted_out: true,
        p_request_id: REQUEST_ID,
      },
    );
  });

  it.each([
    [{ code: "42501", message: "eve_notification_operator_required" }, 403],
    [{ code: "22004", message: "no request tenant" }, 403],
    [{ code: "P0002", message: "missing_eve_notification_recipient" }, 404],
    [{ code: "22023", message: "invalid_eve_notification_channel" }, 400],
    [{ code: "23514", message: "violates check constraint" }, 400],
    [{ code: "42501", message: "expired", hint: "SESSION_EXPIRED" }, 401],
    [{ code: "42501", message: "proof", hint: "FRESH_PROOF_REQUIRED" }, 403],
  ])(
    "the store answers the command's refusal %o as %i",
    async (fault, status) => {
      const { client: sessionClient } = eveRpcClient(
        { data: null, error: fault },
        { data: null, error: fault },
      );

      await expect(
        setEveNotificationRecipient({
          profileId: RECIPIENT,
          enabled: true,
          optedOut: false,
          requestId: REQUEST_ID,
          sessionClient,
        }),
      ).rejects.toMatchObject({ status });
      await expect(
        updateEveNotificationChannel({
          channel: "email",
          enabled: true,
          requestId: REQUEST_ID,
          sessionClient,
        }),
      ).rejects.toMatchObject({ status });
    },
  );

  it("asks a fresh proof with its header when the database asks one", async () => {
    const { client: sessionClient } = eveRpcClient({
      data: null,
      error: { code: "42501", message: "proof", hint: "FRESH_PROOF_REQUIRED" },
    });

    const proofChallenge: unknown = expect.objectContaining({
      "x-asym-fresh-proof": "required",
    });

    await expect(
      updateEveNotificationChannel({
        channel: "email",
        enabled: true,
        requestId: REQUEST_ID,
        sessionClient,
      }),
    ).rejects.toMatchObject({
      status: 403,
      headers: proofChallenge,
    });
  });

  it("the page's read writes nothing, and shows the defaults for a channel with no stored row", async () => {
    const response = await GET(request("GET"));
    expect(response.status).toBe(200);

    const raw: unknown = await response.json();
    const body = channelResponse.parse(raw);

    expect(body.channels).toEqual([
      expect.objectContaining({
        channel: "discord",
        enabled: false,
        paused: true,
        minimumSeverity: "high",
        richDetailEnabled: false,
        destinationKey: "discord:ops-primary",
        dedupeWindowSeconds: 3600,
        policyVersion: 9,
      }),
      expect.objectContaining({
        channel: "email",
        enabled: true,
        paused: false,
        minimumSeverity: "low",
        policyVersion: 2,
      }),
    ]);
    expect(emailRows(body)).toEqual([expect.objectContaining(onlyOwnEmail)]);
    expect(JSON.stringify(raw)).not.toContain("other-organization-owners");
    expect(commandCalls()).toEqual([]);
  });

  it("a save runs the command on the caller's session with the request id, and writes nothing through the service key", async () => {
    const channel = await PATCH(
      request("PATCH", { kind: "channel", channel: "email", enabled: false }),
    );

    expect(channel.status).toBe(200);

    const raw: unknown = await channel.json();
    const saved = channelResponse.parse(raw);
    const { requestId } = receipt.parse(raw);
    expect(emailRows(saved)).toEqual([expect.objectContaining(onlyOwnEmail)]);
    expect(JSON.stringify(raw)).not.toContain("other-organization-owners");
    expect(commandCalls()).toEqual([
      {
        name: "set_eve_notification_channel",
        args: {
          p_channel: "email",
          p_enabled: false,
          p_paused: null,
          p_minimum_severity: null,
          p_rich_detail_enabled: null,
          p_request_id: requestId,
        },
      },
    ]);
    expect(state.scopes).toContainEqual({
      tenantId: TENANT,
      assignmentId: ASSIGNMENT,
    });

    state.sessionCalls.length = 0;

    const recipient = await PATCH(
      request("PATCH", {
        kind: "recipient",
        profileId: RECIPIENT,
        enabled: true,
        optedOut: false,
      }),
    );

    expect(recipient.status).toBe(200);
    expect(commandCalls()).toEqual([
      {
        name: "set_eve_notification_recipient",
        args: {
          p_profile_id: RECIPIENT,
          p_enabled: true,
          p_opted_out: false,
          p_request_id: receipt.parse(await recipient.json()).requestId,
        },
      },
    ]);
  });

  it("a refusal from the command reaches the caller and nothing else is written", async () => {
    state.replies.set_eve_notification_recipient = {
      data: null,
      error: { code: "P0002", message: "missing_eve_notification_recipient" },
    };

    const response = await PATCH(
      request("PATCH", {
        kind: "recipient",
        profileId: RECIPIENT,
        enabled: true,
        optedOut: false,
      }),
    );

    expect(response.status).toBe(404);
    expect(commandCalls().map((call) => call.name)).toEqual([
      "set_eve_notification_recipient",
    ]);
  });

  it("refuses a save with no selected assignment, or no session, before any command", async () => {
    state.auth = { ...scopedOperator, assignment: null };

    const unscoped = await PATCH(
      request("PATCH", { kind: "channel", channel: "email", enabled: true }),
    );

    expect(unscoped.status).toBe(403);

    state.auth = scopedOperator;

    const signedOut = await PATCH(
      request(
        "PATCH",
        { kind: "channel", channel: "email", enabled: true },
        false,
      ),
    );

    expect([401, 403]).toContain(signedOut.status);
    expect(commandCalls()).toEqual([]);
  });

  it("AL-2910: lists as recipients only the administrators of the organization who are platform operators", async () => {
    const member = (
      profile: string,
      email: string,
      isTenantAdmin: boolean,
    ) => ({
      membership_id: profile,
      profile_id: profile,
      user_id: profile,
      email,
      display_name: null,
      role: "staff",
      staff_role: "finance",
      is_tenant_admin: isTenantAdmin,
      is_active: true,
    });

    state.replies.tenant_member_directory = {
      data: [
        member(PROFILE, "operator@example.test", true),
        member(RECIPIENT, "administrator@example.test", true),
        member(USER, "operator-as-staff@example.test", false),
      ],
      error: null,
    };
    state.replies.tenant_operators = {
      data: [PROFILE, USER].map((id) => ({
        id,
        display_name: null,
        email: null,
      })),
      error: null,
    };

    const response = await GET(request("GET"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      recipients: [{ profileId: PROFILE, email: "operator@example.test" }],
    });
  });

  it("AL-2910: a failed read of the operator list fails the page instead of listing every administrator", async () => {
    state.replies.tenant_operators = {
      data: null,
      error: { code: "57014", message: "statement timeout" },
    };

    const response = await GET(request("GET"));

    expect(response.status).toBeGreaterThanOrEqual(400);
    await expect(response.json()).resolves.not.toHaveProperty("recipients");
  });

  it("pages tenant_member_directory past 1,000 rows so no eligible admin recipient is dropped", async () => {
    const manyAdmins = Array.from({ length: 1050 }, (_, index) => {
      const hex = (index + 1).toString(16).padStart(12, "0");

      return {
        membership_id: `00000000-0000-4000-8000-${hex}`,
        profile_id: `10000000-0000-4000-8000-${hex}`,
        user_id: `20000000-0000-4000-8000-${hex}`,
        email: `admin-${index + 1}@example.test`,
        display_name: `Admin ${index + 1}`,
        role: "staff",
        staff_role: "finance",
        is_tenant_admin: true,
        is_active: true,
      };
    });

    state.replies.tenant_member_directory = { data: manyAdmins, error: null };
    state.replies.tenant_operators = {
      data: manyAdmins.map((row) => ({
        id: row.profile_id,
        display_name: row.display_name,
        email: row.email,
      })),
      error: null,
    };

    const response = await GET(request("GET"));
    expect(response.status).toBe(200);

    const body = z
      .object({
        recipients: z.array(
          z.object({ profileId: z.string(), email: z.string() }),
        ),
      })
      .parse(await response.json());

    expect(body.recipients).toHaveLength(1050);
    expect(body.recipients[1049]?.email).toBe("admin-1050@example.test");
  });
});

test.each([true, false])(
  "refuses Eve reads and updates when tenant administrator=%s lacks an operator session",
  async (isTenantAdmin) => {
    state.auth = {
      ...scopedOperator,
      assignment: { ...scopedOperator.assignment, isTenantAdmin },
      memberships: scopedOperator.memberships.map((row) => ({
        ...row,
        isTenantAdmin,
      })),
    };
    state.replies.platform_operator_session = {
      data: null,
      error: { code: "42501", message: "operator required" },
    };
    expect((await GET(request("GET"))).status).toBe(403);
    expect(
      (
        await PATCH(
          request("PATCH", {
            kind: "channel",
            channel: "email",
            enabled: true,
          }),
        )
      ).status,
    ).toBe(403);
    expect(commandCalls()).toEqual([]);
  },
);
