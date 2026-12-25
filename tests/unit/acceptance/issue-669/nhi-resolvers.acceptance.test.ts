import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import {
  resolveServiceAccountCeiling,
  resolveServiceAccountContext,
} from "../../../../packages/api/src/principal/service-account";
import { resolveAssignmentCapabilities } from "../../../../packages/auth/capabilities";

import type {
  ServiceAccountContextRef,
  ServiceAccountContextResult,
  ServiceAccountDenyReason,
  ServiceAccountDeps,
} from "../../../../packages/api/src/principal/service-account";
import type { ServiceAccountPrincipal } from "../../../../packages/api/src/principal/types";
import type { Capability } from "../../../../packages/auth/context";

const TENANT = "00000000-0000-4000-8000-00000000000a";
const OTHER_TENANT = "00000000-0000-4000-8000-00000000000b";
const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const OTHER_ACCOUNT = "00000000-0000-4000-8000-000000000002";
const OWNER = "00000000-0000-4000-8000-000000000003";
const OTHER_OWNER = "00000000-0000-4000-8000-000000000004";
const LOGIN = "00000000-0000-4000-8000-000000000005";
const NOW = new Date("2026-12-24T12:00:00.000Z");

const A = "admin.crm.manage";
const B = "admin.reports.view";
const C = "contributions.view_detail";
const D = "accounting.view";

const account = {
  id: ACCOUNT,
  tenant_id: TENANT,
  tenant_status: "active",
  owner_membership_id: OWNER,
  is_active: true,
  credential_epoch: 7,
};

const owner = {
  id: OWNER,
  user_id: LOGIN,
  tenant_id: TENANT,
  is_active: true,
  revoked_at: null,
};

const grant = (capability: string, expiresAt: string | null = null) => ({
  service_account_id: ACCOUNT,
  tenant_id: TENANT,
  capability,
  expires_at: expiresAt,
});

const expected = { tenantId: TENANT, credentialEpoch: 7 };

const ref: ServiceAccountContextRef = {
  kind: "service",
  serviceAccountId: ACCOUNT,
  tenantId: TENANT,
  ownerAssignmentId: OWNER,
  credentialEpoch: 7,
};

type Answers = {
  account: unknown;
  owner: unknown;
  grants: unknown;
  capabilities: unknown;
  now: Date;
};

type Port = "account" | "owner" | "grants" | "capabilities" | "clock";

const unchecked = z.custom<never>();

const storedRef = z.custom<ServiceAccountContextRef>();

function world(given: Partial<Answers> = {}, broken?: Port) {
  const answers: Answers = {
    account,
    owner,
    grants: [grant(A), grant(B), grant(C)],
    capabilities: [B, C, D],
    now: NOW,
    ...given,
  };

  const calls: [string, ...string[]][] = [];

  const answer = async (port: Port, value: unknown): Promise<never> => {
    if (port === broken) {
      throw new Error(`${port} is down`);
    }

    return unchecked.parse(value);
  };

  const deps: ServiceAccountDeps = {
    reader: {
      readServiceAccount: (id) => {
        calls.push(["account", id]);

        return answer("account", answers.account);
      },
      readAssignment: (id) => {
        calls.push(["owner", id]);

        return answer("owner", answers.owner);
      },
      readOwnGrants: (id, tenantId) => {
        calls.push(["grants", id, tenantId]);

        return answer("grants", answers.grants);
      },
    },
    ownerCapabilities: {
      readAssignmentCapabilities: (id) => {
        calls.push(["capabilities", id]);

        return answer("capabilities", answers.capabilities);
      },
    },
    clock: {
      now: () => {
        if (broken === "clock") {
          throw new Error("clock is down");
        }

        return answers.now;
      },
    },
  };

  return { answers, calls, deps };
}

const held = (ceiling: ReadonlySet<Capability>) => [...ceiling].sort();

