import { createHash, randomBytes } from "node:crypto";

import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { createAdminDomainRouteHandlers } from "../../../../../packages/api/src/domains/admin-routes";
import { createOperatorDomainRouteHandlers } from "../../../../../packages/api/src/domains/operator-routes";
import { verifyDomainProbe } from "../../../../../packages/auth/domain-probe";
import { domainWorker } from "./worker-transport";

import type { Json, JsonObject } from "@asym/database/types";
import type { DomainOnboardingPorts } from "../../../../../packages/api/src/domains/ports";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const SITE = "00000000-0000-4000-8000-00000000c0c1";
const ROW = "00000000-0000-4000-8000-00000000a0a1";
const USER = "00000000-0000-4000-9000-000000000001";
const OPS_HOST = "ops.asymmetric.al";
const OLD = "old.hope-missions.org";
const NEXT = "next.hope-missions.org";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-domain-worker");
});

afterAll(() => vi.unstubAllEnvs());

const worker = domainWorker();

const command =
  vi.fn<(name: string, args: JsonObject) => { data?: Json; error?: Json }>();

const onboarding = vi.fn<() => Json>();

let aal2 = true;
let proof: "password" | null = "password";
let probeKey = "";
const transportErrors: unknown[] = [];

function name(host: string, state: string, generation: number) {
  const at = "2026-12-01T00:00:00+00:00";

  return {
    host,
    generation,
    site_id: SITE,
    surfaces: ["website"],
    expected_project: "donor",
    state,
    is_home: false,
    control_proved_at: at,
    attached_at: at,
    routing_proved_at: at,
    https_proved_at: at,
    sign_in_ready_at: at,
    activation_proved_at: state === "ready" ? null : at,
    claim_challenge_record_name: `_asym-verify.${host}`,
    claim_challenge_sha256: "a".repeat(64),
    fenced_at: state === "fenced" ? at : null,
    fenced_by: state === "fenced" ? USER : null,
    fenced_kind: state === "fenced" ? "loss" : null,
    fenced_reason: state === "fenced" ? "Lapsed" : null,
  };
}

async function answer(incoming: Request) {
  const url = new URL(incoming.url);

  if (
    incoming.headers.get("authorization") === "Bearer offline-domain-worker"
  ) {
    return await worker.respond(incoming);
  }

  if (incoming.headers.get("authorization") !== "Bearer person") {
    throw new Error("Unexpected caller");
  }

  if (url.pathname === "/auth/v1/user") {
    return Response.json({ id: USER, email: "admin@hope-missions.org" });
  }

  if (url.pathname === "/rest/v1/profiles") {
    return Response.json({ id: USER });
  }

  const fn = url.pathname.slice("/rest/v1/rpc/".length);

  switch (fn) {
    case "current_user_assignments": {
      return Response.json([
        {
          id: ROW,
          user_id: USER,
          tenant_id: TENANT,
          role: "staff",
          staff_role: "development",
          is_tenant_admin: true,
          updated_at: "1",
        },
      ]);
    }

    case "check_staff_session": {
      return Response.json({
        state: "active",
        user_id: USER,
        session_id: "session",
        proof,
      });
    }

    case "platform_operator_session": {
      return aal2
        ? Response.json({ operator_id: USER })
        : Response.json({ code: "42501" }, { status: 400 });
    }

    case "read_tenant_domain_onboarding":
    case "read_operator_domain_onboarding": {
      return Response.json(onboarding());
    }

    default: {
      const args = z.record(z.string(), z.json()).parse(await incoming.json());
      const { data, error } = command(fn, args);

      return error === undefined
        ? Response.json(data ?? { done: fn })
        : Response.json(error, { status: 400 });
    }
  }
}

let ports: DomainOnboardingPorts;

