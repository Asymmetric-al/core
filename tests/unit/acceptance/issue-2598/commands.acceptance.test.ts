import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  COUNTS,
  NOW,
  reversalCommandWorld,
} from "../issue-2586/reversal-command-world";
import type { ReversalCommandWorld } from "../issue-2586/reversal-command-world";

const FIND = "read_import_reversals";
const SWITCHES = "read_imports_switches";
const NIL = "00000000-0000-0000-0000-000000000000";

const refusalSchema = z.object({
  safeOutcome: z.object({ code: z.string() }),
});

const BUTTONS = [
  {
    button: "confirm",
    command: "confirm_import_reversal",
    answer: "confirmed",
    saved: "recorded",
    version: 5,
    checks: [FIND, SWITCHES, "audit"],
  },
  {
    button: "stop",
    command: "stop_import_reversal",
    answer: "stopped",
    saved: "stopped",
    version: 9,
    checks: [FIND, "audit"],
  },
  {
    button: "resume",
    command: "resume_import_reversal",
    answer: "resumed",
    saved: "resumed",
    version: 10,
    checks: [FIND, SWITCHES, "audit"],
  },
] as const;

const STARTING = BUTTONS.filter(({ button }) => button !== "stop");

let r: ReversalCommandWorld;

const open = ({ hasPeople = true } = {}) => {
  r = reversalCommandWorld({ hasPeople });
  r.permissions.grant(r.personId, "imports.reverse", { tenantId: r.tenantId });
};

beforeEach(() => {
  open();
});

const pressed = async (
  button: (typeof BUTTONS)[number]["button"],
  body?: Json,
  id?: string,
) => {
  const answer: unknown = await r
    .send(button, body, id)
    .catch((error: unknown) => error);

  const code = refusalSchema.safeParse(answer).data?.safeOutcome.code;

  return { code, steps: r.steps, jobs: r.events.length };
};

const refused = (code: string, steps: readonly string[]) => ({
  code,
  steps,
  jobs: 0,
});