describe("AL-2310: the context of a service account", () => {
  it("gives the principal and a context reference without a governance version", async () => {
    const { deps, calls } = world();
    const result = await resolveServiceAccountContext(ACCOUNT, expected, deps);

    expect(result).toEqual({
      ok: true,
      principal: {
        kind: "service_account",
        nhiId: ACCOUNT,
        tenantId: TENANT,
        ownerAssignmentId: OWNER,
        ownerUserId: LOGIN,
      },
      contextRef: ref,
    });
    expect(calls).toEqual([
      ["account", ACCOUNT],
      ["owner", OWNER],
    ]);
    expectTypeOf<
      Extract<ServiceAccountContextResult, { ok: true }>["principal"]
    >().toEqualTypeOf<ServiceAccountPrincipal>();
    expectTypeOf<keyof ServiceAccountContextRef>().toEqualTypeOf<
      | "kind"
      | "serviceAccountId"
      | "tenantId"
      | "ownerAssignmentId"
      | "credentialEpoch"
    >();
  });

  it("answers the same for a reference that went through JSON", async () => {
    const { deps } = world();
    const stored = JSON.stringify(ref);
    const copy = storedRef.parse(JSON.parse(stored));

    expect(held(await resolveServiceAccountCeiling(copy, deps))).toEqual(
      [B, C].sort(),
    );
  });

  it("reads again on every call", async () => {
    const { deps, calls } = world();
    await resolveServiceAccountContext(ACCOUNT, expected, deps);
    await resolveServiceAccountContext(ACCOUNT, expected, deps);
    expect(calls).toHaveLength(4);
  });

  it.each(["", "not-an-id", `${ACCOUNT} `])(
    "answers not_found for the ID %j and reads nothing",
    async (id) => {
      const { deps, calls } = world();
      await expect(
        resolveServiceAccountContext(id, expected, deps),
      ).resolves.toEqual({ ok: false, reason: "not_found" });
      expect(calls).toEqual([]);
    },
  );
});

type Refusal = {
  name: string;
  reason: ServiceAccountDenyReason;
  given?: Partial<Answers>;
  broken?: Port;
  ask?: Partial<ServiceAccountContextRef>;
};

const REFUSALS: Refusal[] = [
  { name: "no account", reason: "not_found", given: { account: null } },
  {
    name: "an account that is switched off",
    reason: "inactive",
    given: { account: { ...account, is_active: false } },
  },
  ...["suspended", "closed", "a status of a later release"].map(
    (status): Refusal => ({
      name: `an organization that is ${status}`,
      reason: "tenant_inactive",
      given: { account: { ...account, tenant_status: status } },
    }),
  ),
  {
    name: "an account without the status of its organization",
    reason: "reader_error",
    given: { account: { ...account, tenant_status: undefined } },
  },
  {
    name: "an owner assignment that does not exist",
    reason: "owner_inactive",
    given: { owner: null },
  },
  {
    name: "an owner assignment that is not active",
    reason: "owner_inactive",
    given: { owner: { ...owner, is_active: false } },
  },
  {
    name: "a revoked owner assignment",
    reason: "owner_revoked",
    given: {
      owner: {
        ...owner,
        is_active: false,
        revoked_at: "2026-12-24T11:59:59.123456+00:00",
      },
    },
  },
  {
    name: "a revoked owner assignment that still says active",
    reason: "owner_revoked",
    given: { owner: { ...owner, revoked_at: "2026-12-24T11:59:59Z" } },
  },
  {
    name: "an account of another organization",
    reason: "tenant_mismatch",
    given: { account: { ...account, tenant_id: OTHER_TENANT } },
  },
  {
    name: "a request for another organization",
    reason: "tenant_mismatch",
    ask: { tenantId: OTHER_TENANT },
  },
  {
    name: "an owner assignment in another organization",
    reason: "tenant_mismatch",
    given: { owner: { ...owner, tenant_id: OTHER_TENANT } },
  },
  {
    name: "a credential of an older epoch",
    reason: "epoch_mismatch",
    ask: { credentialEpoch: 6 },
  },
  {
    name: "an account reader that fails",
    reason: "reader_error",
    broken: "account",
  },
  {
    name: "an owner reader that fails",
    reason: "reader_error",
    broken: "owner",
  },
  {
    name: "another account than the one asked for",
    reason: "reader_error",
    given: { account: { ...account, id: OTHER_ACCOUNT } },
  },
  {
    name: "another assignment than the owner's",
    reason: "reader_error",
    given: { owner: { ...owner, id: OTHER_OWNER } },
  },
  {
    name: "no answer at all for the account",
    reason: "reader_error",
    given: { account: undefined },
  },
  {
    name: "an account without an owner",
    reason: "reader_error",
    given: { account: { ...account, owner_membership_id: null } },
  },
  {
    name: "an account whose switch is not a boolean",
    reason: "reader_error",
    given: { account: { ...account, is_active: "true" } },
  },
  {
    name: "an account whose epoch is not a whole number",
    reason: "reader_error",
    given: { account: { ...account, credential_epoch: "7" } },
  },
  {
    name: "an owner assignment without its revocation",
    reason: "reader_error",
    given: { owner: { ...owner, revoked_at: undefined } },
  },
];

