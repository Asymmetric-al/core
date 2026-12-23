import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  OUTCOMES,
  refusal,
} from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import {
  LIVE_OWNERS,
  lookUpMoneyReference,
  lookUpSource,
  readProvenance,
  recordSourceBinding,
} from "../../../../packages/api/src/admin/imports-migration/source-bindings";
import { describeOwnerContract } from "./owner-contract";
import { ownerDoubles } from "./owner-doubles";

describeOwnerContract(
  "#2554 source record bindings on the owners' doubles",
  ownerDoubles,
);

describe("#2554 without a live carrier", () => {
  it("refuses every write and every answer, so a missing carrier never reads as unbound", async () => {
    const world = ownerDoubles();
    const ports = { namespaces: world.namespaces, owners: LIVE_OWNERS };

    const context = {
      tenantId: world.A,
      actorId: randomUUID(),
      runId: randomUUID(),
    };

    const source = {
      namespaceId: world.addNamespace(world.A).id,
      recordFamily: "person",
      sourceId: "P-1",
    };

    const target = { kind: "person", id: randomUUID() };
    const refused = { outcome: "refused", code: "no_real_carrier" };

    await expect(
      recordSourceBinding(ports, context, {
        ...source,
        role: "person_1",
        target,
      }),
    ).resolves.toEqual(refused);
    await expect(lookUpSource(ports, context, source)).resolves.toEqual(
      refused,
    );
    await expect(lookUpMoneyReference(ports, context, source)).resolves.toEqual(
      refused,
    );
    await expect(readProvenance(ports, context, target)).resolves.toEqual(
      refused,
    );
    expect(world.calls()).toEqual([]);
  });

  it("has both refusals in the catalogue", () => {
    expect(OUTCOMES.binding_target_conflict.status).toBe(409);
    expect(refusal("no_real_carrier").safeOutcome).toEqual({
      code: "no_real_carrier",
      nextStep: OUTCOMES.no_real_carrier.nextStep,
    });
  });
});