describe.each(BUTTONS)(
  "#2598 a person presses $button on an Import reversal",
  ({ button, command, answer, saved, version, checks }) => {
    const steps = [...checks, command];

    it("checks the right, records the use and saves the decision", async () => {
      await expect(r.send(button)).resolves.toStrictEqual({
        outcome: saved,
        reversalId: r.reversalId,
        version,
      });

      expect(r.steps).toEqual(steps);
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

    it("acts for the signed-in person's own assignment", async () => {
      await r.send(button);

      const { expectedVersion, counts } = r.bodies[button];

      expect(r.calls.at(-1)).toEqual({
        name: command,
        args: {
          p_membership_id: r.assignment.assignmentId,
          p_actor_user_id: r.assignment.userId,
          p_operation_id: r.operationId,
          p_import_id: r.importId,
          p_reversal_id: r.reversalId,
          p_expected_version: expectedVersion,
          p_expected_import_revision: 7,
          ...(counts !== undefined && { p_counts: counts }),
        },
      });
    });

    it("gives the same answer again without a second job", async () => {
      r.state[answer] = {
        outcome: "existing",
        tenant_id: r.tenantId,
        reversal_id: r.reversalId,
        version,
        state: "running",
        request_id: null,
        request: null,
      };

      await expect(r.send(button)).resolves.toStrictEqual({
        outcome: saved,
        reversalId: r.reversalId,
        version,
      });
      expect(r.events).toEqual([]);
    });

    describe("needs the right to reverse imports", () => {
      beforeEach(() => {
        r = reversalCommandWorld();
      });

      const give = (endsAt?: Date) =>
        r.permissions.grant(r.personId, "imports.reverse", {
          tenantId: r.tenantId,
          endsAt,
        });

      it("which the rights to view, prepare and run imports don't include", async () => {
        for (const key of [
          "imports.view",
          "imports.prepare",
          "imports.run",
        ] as const) {
          r.permissions.grant(r.personId, key, { tenantId: r.tenantId });
        }

        await expect(pressed(button)).resolves.toEqual(
          refused("access_refused", []),
        );
      });

      it("in this ministry", async () => {
        r.permissions.grant(r.personId, "imports.reverse", {
          tenantId: randomUUID(),
        });

        await expect(pressed(button)).resolves.toEqual(
          refused("access_refused", []),
        );
      });

      it("that hasn't ended", async () => {
        give(NOW);

        await expect(pressed(button)).resolves.toEqual(
          refused("access_refused", []),
        );
      });

      it("that nobody has taken away since the page was opened", async () => {
        give().revoke();

        await expect(pressed(button)).resolves.toEqual(
          refused("access_refused", []),
        );
      });

      it("as a member, not as someone from Asym", async () => {
        give();
        r.permissions.markAsym(r.personId);

        await expect(pressed(button)).resolves.toEqual(
          refused("access_refused", []),
        );
      });

      it.each(["absent", "unavailable"] as const)(
        "and does nothing while the permission service is %s",
        async (state) => {
          give();
          r.permissions.setState(state);

          await expect(pressed(button)).resolves.toEqual(
            refused("temporarily_unavailable", []),
          );
        },
      );
    });

    it("saves nothing when the use can't be recorded", async () => {
      r.permissions.breakAudit();

      await expect(pressed(button)).resolves.toEqual(
        refused("temporarily_unavailable", checks),
      );
    });

    it.each<[string, JsonObject]>([
      ["no operation", { operationId: undefined }],
      ["an operation of zeros", { operationId: NIL }],
      ["no Import reversal", { reversalId: undefined }],
      ["an Import reversal of zeros", { reversalId: NIL }],
      ["no version", { expectedVersion: undefined }],
      ["version zero", { expectedVersion: 0 }],
      ["half a version", { expectedVersion: 1.5 }],
      [
        "a version that is too large",
        { expectedVersion: Number.MAX_SAFE_INTEGER + 1 },
      ],
      ["no revision", { expectedImportRevision: undefined }],
      ["revision zero", { expectedImportRevision: 0 }],
      [
        "a revision that is too large",
        { expectedImportRevision: 2_147_483_648 },
      ],
      ["a person", { actorId: randomUUID() }],
      ["rows", { rows: [3] }],
      ["a reason", { reason: "Wrong file" }],
    ])("refuses a request with %s", async (_, change) => {
      await expect(
        pressed(button, { ...r.bodies[button], ...change }),
      ).resolves.toEqual(refused("request_refused", []));
    });

    it("takes the import from the address, never from the request", async () => {
      await r.send(button, { ...r.bodies[button], importId: randomUUID() });

      expect(r.calls[0]?.args.p_import_ids).toEqual([r.importId]);
      expect(r.calls.at(-1)?.args.p_import_id).toBe(r.importId);
    });

    it("knows no import whose address isn't an ID", async () => {
      await expect(pressed(button, undefined, "latest")).resolves.toEqual(
        refused("import_not_found", []),
      );
    });

    it("records no use against an import that isn't there", async () => {
      r.state.found = { outcome: "not_found" };

      await expect(pressed(button)).resolves.toEqual(
        refused("import_not_found", [FIND]),
      );
      expect(r.permissions.uses).toEqual([]);
    });

    it("doesn't ask whether People imports are on", async () => {
      r.state.switches = [{ target: "people_import", is_on: false }];

      await expect(r.send(button)).resolves.toMatchObject({ outcome: saved });
    });

    it.each([
      ["not_found", "import_not_found"],
      ["changed_elsewhere", "changed_elsewhere"],
      ["import_reversal_off", "import_reversal_off"],
      ["already_finished", "reversal_already_finished"],
      ["already_stopped", "reversal_already_stopped"],
      ["already_confirmed", "reversal_already_confirmed"],
      ["still_writing", "reversal_still_writing"],
      ["refresh_required", "reversal_out_of_date"],
      ["superseded", "reversal_out_of_date"],
      ["nothing_to_reverse", "nothing_to_reverse"],
      ["window_closed", "reversal_window_closed"],
      ["expired", "reversal_expired"],
      ["evidence_unavailable", "reversal_evidence_missing"],
    ])(
      "gives the reason of the database a sentence of its own: %s",
      async (code, outcome) => {
        r.state[answer] = { outcome: code };

        await expect(pressed(button)).resolves.toEqual(refused(outcome, steps));
      },
    );

    it.each([
      ["42501", "access_refused"],
      ["22023", "request_refused"],
      ["40001", "temporarily_unavailable"],
      ["XX000", "temporarily_unavailable"],
    ])(
      "sends no job when the database fails with %s",
      async (failure, outcome) => {
        r.state.failure = failure;

        await expect(pressed(button)).resolves.toEqual(refused(outcome, steps));
      },
    );

    it("trusts no answer that is of another ministry", async () => {
      r.state[answer] = {
        ...z.record(z.string(), z.json()).parse(r.state[answer]),
        tenant_id: randomUUID(),
      };

      await expect(pressed(button)).resolves.toEqual(
        refused("unexpected_failure", steps),
      );
    });
  },
);

describe.each(STARTING)(
  "#2598 $button lets an Import reversal run",
  ({ button, answer, checks }) => {
    it("sends one job that holds only IDs", async () => {
      await r.send(button);

      expect(
        r.events.map(({ name, envelope }) => ({ name, envelope })),
      ).toEqual([
        {
          name: "workflows/chunk.requested",
          envelope: {
            schemaVersion: 1,
            workflowName: "workflows/chunk.requested",
            tenantId: r.tenantId,
            subject: { type: "import_reversal", id: r.reversalId },
            dispatchRequestId: r.requestId,
            context: {
              planRevision: button === "confirm" ? 2 : 3,
              chunk: 1,
              actorId: r.personId,
            },
          },
        },
      ]);
    });

    it.each(["started", "waiting"])(
      "whether it can start now or has to wait: %s",
      async (schedule) => {
        r.state[answer] = {
          ...z.record(z.string(), z.json()).parse(r.state[answer]),
          schedule,
        };

        await r.send(button);

        expect(r.events).toHaveLength(1);
      },
    );

    it("only while People can take changes back", async () => {
      open({ hasPeople: false });

      await expect(pressed(button)).resolves.toEqual(
        refused("temporarily_unavailable", []),
      );
    });

    it.each([
      [
        "for the ministry",
        { switches: [{ target: "import_reversal", is_on: false }] },
      ],
      ["everywhere", { everywhere: false }],
    ])("never while Import reversal is off %s", async (_, change) => {
      Object.assign(r.state, change);

      await expect(pressed(button)).resolves.toEqual(
        refused("import_reversal_off", [FIND, SWITCHES]),
      );
      expect(r.permissions.uses).toEqual([]);
    });

    it("never while the switch can't be read", async () => {
      r.state.readable = false;

      await expect(pressed(button)).resolves.toEqual(
        refused("switch_unreadable", [FIND, SWITCHES]),
      );
    });

    it("never on an answer without its run", async () => {
      const { generation: _, ...answered } = z
        .record(z.string(), z.json())
        .parse(r.state[answer]);

      r.state[answer] = answered;

      await expect(pressed(button)).resolves.toMatchObject({
        code: "unexpected_failure",
        steps: [...checks, `${button}_import_reversal`],
        jobs: 0,
      });
    });
  },
);

describe("#2598 Confirm names what the page showed", () => {
  it.each(Object.keys(COUNTS))("and needs the count of %s", async (name) => {
    const counts = Object.fromEntries(
      Object.entries(COUNTS).filter(([key]) => key !== name),
    );

    await expect(
      pressed("confirm", { ...r.bodies.confirm, counts }),
    ).resolves.toEqual(refused("request_refused", []));
  });

  it.each<[string, JsonObject]>([
    ["no counts", { counts: undefined }],
    ["a list", { counts: [73, 91, 42] }],
    ["a further count", { counts: { ...COUNTS, gifts: 0 } }],
    ["a negative count", { counts: { ...COUNTS, stays: -1 } }],
    ["half an item", { counts: { ...COUNTS, stays: 30.5 } }],
    ["a count in words", { counts: { ...COUNTS, stays: "31" } }],
  ])("but not with %s", async (_, change) => {
    await expect(
      pressed("confirm", { ...r.bodies.confirm, ...change }),
    ).resolves.toEqual(refused("request_refused", []));
  });

  it("which Stop and Resume don't take", async () => {
    await expect(
      pressed("stop", { ...r.bodies.stop, counts: COUNTS }),
    ).resolves.toEqual(refused("request_refused", []));

    await expect(
      pressed("resume", { ...r.bodies.resume, counts: COUNTS }),
    ).resolves.toEqual(refused("request_refused", []));
  });
});

describe("#2598 Stop always works", () => {
  it.each([
    ["Import reversal is off for the ministry", { everywhere: false }],
    ["the switch can't be read", { readable: false }],
  ])("while %s", async (_, change) => {
    Object.assign(r.state, change);

    await expect(r.send("stop")).resolves.toMatchObject({ outcome: "stopped" });
    expect(r.events).toEqual([]);
  });

  it("while People can't take changes back", async () => {
    open({ hasPeople: false });

    await expect(r.send("stop")).resolves.toMatchObject({ outcome: "stopped" });
  });

  it("and sends nothing when no import waits behind it", async () => {
    await r.send("stop");

    expect(r.events).toEqual([]);
  });

  it("and sends the job of the import that waited behind it", async () => {
    const [requestId, importId, actorId] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];

    r.state.stopped = {
      ...z.record(z.string(), z.json()).parse(r.state.stopped),
      request: {
        id: requestId,
        import_id: importId,
        context: { planRevision: 4, chunk: 1, actorId },
      },
    };

    await r.send("stop");

    expect(r.events.map(({ name, envelope }) => ({ name, envelope }))).toEqual([
      {
        name: "workflows/chunk.requested",
        envelope: {
          schemaVersion: 1,
          workflowName: "workflows/chunk.requested",
          tenantId: r.tenantId,
          subject: { type: "import", id: importId },
          dispatchRequestId: requestId,
          context: { planRevision: 4, chunk: 1, actorId },
        },
      },
    ]);
  });
});