describe("AL-2310: a doubt gives a reason and no capability", () => {
  it.each(REFUSALS)(
    "$name: $reason",
    async ({ reason, given, broken, ask }) => {
      const asked = { ...ref, ...ask };

      await expect(
        resolveServiceAccountContext(
          asked.serviceAccountId,
          asked,
          world(given, broken).deps,
        ),
      ).resolves.toEqual({ ok: false, reason });

      const { deps, calls } = world(given, broken);
      expect(held(await resolveServiceAccountCeiling(asked, deps))).toEqual([]);
      expect(calls.map(([port]) => port)).not.toContain("capabilities");
    },
  );

  it.each<{ name: string; given?: Partial<Answers>; broken?: Port }>([
    { name: "a grant reader that fails", broken: "grants" },
    { name: "an owner capability reader that fails", broken: "capabilities" },
    { name: "a clock that fails", broken: "clock" },
    {
      name: "a clock without a time",
      given: {
        now: new Date(Number.NaN),
        grants: [grant(B, "2027-01-01T00:00:00Z")],
      },
    },
    {
      name: "a clock without a time and a grant without an end",
      given: { now: new Date(Number.NaN), grants: [grant(B)] },
    },
    {
      name: "one granted key that the registry does not know",
      given: { grants: [grant(B), grant("made.up")] },
    },
    {
      name: "one owner capability that the registry does not know",
      given: { capabilities: [B, "made.up"] },
    },
    {
      name: "a key that every object has, on both sides",
      given: {
        grants: [grant(B), grant("constructor")],
        capabilities: [B, "constructor"],
      },
    },
    { name: "grants that are not a list", given: { grants: null } },
    {
      name: "one grant of another account among good ones",
      given: {
        grants: [grant(B), { ...grant(C), service_account_id: OTHER_ACCOUNT }],
      },
    },
    {
      name: "one grant of another organization among good ones",
      given: { grants: [grant(B), { ...grant(C), tenant_id: OTHER_TENANT }] },
    },
    {
      name: "one grant with an unreadable end among good ones",
      given: { grants: [grant(B), grant(C, "infinity")] },
    },
    {
      name: "one grant that does not say when it ends among good ones",
      given: { grants: [grant(B), { ...grant(C), expires_at: undefined }] },
    },
    { name: "owner capabilities that are null", given: { capabilities: null } },
    {
      name: "one owner capability that is not text",
      given: { capabilities: [B, 7] },
    },
  ])("$name: an empty ceiling", async ({ given, broken }) => {
    const { deps } = world(given, broken);
    expect(held(await resolveServiceAccountCeiling(ref, deps))).toEqual([]);
  });

  it("gives nothing for a reference that names an earlier owner", async () => {
    const { deps } = world({
      account: { ...account, owner_membership_id: OTHER_OWNER },
      owner: { ...owner, id: OTHER_OWNER },
    });

    await expect(
      resolveServiceAccountContext(ACCOUNT, expected, deps),
    ).resolves.toMatchObject({ ok: true });
    expect(held(await resolveServiceAccountCeiling(ref, deps))).toEqual([]);
  });
});

