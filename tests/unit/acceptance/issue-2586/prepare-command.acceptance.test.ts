import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { LIVE_PEOPLE_CORRECTION } from "../../../../packages/api/src/admin/imports-migration/people-reversal";
import { NOW, reversalCommandWorld } from "./reversal-command-world";
import type { ReversalCommandWorld } from "./reversal-command-world";

const FIND = "read_import_reversals";
const SWITCHES = "read_imports_switches";
const PREPARE = "prepare_import_reversal";
const NIL = "00000000-0000-0000-0000-000000000000";

const refusalSchema = z.object({
  safeOutcome: z.object({ code: z.string() }),
});

describe("#2586 a person presses Prepare reversal", () => {
  let r: ReversalCommandWorld;

  beforeEach(() => {
    r = reversalCommandWorld();
    r.permissions.grant(r.personId, "imports.reverse", {
      tenantId: r.tenantId,
    });
  });

  const pressed = async (body?: Json, id?: string) => {
    const answer: unknown = await r
      .press(body, id)
      .catch((error: unknown) => error);

    const code = refusalSchema.safeParse(answer).data?.safeOutcome.code;

    return { code, steps: r.steps, jobs: r.events.length };
  };

  const refused = (code: string, steps: readonly string[]) => ({
    code,
    steps,
    jobs: 0,
  });

  it("looks up the import, checks the switch, records the use and then prepares", async () => {
    await expect(r.press()).resolves.toStrictEqual({
      reversalId: r.reversalId,
      version: 1,
      state: "preparing",
    });

    expect(r.steps).toEqual([FIND, SWITCHES, "audit", PREPARE]);
    expect(r.permissions.uses).toEqual([
      {
        tenantId: r.tenantId,
        personId: r.personId,
        key: "imports.reverse",
        usedAt: NOW,
        about: { importId: r.importId, operationId: r.operationId },
      },
    ]);
  });

  it("acts for the signed-in person's own assignment and names nothing but the import", async () => {
    await r.press();

    const person = {
      p_membership_id: r.assignment.assignmentId,
      p_actor_user_id: r.assignment.userId,
    };

    expect(r.calls.filter(({ name }) => name !== SWITCHES)).toEqual([
      { name: FIND, args: { ...person, p_import_ids: [r.importId] } },
      {
        name: PREPARE,
        args: {
          ...person,
          p_import_id: r.importId,
          p_operation_id: r.operationId,
          p_expected_revision: 7,
        },
      },
    ]);
  });

  it("sends one job that holds only IDs", async () => {
    await r.press();

    expect(r.events.map(({ name, envelope }) => ({ name, envelope }))).toEqual([
      {
        name: "workflows/chunk.requested",
        envelope: {
          schemaVersion: 1,
          workflowName: "workflows/chunk.requested",
          tenantId: r.tenantId,
          subject: { type: "import_reversal", id: r.reversalId },
          dispatchRequestId: r.requestId,
          context: { planRevision: 1, chunk: 1, actorId: r.personId },
        },
      },
    ]);
  });

  it.each([
    ["joined", "preparing"],
    ["joined", "prepared"],
    ["existing", "preparing"],
    ["existing", "prepared"],
    ["existing", "expired"],
    ["existing", "finished_left"],
  ])(
    "opens the known attempt without a second job: %s, %s",
    async (outcome, state) => {
      r.state.prepared = {
        outcome,
        tenant_id: r.tenantId,
        reversal_id: r.reversalId,
        version: 4,
        state,
      };

      await expect(r.press()).resolves.toStrictEqual({
        reversalId: r.reversalId,
        version: 4,
        state,
      });
      expect(r.events).toEqual([]);
    },
  );

  describe("needs the right to reverse imports", () => {
    beforeEach(() => {
      r = reversalCommandWorld();
    });

    const give = (endsAt?: Date) =>
      r.permissions.grant(r.personId, "imports.reverse", {
        tenantId: r.tenantId,
        endsAt,
      });

    it("and refuses a person without any right", async () => {
      await expect(pressed()).resolves.toEqual(refused("access_refused", []));
    });

    it("which the rights to view, prepare and run imports don't include", async () => {
      for (const key of [
        "imports.view",
        "imports.prepare",
        "imports.run",
      ] as const) {
        r.permissions.grant(r.personId, key, { tenantId: r.tenantId });
      }

      await expect(pressed()).resolves.toEqual(refused("access_refused", []));
    });

    it("in this ministry", async () => {
      r.permissions.grant(r.personId, "imports.reverse", {
        tenantId: randomUUID(),
      });

      await expect(pressed()).resolves.toEqual(refused("access_refused", []));
    });

    it("that hasn't ended", async () => {
      give(NOW);

      await expect(pressed()).resolves.toEqual(refused("access_refused", []));
    });

    it("that nobody has taken away", async () => {
      give().revoke();

      await expect(pressed()).resolves.toEqual(refused("access_refused", []));
    });

    it("as a member, not as someone from Asym", async () => {
      give();
      r.permissions.markAsym(r.personId);

      await expect(pressed()).resolves.toEqual(refused("access_refused", []));
    });

    it.each(["absent", "unavailable"] as const)(
      "and does nothing while the permission service is %s",
      async (state) => {
        give();
        r.permissions.setState(state);

        await expect(pressed()).resolves.toEqual(
          refused("temporarily_unavailable", []),
        );
      },
    );
  });

  it("prepares nothing when the use can't be recorded", async () => {
    r.permissions.breakAudit();

    await expect(pressed()).resolves.toEqual(
      refused("temporarily_unavailable", [FIND, SWITCHES, "audit"]),
    );
  });

  it.each<[string, Json]>([
    ["no operation", { expectedRevision: 7 }],
    ["an operation of zeros", { operationId: NIL, expectedRevision: 7 }],
    ["no revision", { operationId: randomUUID() }],
    ["revision zero", { operationId: randomUUID(), expectedRevision: 0 }],
    ["half a revision", { operationId: randomUUID(), expectedRevision: 1.5 }],
    [
      "a revision that is too large",
      { operationId: randomUUID(), expectedRevision: 2_147_483_648 },
    ],
    [
      "a further key",
      { operationId: randomUUID(), expectedRevision: 7, rows: [3] },
    ],
  ])("refuses a request with %s", async (_, body) => {
    await expect(pressed(body)).resolves.toEqual(
      refused("request_refused", []),
    );
  });

  it("takes the import from the address, never from the request", async () => {
    await r.press({
      operationId: r.operationId,
      expectedRevision: 7,
      importId: randomUUID(),
    });

    expect(r.calls[0]?.args.p_import_ids).toEqual([r.importId]);
  });

  it("knows no import whose address isn't an ID", async () => {
    await expect(pressed(undefined, "latest")).resolves.toEqual(
      refused("import_not_found", []),
    );
  });

  it("stays closed while People has not connected its part", async () => {
    expect(LIVE_PEOPLE_CORRECTION).toBeUndefined();

    r = reversalCommandWorld({ hasPeople: false });
    r.permissions.grant(r.personId, "imports.reverse", {
      tenantId: r.tenantId,
    });

    await expect(pressed()).resolves.toEqual(
      refused("temporarily_unavailable", []),
    );
  });

  describe("the switches", () => {
    it.each([
      [
        "for the ministry",
        { switches: [{ target: "import_reversal", is_on: false }] },
      ],
      ["everywhere", { everywhere: false }],
    ])("refuse it when Import reversal is off %s", async (_, change) => {
      Object.assign(r.state, change);

      await expect(pressed()).resolves.toEqual(
        refused("import_reversal_off", [FIND, SWITCHES]),
      );
      expect(r.permissions.uses).toEqual([]);
    });

    it("refuse it while they can't be read", async () => {
      r.state.readable = false;

      await expect(pressed()).resolves.toEqual(
        refused("switch_unreadable", [FIND, SWITCHES]),
      );
    });

    it("don't matter when only the People import is off", async () => {
      r.state.switches = [{ target: "people_import", is_on: false }];

      await expect(r.press()).resolves.toMatchObject({ state: "preparing" });
    });
  });

  it("says that the import is unknown before it looks at the switches", async () => {
    r.state.found = { outcome: "not_found" };
    r.state.everywhere = false;

    await expect(pressed()).resolves.toEqual(
      refused("import_not_found", [FIND]),
    );
  });

  it.each([
    ["not_eligible", "reversal_not_possible"],
    ["window_closed", "reversal_window_closed"],
    ["still_writing", "reversal_still_writing"],
    ["evidence_unavailable", "reversal_evidence_missing"],
    ["already_confirmed", "reversal_already_confirmed"],
    ["import_reversal_off", "import_reversal_off"],
    ["changed_elsewhere", "changed_elsewhere"],
    ["not_found", "import_not_found"],
  ])(
    "gives the reason of the database a sentence of its own: %s",
    async (code, outcome) => {
      r.state.prepared = { outcome: code };

      await expect(pressed()).resolves.toEqual(
        refused(outcome, [FIND, SWITCHES, "audit", PREPARE]),
      );
    },
  );

  it.each([
    ["42501", "access_refused"],
    ["XX000", "temporarily_unavailable"],
  ])(
    "sends no job when the database fails with %s",
    async (failure, outcome) => {
      r.state.failure = failure;

      await expect(pressed()).resolves.toEqual(
        refused(outcome, [FIND, SWITCHES, "audit", PREPARE]),
      );
    },
  );

  it("trusts no answer that is of another ministry", async () => {
    const elsewhere = randomUUID();
    r.state.found = { outcome: "found", tenant_id: elsewhere, reversals: [] };

    await expect(pressed()).resolves.toEqual(
      refused("unexpected_failure", [FIND]),
    );

    r.steps.length = 0;
    r.state.found = { outcome: "found", tenant_id: r.tenantId, reversals: [] };
    r.state.prepared = {
      outcome: "preparing",
      tenant_id: elsewhere,
      reversal_id: r.reversalId,
      version: 1,
      request_id: r.requestId,
    };

    await expect(pressed()).resolves.toEqual(
      refused("unexpected_failure", [FIND, SWITCHES, "audit", PREPARE]),
    );
  });
});