beforeEach(() => {
  aal2 = true;
  proof = "password";
  probeKey = randomBytes(32).toString("hex").slice(0, 32);
  vi.stubEnv("FRONT_STAMP_KEY", probeKey);
  vi.stubEnv("OPERATIONS_NAMES", OPS_HOST);
  command.mockReset().mockReturnValue({});
  onboarding.mockReset().mockReturnValue({
    onboarding_enabled: true,
    tenant_status: "active",
    home_primary_domain: null,
    sites: [],
    domains: [name(OLD, "active", 4), name(NEXT, "ready", 7)],
    attempts: [],
  });
  worker.workerIssueStart
    .mockReset()
    .mockResolvedValue("2026-12-02T00:00:00.654321+00:00");
  worker.workerRecordCheck.mockReset().mockResolvedValue({
    recorded: true,
    tenant_id: TENANT,
    domain: { host: NEXT },
  });
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        return await answer(new Request(input, init));
      } catch (error) {
        transportErrors.push(error);
        throw error;
      }
    },
  );
  ports = {
    dns: {
      resolveTxt: vi.fn(async () => []),
      resolveAddress: vi.fn(async (host: string) => ({
        a: [host.endsWith("vercel-dns.com") ? "76.76.21.21" : "8.8.8.8"],
        aaaa: [],
        cname: [],
      })),
    },
    projectReadback: {
      readAttachment: vi.fn(async () => ({ kind: "not_attached" as const })),
    },
    probeTransport: {
      fetchSignedProbe: vi.fn<
        DomainOnboardingPorts["probeTransport"]["fetchSignedProbe"]
      >(async ({ host, probeHeader }) => {
        const verified = await verifyDomainProbe({
          host,
          target: "front",
          header: probeHeader,
          keys: { key: probeKey },
        });

        return {
          ok: true as const,
          status: 200,
          digest: verified.ok ? verified.digest : null,
          tlsHostMatched: true,
          tlsValid: true,
        };
      }),
      probeRefusal: vi.fn(async () => ({
        kind: "answered" as const,
        status: 404,
        cacheControl: "no-store",
        setCookieCount: 0,
        location: null,
      })),
    },
    authMail: { isTenantMailReady: vi.fn(async () => true) },
  };
});

afterEach(() => {
  vi.unstubAllGlobals();

  if (transportErrors.length > 0) {
    throw new AggregateError(
      transportErrors.splice(0),
      "Unexpected domain transport",
    );
  }
});

function request(host: string, body: unknown) {
  return new NextRequest(`https://${host}/api/domains`, {
    method: "POST",
    headers: {
      host,
      "content-type": "application/json",
      authorization: "Bearer person",
      "x-asym-role-class": "staff",
    },
    body: JSON.stringify(body),
  });
}

const staff = (body: unknown) => request("hope-missions.org", body);

const operator = (body: JsonObject, host = OPS_HOST) =>
  request(host, { tenantId: TENANT, ...body });

const admins = () => createAdminDomainRouteHandlers({ ports });
const operators = () => createOperatorDomainRouteHandlers({ ports });

const FENCE = { host: OLD, generation: 4, kind: "loss", reason: "It lapsed" };

const REPLACE = {
  siteId: SITE,
  host: NEXT,
  generation: 7,
  oldHost: OLD,
  fenceOldAs: "replacement",
  reason: "Our new name",
};

const RELEASE = { host: OLD, generation: 4, reason: "Gone for good" };

test("fences through the caller's own command in each lane", async () => {
  const byStaff = await admins().fencePOST(staff(FENCE));
  expect(byStaff.status).toBe(200);
  expect(byStaff.headers.get("cache-control")).toBe("no-store");
  expect(command).toHaveBeenLastCalledWith("fence_site_domain", {
    p_tenant_id: TENANT,
    p_host: OLD,
    p_generation: 4,
    p_kind: "loss",
    p_reason: "It lapsed",
  });

  const byOperator = await operators().fencePOST(
    operator({ ...FENCE, kind: "stranger_control" }),
  );

  expect(byOperator.status).toBe(200);
  expect(command).toHaveBeenLastCalledWith(
    "operator_fence_site_domain",
    expect.objectContaining({ p_kind: "stranger_control" }),
  );
});

test("asks no command for a bad fence, a stale proof, one factor or another host", async () => {
  for (const body of [
    { ...FENCE, kind: "stranger_control" },
    { ...FENCE, kind: "operator" },
    { ...FENCE, reason: "  " },
    { ...FENCE, generation: undefined },
    { ...FENCE, host: "not a host" },
  ]) {
    expect((await admins().fencePOST(staff(body))).status).toBe(400);
  }

  expect(
    (await operators().fencePOST(operator({ ...FENCE, reason: "\u200B" })))
      .status,
  ).toBe(400);
  expect(
    (await operators().releasePOST(operator({ ...RELEASE, reason: " " })))
      .status,
  ).toBe(400);
  expect(
    (await operators().replacePOST(operator({ ...REPLACE, reason: "" })))
      .status,
  ).toBe(400);

  proof = null;
  expect((await admins().fencePOST(staff(FENCE))).status).toBe(403);
  expect((await admins().replacePOST(staff(REPLACE))).status).toBe(403);

  aal2 = false;

  for (const handler of [
    operators().fencePOST,
    operators().replacePOST,
    operators().releasePOST,
  ]) {
    expect((await handler(operator({ ...REPLACE, ...FENCE }))).status).toBe(
      403,
    );
    expect(
      (
        await handler(
          operator({ ...REPLACE, ...FENCE }, "tenant.hope-missions.org"),
        )
      ).status,
    ).toBe(404);
  }

  expect(command).not.toHaveBeenCalled();
});

