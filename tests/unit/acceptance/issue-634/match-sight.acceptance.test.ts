import type { Json } from "@asym/database/types";
import { describe, expect, it } from "vitest";

import { createMatchSight } from "../../../../packages/api/src/admin/crm/match-sight";
import { LIVE_IMPORT_OWNERS } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { RestrictedMatch } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { clientOf } from "../issue-2547/harness";
import type { World } from "../issue-2547/harness";
import { expectRealstackStep } from "../shared/realstack-step";

const TENANT = identifier("0a000000-0000-4000-8000-000000000001");
const PERSON = identifier("0a000000-0000-4000-8000-000000000002");
const RECORD = "0a000000-0000-4000-8000-00000000000a";
const viewer = { tenantId: TENANT, personId: PERSON };

const match: RestrictedMatch = {
  identity: "one",
  tenantId: TENANT,
  actorId: PERSON,
  importId: identifier("0a000000-0000-4000-8000-000000000003"),
  fileId: identifier("0a000000-0000-4000-8000-000000000004"),
  mappingVersion: 1,
  row: 2,
  recordId: identifier(RECORD),
};

const answering = (answer: Awaited<ReturnType<World["rpc"]>>) => {
  const calls: string[] = [];

  const unused = (): never => {
    throw new Error("Not part of this test");
  };

  const world: World = {
    A: TENANT,
    B: TENANT,
    rpc: async (name) => {
      calls.push(name);

      return await Promise.resolve(answer);
    },
    create: unused,
    requests: unused,
    leases: unused,
    read: unused,
    setDeadline: unused,
    setRequest: unused,
    expireLeases: unused,
  };

  return { calls, sight: createMatchSight(clientOf(world)) };
};

const everyQuestion = (answer: Awaited<ReturnType<World["rpc"]>>) => {
  const { sight } = answering(answer);

  return [
    async () => await sight.sightOf(viewer, [RECORD]),
    async () =>
      await sight.staffAmong({ tenantId: TENANT, recordIds: [RECORD] }),
    async () => await sight.auditRestrictedMatches([match]),
  ];
};

describe("#634 the live answers", () => {
  it("fails closed with one fixed word when the database refuses", async () => {
    for (const ask of everyQuestion({
      code: "42501",
      message: `Secret Okoro ${RECORD} is protected`,
    })) {
      await expect(ask()).rejects.toStrictEqual(
        new Error("unexpected_failure"),
      );
    }
  });

  it.each<[string, Json]>([
    ["nothing", null],
    ["another shape", { people: [RECORD] }],
    ["a person without the facts", [{ party_id: RECORD, name: "Secret" }]],
    ["an unknown outcome", { outcomes: ["lost"] }],
  ])("fails closed when the database answers %s", async (_, data) => {
    for (const ask of everyQuestion({ data })) {
      await expect(ask()).rejects.toStrictEqual(
        new Error("unexpected_failure"),
      );
    }
  });

  it("fails when a match was not answered", async () => {
    const { sight } = answering({ data: { outcomes: ["counted"] } });

    await expect(
      sight.auditRestrictedMatches([match, { ...match, identity: "two" }]),
    ).rejects.toThrow("unexpected_failure");
  });

  it("writes for one check at a time", async () => {
    const other = identifier("0a000000-0000-4000-8000-0000000000ff");

    for (const change of [
      { tenantId: other },
      { actorId: other },
      { importId: other },
    ]) {
      const { calls, sight } = answering({
        data: { outcomes: ["counted", "counted"] },
      });

      await expect(
        sight.auditRestrictedMatches([match, { ...match, ...change }]),
      ).rejects.toThrow("unexpected_failure");
      expect(calls).toEqual([]);
    }
  });

  it("is not plugged in before every owner is live", () => {
    expect(LIVE_IMPORT_OWNERS).toBeUndefined();
  });

  it("runs the real-database suites in the integration job", () => {
    expect.hasAssertions();
    expectRealstackStep("Verify tenant isolation (real stack)", [
      "tests/unit/acceptance/issue-634/match-sight.realstack.acceptance.test.ts",
      "tests/unit/acceptance/issue-634/held-live.realstack.acceptance.test.ts",
    ]);
  });
});