describe("AL-2310: the ceiling is the account's own grants that the owner may use now", () => {
  it("holds what both have", async () => {
    const { deps, calls } = world();
    expect(held(await resolveServiceAccountCeiling(ref, deps))).toEqual(
      [B, C].sort(),
    );
    expect(calls).toEqual([
      ["account", ACCOUNT],
      ["owner", OWNER],
      ["grants", ACCOUNT, TENANT],
      ["capabilities", OWNER],
    ]);
  });

  it("shrinks on the next call when the owner loses a right, and never grows past its own grants", async () => {
    const { deps, answers } = world();
    expect(held(await resolveServiceAccountCeiling(ref, deps))).toEqual(
      [B, C].sort(),
    );

    answers.capabilities = [B, D];
    expect(held(await resolveServiceAccountCeiling(ref, deps))).toEqual([B]);

    answers.capabilities = [
      ...resolveAssignmentCapabilities({
        assignmentId: OWNER,
        tenantId: TENANT,
        membershipRole: "staff",
        staffRole: "finance",
        isTenantAdmin: true,
      }),
    ];
    expect(held(await resolveServiceAccountCeiling(ref, deps))).toEqual(
      [A, B, C].sort(),
    );

    answers.owner = { ...owner, is_active: false, revoked_at: NOW.toJSON() };
    expect(held(await resolveServiceAccountCeiling(ref, deps))).toEqual([]);
  });

  it("holds nothing without grants, and nothing when the owner may do nothing", async () => {
    await expect(
      resolveServiceAccountCeiling(ref, world({ grants: [] }).deps),
    ).resolves.toEqual(new Set());
    await expect(
      resolveServiceAccountCeiling(ref, world({ capabilities: [] }).deps),
    ).resolves.toEqual(new Set());
  });

  it("leaves out a grant from the moment it ends", async () => {
    const grants = [
      grant(A, "2026-12-24T11:59:59.999999+00:00"),
      grant(B, "2026-12-24T19:00:00+07:00"),
      grant(C, "2026-12-24T12:00:00.001Z"),
    ];

    const { deps } = world({ grants, capabilities: [A, B, C] });
    expect(held(await resolveServiceAccountCeiling(ref, deps))).toEqual([C]);
  });

  it("leaves out a grant that ends while the owner's rights are read", async () => {
    const { deps, answers } = world({
      grants: [grant(B, "2026-12-24T12:00:01Z"), grant(C)],
    });

    const slow: ServiceAccountDeps = {
      ...deps,
      ownerCapabilities: {
        readAssignmentCapabilities: async (id) => {
          answers.now = new Date("2026-12-24T12:00:02Z");

          return await deps.ownerCapabilities.readAssignmentCapabilities(id);
        },
      },
    };

    expect(held(await resolveServiceAccountCeiling(ref, slow))).toEqual([C]);
  });

  it("gives every caller a set of its own", async () => {
    const { deps } = world();
    const first = await resolveServiceAccountCeiling(ref, deps);
    const second = await resolveServiceAccountCeiling(ref, deps);
    expect(first).not.toBe(second);

    const refused = world({ account: null }).deps;
    const third = await resolveServiceAccountCeiling(ref, refused);
    const fourth = await resolveServiceAccountCeiling(ref, refused);
    expect(third).not.toBe(fourth);
  });
});