test.each([
  ["42501", 403],
  ["P0002", 404],
  ["22023", 400],
  ["55000", 409],
  ["XX000", 500],
])("answers %s from a command with %i", async (code, status) => {
  command.mockReturnValue({ error: { code, message: "refused" } });
  expect((await admins().fencePOST(staff(FENCE))).status).toBe(status);
  expect((await operators().fencePOST(operator(FENCE))).status).toBe(status);
});

test.each([
  ["staff", "replace_site_primary_domain"],
  ["operator", "operator_replace_site_primary_domain"],
])("cuts an active spare over for %s without new proofs", async (lane, fn) => {
  onboarding.mockReturnValue({
    onboarding_enabled: false,
    tenant_status: "active",
    home_primary_domain: null,
    sites: [],
    domains: [name(OLD, "active", 4), name(NEXT, "active", 7)],
    attempts: [],
  });

  const response =
    lane === "staff"
      ? await admins().replacePOST(staff(REPLACE))
      : await operators().replacePOST(operator(REPLACE));

  expect(response.status).toBe(200);
  expect(ports.projectReadback.readAttachment).not.toHaveBeenCalled();
  expect(command).toHaveBeenCalledExactlyOnceWith(fn, {
    p_tenant_id: TENANT,
    p_site_id: SITE,
    p_host: NEXT,
    p_generation: 7,
    p_old_host: OLD,
    p_fence_kind: "replacement",
    p_reason: "Our new name",
  });
});

test("proves a ready successor again first, and cuts nothing over when a proof fails", async () => {
  for (const response of [
    await admins().replacePOST(staff(REPLACE)),
    await operators().replacePOST(operator(REPLACE)),
  ]) {
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: "NOT_ATTACHED",
    });
  }

  vi.mocked(ports.authMail.isTenantMailReady).mockResolvedValue(false);

  for (const response of [
    await admins().replacePOST(staff(REPLACE)),
    await operators().replacePOST(operator(REPLACE)),
  ]) {
    await expect(response.json()).resolves.toMatchObject({
      code: "MAIL_SENDER_NOT_READY",
    });
  }

  expect(command).not.toHaveBeenCalled();
});

test("records an operator's own proofs before a ready successor goes live", async () => {
  const token = `asym-verify=${"b".repeat(64)}`;
  const digest = createHash("sha256").update(token).digest("hex");
  const ready = { ...name(NEXT, "ready", 7), claim_challenge_sha256: digest };
  onboarding.mockReturnValue({
    onboarding_enabled: true,
    tenant_status: "active",
    home_primary_domain: null,
    sites: [],
    domains: [ready],
    attempts: [],
  });
  vi.mocked(ports.dns.resolveTxt).mockResolvedValue([token]);
  vi.mocked(ports.projectReadback.readAttachment).mockResolvedValue({
    kind: "manual_operator_record",
  });

  const response = await operators().replacePOST(
    operator({ ...REPLACE, oldHost: null, fenceOldAs: null }),
  );

  expect(response.status).toBe(200);
  expect(worker.workerRecordCheck).toHaveBeenCalledWith(
    expect.objectContaining({
      observedByKind: "operator",
      observedBy: USER,
      observedAssignmentId: null,
    }),
  );
  expect(command).toHaveBeenCalledExactlyOnceWith(
    "operator_replace_site_primary_domain",
    expect.objectContaining({ p_old_host: null, p_fence_kind: null }),
  );
});

test("refuses a successor that is missing, unready, fenced or of an older claim", async () => {
  onboarding.mockReturnValue({
    onboarding_enabled: true,
    tenant_status: "active",
    home_primary_domain: null,
    sites: [],
    domains: [
      name(OLD, "active", 4),
      name(NEXT, "fenced", 7),
      name("early.hope-missions.org", "claimed", 8),
    ],
    attempts: [],
  });

  for (const [change, status] of [
    [{ host: "absent.hope-missions.org" }, 404],
    [{ generation: 6 }, 404],
    [{}, 409],
    [{ host: "early.hope-missions.org", generation: 8 }, 409],
    [{ oldHost: null }, 400],
  ] as const) {
    expect(
      (await admins().replacePOST(staff({ ...REPLACE, ...change }))).status,
    ).toBe(status);
    expect(
      (await operators().replacePOST(operator({ ...REPLACE, ...change })))
        .status,
    ).toBe(status);
  }

  expect(command).not.toHaveBeenCalled();
});

