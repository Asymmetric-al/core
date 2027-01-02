import { describe, expect, it } from "vitest";

import { fixture, policies } from "./fixtures";
import { resolveProjection } from "../../../../../packages/api/src/projection/index";
import type {
  FieldRestriction,
  SecurityScope,
} from "../../../../../packages/api/src/projection/index";

type Applicable = Extract<SecurityScope, { kind: "applicable" }>;

const FIELDS = ["display_name", "amount", "legal_name", "real_country"];

function worker(security?: SecurityScope) {
  const base = fixture("mission_control", "parties");

  return {
    ...base,
    row: {
      ...base.row,
      legal_name: "Jane Doe",
      real_country: "Placeholder Country",
    },
    policies: policies(
      "mission_control",
      "parties",
      FIELDS.map((fieldKey) => ({ fieldKey })),
    ),
    auth: {
      ...base.auth,
      ceiling: { ...base.auth.ceiling, readableFields: FIELDS },
    },
    scope: security === undefined ? base.scope : { ...base.scope, security },
  };
}

const HIDES_NAME: FieldRestriction = {
  removeFields: ["display_name"],
  refuse: false,
};

function scope(
  patch: Partial<Applicable> = {},
  restriction: FieldRestriction = HIDES_NAME,
): Applicable {
  return {
    kind: "applicable",
    level: "restricted",
    ceiling: "sensitive",
    team: { kind: "not_applicable" },
    access: { kind: "none" },
    ...restriction,
    ...patch,
  };
}

const clearance = {
  kind: "clearance",
  principalId: "person-a",
  tenantId: "tenant-a",
  active: true,
} as const;

const grant = {
  kind: "grant",
  principalId: "person-a",
  tenantId: "tenant-a",
  recordId: "record-a",
  state: "granted",
  membershipActive: true,
  expiresAt: "2027-01-02T00:00:00Z",
  evaluatedAt: "2027-01-01T00:00:00Z",
} as const;

const EVERYTHING = {
  display_name: "Ada",
  amount: 1250,
  legal_name: "Jane Doe",
  real_country: "Placeholder Country",
};

describe("security scope in resolveProjection", () => {
  it.each(["restricted", "high_risk", "unheard_of", null])(
    "removes identity above the ceiling at %j",
    (level) => {
      expect(resolveProjection(worker(scope({ level })))).toEqual({
        kind: "allowed",
        projection: { amount: 1250 },
      });
    },
  );

  it("refuses the row when the scope says so", () => {
    expect(
      resolveProjection(worker(scope({}, { removeFields: [], refuse: true }))),
    ).toEqual({ kind: "refused" });
  });

  it.each(["standard", "sensitive"])(
    "keeps the locked room shut at %s without access",
    (level) => {
      expect(resolveProjection(worker(scope({ level })))).toEqual({
        kind: "allowed",
        projection: { display_name: "Ada", amount: 1250 },
      });
    },
  );

  it.each([clearance, grant, { ...grant, expiresAt: null }])(
    "opens with live access %j",
    (access) => {
      expect(resolveProjection(worker(scope({ access })))).toEqual({
        kind: "allowed",
        projection: EVERYTHING,
      });
    },
  );

  it.each([
    { ...clearance, active: false },
    { ...clearance, principalId: "person-b" },
    { ...clearance, tenantId: "tenant-b" },
    { ...grant, principalId: "person-b" },
    { ...grant, tenantId: "tenant-b" },
    { ...grant, recordId: "record-b" },
    { ...grant, state: "requested" as const },
    { ...grant, state: "revoked" as const },
    { ...grant, membershipActive: false },
    { ...grant, expiresAt: grant.evaluatedAt },
    { ...grant, expiresAt: "someday" },
    { ...grant, expiresAt: null, evaluatedAt: "now" },
  ])("treats ineffective access as none: %j", (access) => {
    expect(resolveProjection(worker(scope({ access })))).toEqual({
      kind: "allowed",
      projection: { amount: 1250 },
    });
  });

  it("requires the team relationship when it applies", () => {
    const team = (related: boolean) =>
      scope({ level: "standard", team: { kind: "applicable", related } });

    expect(resolveProjection(worker(team(true)))).toMatchObject({
      projection: { display_name: "Ada" },
    });
    expect(resolveProjection(worker(team(false)))).toEqual({
      kind: "allowed",
      projection: { amount: 1250 },
    });
  });

  it("only subtracts: access never overrides a field policy", () => {
    const input = worker(scope({ access: clearance }));

    expect(
      resolveProjection({
        ...input,
        policies: policies("mission_control", "parties", [
          { fieldKey: "amount" },
          { fieldKey: "legal_name", visible: false },
        ]),
      }),
    ).toEqual({ kind: "allowed", projection: { amount: 1250 } });
  });

  it("withholds security fields on a narrow surface even with clearance", () => {
    const base = fixture("donor", "parties");

    expect(
      resolveProjection({
        ...base,
        row: { ...base.row, legal_name: "Jane Doe" },
        policies: policies("donor", "parties", [
          { fieldKey: "amount" },
          { fieldKey: "legal_name", sensitivityCategory: "public" },
        ]),
        auth: {
          ...base.auth,
          ceiling: {
            ...base.auth.ceiling,
            readableFields: ["amount", "legal_name"],
          },
        },
        scope: { ...base.scope, security: scope({ access: clearance }) },
      }),
    ).toEqual({ kind: "allowed", projection: { amount: 1250 } });
  });

  it("drops the worker-only locked-room fields when no scope was supplied", () => {
    expect(resolveProjection(worker())).toEqual({
      kind: "allowed",
      projection: {
        display_name: "Ada",
        amount: 1250,
        legal_name: "Jane Doe",
      },
    });
  });

  it.each([
    undefined,
    null,
    {},
    { kind: "allow" },
    { ...scope(), ceiling: "top_secret" },
    { ...scope(), access: { kind: "admin" } },
    { ...scope(), access: undefined },
    { ...scope(), team: undefined },
    { ...scope(), level: 3 },
    { ...scope(), removeFields: undefined },
  ])("refuses the malformed scope %j", (security) => {
    const input = worker();

    expect(
      resolveProjection({
        ...input,
        // @ts-expect-error A producer can only supply a well-formed scope.
        scope: { ...input.scope, security },
      }),
    ).toEqual({ kind: "refused" });
  });
});