test("releases a fenced name only after both proofs", async () => {
  await expect(
    (await operators().releasePOST(operator(RELEASE))).json(),
  ).resolves.toMatchObject({ code: "NOT_FENCED" });
  onboarding.mockReturnValue({
    onboarding_enabled: false,
    tenant_status: "closed",
    home_primary_domain: null,
    sites: [],
    domains: [name(OLD, "fenced", 4)],
    attempts: [],
  });
  expect(
    (await operators().releasePOST(operator({ ...RELEASE, generation: 3 })))
      .status,
  ).toBe(404);

  const readAttachment = vi.mocked(ports.projectReadback.readAttachment);
  readAttachment.mockResolvedValueOnce({ kind: "manual_operator_record" });
  const held = await operators().releasePOST(operator(RELEASE));
  expect(held.status).toBe(409);
  const requestId: unknown = expect.any(String);
  await expect(held.json()).resolves.toMatchObject({
    code: "HOSTING_REMOVAL_UNCONFIRMED",
    requestId,
  });
  expect(command).not.toHaveBeenCalled();

  const released = await operators().releasePOST(operator(RELEASE));
  expect(released.status).toBe(200);
  expect(command).toHaveBeenCalledExactlyOnceWith(
    "release_fenced_site_domain",
    expect.objectContaining({
      p_tenant_id: TENANT,
      p_host: OLD,
      p_generation: 4,
      p_reason: "Gone for good",
      p_evidence: {
        dns: { result: "not_pointing", a: ["8.8.8.8"], aaaa: [], cname: [] },
        hosting: { kind: "not_attached", expected_project: "donor" },
      },
    }),
  );
});

test("shows a fenced name without an address to open or records to publish, and checks it no more", async () => {
  onboarding.mockReturnValue({
    onboarding_enabled: true,
    tenant_status: "active",
    home_primary_domain: null,
    sites: [],
    domains: [name(OLD, "fenced", 4)],
    attempts: [],
  });

  const list = await admins().listGET(
    new NextRequest("https://hope-missions.org/api/admin/domains", {
      headers: {
        authorization: "Bearer person",
        "x-asym-role-class": "staff",
      },
    }),
  );

  await expect(list.json()).resolves.toMatchObject({
    omitted_rows: { domains: 0 },
    domains: [
      {
        host: OLD,
        state: "fenced",
        fenced_kind: "loss",
        reviewUrl: null,
        pointing: { visible: false, records: [] },
      },
    ],
  });

  for (const response of [
    await admins().checkPOST(staff({ host: OLD, generation: 4 })),
    await operators().checkPOST(operator({ host: OLD, generation: 4 })),
    await admins().activatePOST(staff({ host: OLD })),
  ]) {
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: "DOMAIN_FENCED",
    });
  }

  expect(ports.projectReadback.readAttachment).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
});

test.each([
  (host: string) => host.toUpperCase(),
  (host: string) => `${host}.`,
  (host: string) => `  ${host.toUpperCase()}. `,
])("reads a host the same way in every lifecycle command", async (spell) => {
  onboarding.mockReturnValue({
    onboarding_enabled: false,
    tenant_status: "active",
    home_primary_domain: null,
    sites: [],
    domains: [name(OLD, "fenced", 4), name(NEXT, "active", 7)],
    attempts: [],
  });

  const release = { ...RELEASE, host: spell(OLD) };
  const replace = { ...REPLACE, host: spell(NEXT), oldHost: spell(OLD) };
  const fence = { ...FENCE, host: spell(OLD) };

  expect((await operators().releasePOST(operator(release))).status).toBe(200);
  expect(command).toHaveBeenLastCalledWith(
    "release_fenced_site_domain",
    expect.objectContaining({ p_host: OLD }),
  );

  for (const response of [
    await admins().replacePOST(staff(replace)),
    await operators().replacePOST(operator(replace)),
  ]) {
    expect(response.status).toBe(200);
    expect(command).toHaveBeenLastCalledWith(
      expect.stringContaining("replace_site_primary_domain"),
      expect.objectContaining({ p_host: NEXT, p_old_host: OLD }),
    );
  }

  for (const response of [
    await admins().fencePOST(staff(fence)),
    await operators().fencePOST(operator(fence)),
  ]) {
    expect(response.status).toBe(200);
    expect(command).toHaveBeenLastCalledWith(
      expect.stringContaining("fence_site_domain"),
      expect.objectContaining({ p_host: OLD }),
    );
  }
});

test("refuses a host that is no domain name on release and replace", async () => {
  for (const response of [
    await operators().releasePOST(operator({ ...RELEASE, host: "not a host" })),
    await operators().replacePOST(operator({ ...REPLACE, host: "not a host" })),
    await admins().replacePOST(staff({ ...REPLACE, oldHost: "not a host" })),
  ]) {
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: "INVALID_HOST",
    });
  }

  expect(command).not.toHaveBeenCalled();
});
