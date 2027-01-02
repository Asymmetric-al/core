import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { chunkDispatchRequest } from "../../../../packages/api/src/workflows/chunk-job";
import { CHUNK_JOBS } from "../../../../packages/api/src/workflows/chunk-jobs";
import { DEFERRED_ACTIONS } from "../../../../packages/api/src/workflows/deferred-actions";
import { clientOf } from "../issue-2547/harness";
import { memoryWorld } from "../issue-2547/memory-world";
import { change } from "../issue-2552/harness";
import { reviewJobWorld } from "./review-job-world";

type Stage = Awaited<ReturnType<typeof reviewJobWorld>>;

function addValue(s: Stage, field: string, value: string) {
  s.row.effects.push({ field, value });
  s.row.changes.push({ field, result: value, kept: false });
}

function replaceEmployer(s: Stage) {
  s.crm
    .personOf(s.target)
    .fields.set("employer", { value: "Earlier", changedIn: 1 });
  s.payload.use.replace.push("employer");
  s.metadata.replaces = true;
  s.row.effects.push({ field: "employer", value: "Next" });
  s.row.changes.push({
    field: "employer",
    kept: false,
    replaces: true,
    result: "Next",
  });
}

function addSource(s: Stage) {
  s.payload.source_id = "D-2";
  s.row.has_source_id = true;
  s.row.effects.push({ field: "donor", value: "D-2" });
  s.payload.namespace = {
    id: randomUUID(),
    tenant_id: s.tenantId,
    environment: "preview",
    mode: "live",
    source_system: "sitestacker",
    installation: "main",
  };
}

async function withSource() {
  const s = await reviewJobWorld();
  addSource(s);
  addValue(s, "no_mail", "yes");
  addValue(s, "tag", "One");

  return s;
}

function shareAddress(s: Stage) {
  const holder = randomUUID();
  const email = "north@example.invalid";
  s.payload.review_email_match = { marked: true, ids: [holder, s.target] };
  s.answers.find = () => ({
    found: "shared_mailbox",
    records: [s.target, holder].map((id) => ({
      id,
      revision: "r1",
      firstName: "differs",
    })),
  });
  s.state.address = {
    keeps: false,
    holder: { recordId: holder, row: 4, identity: "existing-holder" },
  };
  s.crm.emails.set(email, holder);
  addValue(s, "email", email);

  return { email, holder };
}

function expectUnpublished(s: Stage) {
  expect(s.crm.personOf(s.target).restrictions.size).toBe(0);
  expect(s.owner.audits).toEqual([]);
  expect(s.owner.saved.size).toBe(0);
  expect(s.bindings.saved()).toEqual([]);
}

async function expectReplayedOnce(s: Stage) {
  await expect(s.run()).resolves.toMatchObject({
    outcome: "completed",
    replayed: true,
  });
  expect(s.owner.locks).toHaveLength(1);
  expect(s.owner.audits).toHaveLength(2);
  expect(s.bindings.saved()).toMatchObject([
    { actorId: s.reviewer, runId: s.importId, target: { id: s.target } },
  ]);
  expect(s.owner.pending.size).toBe(0);
}

describe("#2579 the held review job", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("requires a stored assignment and pauses an open review with no connected owners", async () => {
    const job = CHUNK_JOBS.find(
      ({ subjectType }) => subjectType === "import_review",
    );

    expect(job).toMatchObject({
      sendsWaiting: true,
      waitingSubjects: [{ type: "import" }, { type: "import_reversal" }],
    });
    expect(DEFERRED_ACTIONS).toContainEqual({
      name: "workflows/chunk.requested/import_review",
      class: "proves_assignment",
      functions: [
        "tenant_guard.read_held_review",
        "tenant_guard.settle_held_review",
      ],
    });
    const world = memoryWorld();
    const actorId = randomUUID();

    const client = clientOf({
      ...world,
      rpc: async () =>
        await Promise.resolve({
          data: {
            outcome: "found",
            tenant_id: world.A,
            import_id: randomUUID(),
            kind: "people_import",
            acting_profile_id: actorId,
            profile_id: "staff-import",
            profile_version: "4",
            replaces: false,
            refusal: null,
          },
        }),
    });

    await expect(
      job?.boundaryCheck(
        {
          tenantId: world.A,
          actorId,
          dispatchRequestId: randomUUID(),
          subject: { type: "import_review", id: randomUUID() },
          planRevision: 3,
          chunk: 1,
        },
        client,
      ),
    ).resolves.toEqual({ proceed: false, paused: true });
  });

  it.each(["no_change", "kept"])(
    "records %s once without applying a write, then replays even after rights end",
    async (outcome) => {
      const s = await reviewJobWorld();

      if (outcome === "kept") {
        s.row.changes.push({ field: "first_name", kept: true });
      }

      await expect(s.run()).resolves.toMatchObject({
        outcome: "completed",
        result: { reviewed: 1 },
      });
      expect(s.lines).toEqual([
        {
          importId: s.importId,
          planRevision: 3,
          operation: s.operation,
          reviewer: s.reviewer,
          target: s.target,
          row_number: 7,
          outcome,
          changed: false,
          added_record_id: null,
          reason_code: null,
          effects: [],
          ...(outcome === "kept" && { saved_with_kept: false }),
        },
      ]);
      expect(s.crm.asked).toEqual([]);
      await expect(s.leaseOf()).resolves.toMatchObject({
        chunk_size: 1,
        status: "completed",
        actor_id: s.reviewer,
      });
      s.manage.revoke();
      await expect(s.run()).resolves.toMatchObject({
        outcome: "completed",
        replayed: true,
      });
      expect(s.settlements).toHaveLength(1);
    },
  );

  it("releases when Manage ends, including after claim, and never hands the row out", async () => {
    const s = await reviewJobWorld();
    s.state.onRead = () => {
      s.manage.revoke();
    };

    await expect(s.run()).resolves.toMatchObject({
      outcome: "completed",
      result: { reviewed: 0 },
    });
    expect(s.settlements).toMatchObject([
      { p_code: "authority_lost", p_result: null },
    ]);
    expect(s.state.handedOut).toBe(false);
  });

  it.each(["staff", "deceased"] as const)(
    "applies a seen %s match as the reviewer with add-only effects, restriction, evidence and newer work kept",
    async (kind) => {
      const s = await reviewJobWorld();
      s.answers[kind] = () => true;
      s.crm.edit(s.target, "employer", "Later");

      const values = {
        no_mail: "yes",
        no_contact: "no",
        employer: "Earlier",
        phone: "555-0100",
        tag: "First",
        list: "News",
        opted_in: "2026-04-05",
        household: "H-43",
      };

      s.row.household_rows = 2;

      for (const [field, value] of Object.entries(values)) {
        s.row.effects.push({ field, value });

        if (field !== "no_contact") {
          s.row.changes.push({ field, kept: false, result: value });
        }
      }

      s.state.beforeSettle = async () => {
        expect(s.crm.personOf(s.target).details).toEqual([]);
        expect(s.crm.personOf(s.target).restrictions.size).toBe(0);
        await Promise.resolve();
      };

      await expect(s.run()).resolves.toMatchObject({
        outcome: "completed",
        result: { reviewed: 1 },
      });
      expect(s.lines).toMatchObject([
        { outcome: "kept", saved_with_kept: true, changed: true },
      ]);
      expect(s.crm.asked.map(({ port }) => port)).toEqual([
        "restrictPerson",
        "fillInPerson",
        "keepOptInEvidence",
        "addToHousehold",
      ]);

      for (const { request } of s.crm.asked) {
        expect(request).toMatchObject({
          actingPerson: { tenantId: s.tenantId, personId: s.reviewer },
          fence: {
            dispatchRequestId: s.request.id,
            fencingToken: 1,
            planRevision: 3,
          },
          origin: { kind: "import", importId: s.importId, row: 7 },
          reviewedHeldRow: true,
        });
      }

      expect(s.crm.asked[1]?.request).toMatchObject({
        identity: `import/${s.importId}/plan/3/row/7`,
        record: { id: s.target, revision: "r1" },
        chosen: true,
      });
      const person = s.crm.personOf(s.target);
      expect(person.fields.get("employer")?.value).toBe("Later");
      expect(person.details.map(({ field }) => field)).toEqual([
        "phone",
        "tag",
        "list",
      ]);
      expect([...person.restrictions]).toEqual(["no_mail"]);
      expect([...person.households]).toEqual([
        JSON.stringify({ sourceId: "H-43" }),
      ]);
      expect(person.evidence).toEqual([
        { field: "opted_in", value: "2026-04-05" },
      ]);
      expect(s.crm.outbox).toEqual([]);
      expect(s.asked).toEqual([]);
      expect(s.reports.written()).not.toContain("Earlier");
    },
  );

  it("releases a row if a field closes between restriction and fill", async () => {
    const s = await reviewJobWorld();

    for (const [field, value] of Object.entries({
      no_mail: "yes",
      employer: "Earlier",
    })) {
      s.row.effects.push({ field, value });
      s.row.changes.push({ field, kept: false, result: value });
    }

    s.crm.hooks.after = () => {
      s.answers.mayEdit = (key) => key !== "employer";
    };

    await expect(s.run()).resolves.toMatchObject({
      outcome: "completed",
      result: { reviewed: 0 },
    });
    expect(s.settlements).toMatchObject([
      { p_code: "held_row_has_closed_column", p_result: null },
    ]);
    expect(s.crm.personOf(s.target).restrictions.size).toBe(0);
    expect(s.lines).toEqual([]);
  });

  it.each([
    "authority_lost",
    "organization_suspended",
    "not_switched_on",
    "replace_not_held",
  ])("settles %s when hand-out refuses the row", async (reason) => {
    const s = await reviewJobWorld();
    s.state.onRead = (handOut) => {
      if (handOut) {
        s.metadata.refusal = reason;
      }
    };

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.settlements).toMatchObject([{ p_result: null, p_code: reason }]);
    expect(s.owner.locks).toEqual([]);
    expect(s.lines).toEqual([]);
  });

  it.each(["before", "after"] as const)(
    "pauses unknown rights %s claim, including on the final attempt",
    async (when) => {
      const s = await reviewJobWorld();
      s.state.onRead = () => {
        if (when === "before" || s.reads.at(-1)?.p_fencing_token === 1) {
          s.permissions.setState("unavailable");
        }
      };

      await expect(s.run(4)).resolves.toEqual({ outcome: "paused" });
      expect(s.settlements).toEqual([]);
      expect(s.giveUps).toEqual([]);
      expect(s.state.handedOut).toBe(false);
      expect(s.owner.locks).toEqual([]);
    },
  );

  it("does not let another reviewer's profile or another tenant start work", async () => {
    const s = await reviewJobWorld();
    s.metadata.acting_profile_id = s.importId;
    await expect(s.run()).resolves.toEqual({
      outcome: "stopped",
      reason: "job_request_refused",
    });
    expect(s.state.handedOut).toBe(false);
    s.metadata.tenant_id = s.world.B;
    await expect(s.run()).rejects.toThrow("unexpected_failure");
    expect(s.settlements).toEqual([]);
  });

  it("applies Replace only for this row's marked changes and verifies the live catalog", async () => {
    const s = await reviewJobWorld();
    replaceEmployer(s);
    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.settlements).toMatchObject([
      { p_code: "replace_not_held", p_result: null },
    ]);
    expect(s.state.handedOut).toBe(false);
    expect(s.owner.locks).toHaveLength(0);
  });

  it("passes a reviewed replacement through the owner with the original revision", async () => {
    const s = await reviewJobWorld();
    replaceEmployer(s);
    s.permissions.grant(s.reviewer, "imports.replace_values", {
      tenantId: s.tenantId,
    });
    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.lines).toMatchObject([{ outcome: "filled_in", changed: true }]);
    expect(s.crm.asked).toMatchObject([
      {
        port: "replacePersonFields",
        request: { replacements: [{ field: "employer", value: "Next" }] },
      },
    ]);
    expect(s.crm.personOf(s.target).fields.get("employer")?.value).toBe("Next");
  });

  it("ignores another row's Replace and does not ask about blank cells", async () => {
    const s = await reviewJobWorld();
    s.payload.use.replace.push("employer");
    s.row.effects.push({ field: "employer", value: "   " });
    s.answers.mayEdit = (key) => key !== "employer";
    addValue(s, "tag", "One");

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.lines).toMatchObject([{ outcome: "filled_in" }]);
    expect(s.crm.asked).toMatchObject([{ port: "fillInPerson" }]);
  });

  it.each([
    "mark",
    "kind",
    "blank",
    "clear",
    "duplicate",
    "target",
    "withheld",
  ] as const)("refuses an unusable %s before hand-out", async (fault) => {
    const s = await reviewJobWorld();
    replaceEmployer(s);
    s.permissions.grant(s.reviewer, "imports.replace_values", {
      tenantId: s.tenantId,
    });

    if (fault === "mark") {
      s.payload.use.replace = [];
    }

    if (fault === "kind") {
      s.offer(
        s.payload.use.fields.map((field) => ({
          ...field,
          label: field.key,
          kind: "phone",
          required: false,
          cardinality: "single",
        })),
      );
    }

    if (fault === "blank") {
      s.row.effects[1] = { field: "employer", value: " " };
    }

    if (fault === "clear") {
      s.row.changes[0] = {
        field: "employer",
        kept: false,
        clears: true,
        result: "",
      };
    }

    if (fault === "duplicate") {
      s.row.changes.push({ field: "employer", kept: true });
    }

    if (fault === "target") {
      s.answers.revision = () => null;
    }

    if (fault === "withheld") {
      s.row.withheld_restrictions.push("no_mail");
    }

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.settlements).toMatchObject([
      {
        p_result: null,
        p_code:
          fault === "withheld"
            ? "held_row_has_closed_column"
            : "held_row_cannot_be_used",
      },
    ]);
    expect(s.state.handedOut).toBe(false);
    expect(s.owner.locks).toHaveLength(0);
  });

  it.each(["before", "during"] as const)(
    "returns only this row when sight ends %s the write",
    async (when) => {
      const s = await reviewJobWorld();
      addValue(s, "no_mail", "yes");
      addValue(s, "tag", "One");

      const hide = () => {
        s.answers.sight = () => ({ sight: "alias", alias: "Hidden" });
      };

      if (when === "before") {
        hide();
      } else {
        s.crm.hooks.after = hide;
      }

      await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
      expect(s.settlements).toMatchObject([
        { p_result: null, p_code: "person_unavailable" },
      ]);
      expect(s.owner.audits).toEqual([]);
      expect(s.lines).toEqual([]);
    },
  );

  it("rolls back restriction, binding and receipt if Replace is revoked between parts", async () => {
    const s = await reviewJobWorld();
    replaceEmployer(s);
    addSource(s);
    addValue(s, "no_mail", "yes");

    const right = s.permissions.grant(s.reviewer, "imports.replace_values", {
      tenantId: s.tenantId,
    });

    s.crm.hooks.after = () => right.revoke();
    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.settlements).toMatchObject([
      { p_result: null, p_code: "replace_not_held" },
    ]);
    expect(s.crm.personOf(s.target).restrictions.size).toBe(0);
    expect(s.bindings.saved()).toEqual([]);
    expect(s.owner.saved.size).toBe(0);
    expect(s.owner.audits).toEqual([]);
  });

  it("discards everything on a crash between ports and reports only a safe code", async () => {
    const s = await withSource();
    s.crm.hooks.after = () => {
      throw new Error("secret column content");
    };

    await expect(s.run()).rejects.toThrow("unexpected_failure");
    expectUnpublished(s);
    expect(s.reports.written()).not.toContain("secret column content");
  });

  it.each(["lease", "release"])(
    "does not publish a write after a lost %s",
    async (fault) => {
      const s = await withSource();

      if (fault === "release") {
        s.state.release = "authority_lost";
      } else {
        s.state.beforeSettle = async () => await s.workflow.expireLeases();
      }

      await expect(s.run()).resolves.toMatchObject({
        outcome: fault === "lease" ? "lease_lost" : "completed",
      });
      expectUnpublished(s);
      expect(s.lines).toEqual([]);
    },
  );

  it("publishes a committed result after a lost settlement reply and never reapplies it", async () => {
    const s = await withSource();
    s.state.afterSettle = async () => {
      throw new Error("secret column content");
    };

    await expect(s.run()).rejects.toThrow("unexpected_failure");
    expect(s.owner.audits).toHaveLength(2);
    expect(s.reports.written()).not.toContain("secret column content");
    await expectReplayedOnce(s);
  });

  it("keeps an unknown settlement pending until verified on completed replay", async () => {
    const s = await withSource();
    s.state.afterSettle = async () => {
      s.state.probeFails = true;
      throw new Error("secret column content");
    };

    await expect(s.run()).rejects.toThrow("unexpected_failure");
    await expect(s.run()).rejects.toThrow("unexpected_failure");
    expect(s.owner.locks).toHaveLength(1);
    expect(s.owner.pending.size).toBe(1);
    expectUnpublished(s);
    s.state.probeFails = false;
    await expectReplayedOnce(s);
  });

  it.each([
    "proof",
    "holder",
    "mark",
    "drift",
    "moved",
    "owner",
    "evidence",
  ] as const)(
    "keeps a shared row held after losing address %s",
    async (failure) => {
      const s = await withSource();
      shareAddress(s);

      if (failure === "proof") {
        s.state.address = undefined;
      }

      if (failure === "holder" && s.state.address) {
        s.state.address = {
          ...s.state.address,
          holder: { ...s.state.address.holder, recordId: randomUUID() },
        };
      }

      if (failure === "mark") {
        s.answers.find = () => ({ found: "nobody" });
      }

      if (failure === "drift") {
        s.crm.hooks.after = () => {
          s.answers.find = () => ({ found: "nobody" });
        };
      }

      if (failure === "evidence") {
        s.crm.hooks.after = () => {
          s.state.address = undefined;
        };
      }

      if (failure === "moved") {
        s.answers.find = () => {
          throw Object.assign(new Error("crm_people_moved"), { code: "CRM01" });
        };
      }

      if (failure === "owner") {
        s.crm.hooks.before = () => {
          throw Object.assign(new Error("crm_people_moved"), { code: "CRM01" });
        };
      }

      await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
      expect(s.settlements).toMatchObject([
        { p_code: "held_row_cannot_be_used", p_result: null },
      ]);
      expectUnpublished(s);
      expect(s.owner.shared).toEqual([]);
      expect(s.lines).toEqual([]);
    },
  );

  it("keeps the current holder and reports the omitted email on write and replay", async () => {
    const s = await withSource();
    const { email, holder } = shareAddress(s);

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    await expectReplayedOnce(s);
    expect(s.owner.shared).toEqual([s.state.address]);
    expect(s.crm.emails.get(email)).toBe(holder);
    expect(s.crm.personOf(s.target).details.map(({ field }) => field)).toEqual([
      "tag",
    ]);
    expect(s.lines).toMatchObject([{ left_out_fields: ["email"] }]);
    expect([...s.owner.saved.values()]).toContainEqual(
      expect.objectContaining({ leftOut: ["email"] }),
    );
  });

  it.each([
    "merged",
    "erased",
    "rebound",
    "missing_id",
    "different_id",
  ] as const)("does not redirect a %s source or person", async (failure) => {
    const s = await withSource();
    const other = { kind: "person", id: randomUUID() } as const;

    const source = {
      namespace: {
        tenantId: s.tenantId,
        environment: "preview",
        mode: "live",
        installation: "main",
        sourceSystem: "sitestacker",
      },
      sourceId: "D-2",
      recordFamily: "person",
    } as const;

    if (failure === "merged") {
      s.bindings.merge(s.tenantId, { kind: "person", id: s.target }, other);
    }

    if (failure === "erased") {
      s.bindings.erase(source);
    }

    if (failure === "rebound") {
      await s.bindings.owners.bindingCommand.record({
        ...source,
        bindingRole: "person_1",
        target: other,
        actorId: s.reviewer,
        runId: randomUUID(),
      });
    }

    if (failure === "missing_id") {
      s.row.has_source_id = false;
    }

    if (failure === "different_id") {
      s.payload.source_id = "D-3";
    }

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.settlements).toMatchObject([
      { p_code: "held_row_cannot_be_used", p_result: null },
    ]);
    expect(s.crm.asked).toEqual([]);
    expect(s.lines).toEqual([]);
  });

  it("discards a success from another operation, even with a completed lease", async () => {
    const s = await withSource();
    s.state.afterSettle = async () => {
      Object.assign(s.lines[0] ?? {}, { operation: randomUUID() });
      await Promise.resolve();
    };

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expectUnpublished(s);
  });

  it("verifies an unknown failure before applying under the next fence", async () => {
    const s = await withSource();
    s.state.beforeSettle = async () => {
      s.state.probeFails = true;
      throw new Error("settlement failed");
    };

    await expect(s.run()).rejects.toThrow("unexpected_failure");
    await s.workflow.expireLeases();
    await expect(s.run()).rejects.toThrow("unexpected_failure");
    expectUnpublished(s);
    s.state.probeFails = false;
    s.state.beforeSettle = async () => await Promise.resolve();

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.owner.locks.map(({ write }) => write.fence.fencingToken)).toEqual([
      1, 2,
    ]);
    expect(s.owner.audits).toHaveLength(2);
    expect(s.bindings.saved()).toHaveLength(1);
    expect(s.owner.pending.size).toBe(0);
  });

  it("releases despite an owner outcome if authority ends at evidence", async () => {
    const s = await withSource();
    addValue(s, "opted_in", "2026-04-05");
    s.crm.hooks.answer = ({ port }) =>
      port === "keepOptInEvidence" ? { outcome: "authority_lost" } : undefined;

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.settlements).toMatchObject([
      { p_code: "authority_lost", p_result: null },
    ]);
    expectUnpublished(s);
  });

  it("records a legitimate refusal after a partial write", async () => {
    const s = await withSource();
    addValue(s, "opted_in", "2026-04-05");
    s.crm.hooks.answer = ({ port }) =>
      port === "keepOptInEvidence"
        ? { outcome: "refused", code: "owner_refused" }
        : undefined;

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.lines).toMatchObject([
      {
        outcome: "filled_in",
        changed: true,
        reason_code: "owner_refused",
      },
    ]);
    expect(s.owner.audits).toHaveLength(2);
    expect(s.crm.personOf(s.target).evidence).toEqual([]);
  });

  it("signals only a current give-up against the parent import", async () => {
    const s = await withSource();
    s.state.beforeSettle = async () => {
      throw new Error("failed");
    };

    await expect(s.run()).rejects.toThrow("unexpected_failure");
    const ref = { tenantId: s.tenantId, dispatchRequestId: s.request.id };
    const client = clientOf(s.workflow);

    await s.job.onGivenUp?.(ref, client, 2);
    expect(s.reports.written()).not.toContain("M-Q19-3");
    await s.job.onGivenUp?.(ref, client, 1);
    expect(s.reports.written()).toContain("M-Q19-3");
    expect(s.reports.written()).toContain(s.importId);
    expect(s.giveUps).toMatchObject([{ p_held_token: 2 }, { p_held_token: 1 }]);
    expectUnpublished(s);
  });

  it("wakes the same ministry's next different import", async () => {
    const s = await reviewJobWorld();

    for (const tenantId of [s.world.B, s.tenantId]) {
      await s.workflow.create(
        chunkDispatchRequest({
          tenantId,
          actorId: randomUUID(),
          productArea: "imports-migration",
          subject: { type: "import", id: randomUUID() },
          planRevision: 1,
        }),
      );
    }

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.box.events).toMatchObject([
      { data: { tenantId: s.tenantId, subject: { type: "import" } } },
    ]);
  });

  it("keeps a shared address untouched when the only approved write is a tag", async () => {
    const s = await reviewJobWorld();
    shareAddress(s);
    s.state.address = undefined;
    s.row.changes = [];
    addValue(s, "tag", "One");

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.lines).toMatchObject([{ outcome: "filled_in", changed: true }]);
    expect(s.crm.personOf(s.target).details.map(({ field }) => field)).toEqual([
      "tag",
    ]);
    expect(s.owner.shared).toEqual([]);
  });

  it("requires the frozen match even for an apparently free email", async () => {
    const s = await reviewJobWorld();
    addValue(s, "email", "fresh@example.invalid");

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.settlements).toMatchObject([
      { p_code: "held_row_cannot_be_used" },
    ]);
    expect(s.state.handedOut).toBe(false);
  });

  it("rechecks a staff edit that reaches the owner before the affected part", async () => {
    const s = await withSource();
    addValue(s, "employer", "Earlier");
    s.crm.hooks.before = ({ port }) => {
      if (port === "fillInPerson") {
        s.crm.edit(s.target, "employer", "Latest");
      }
    };

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.lines).toMatchObject([
      { outcome: "kept", changed: true, saved_with_kept: true },
    ]);
    expect(s.crm.personOf(s.target).fields.get("employer")?.value).toBe(
      "Latest",
    );
  });

  it("does not publish another part once the bound target changes", async () => {
    const s = await withSource();
    s.crm.hooks.after = () => {
      s.bindings.merge(
        s.tenantId,
        { kind: "person", id: s.target },
        { kind: "person", id: randomUUID() },
      );
    };

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.settlements).toMatchObject([
      { p_code: "held_row_cannot_be_used" },
    ]);
    expectUnpublished(s);
  });

  it("claims an off switch only to release the review", async () => {
    const s = await withSource();
    await change(s.world, s.tenantId, "people_import", false);
    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.settlements).toMatchObject([{ p_code: "not_switched_on" }]);
    expect(s.owner.locks).toEqual([]);
    expect(s.state.handedOut).toBe(false);
  });

  it("pauses a paused switch before claim and again between parts", async () => {
    const s = await withSource();
    s.state.paused = true;
    await expect(s.run(4)).resolves.toMatchObject({ outcome: "paused" });
    expect(s.state.handedOut).toBe(false);
    const active = await withSource();
    active.crm.hooks.after = () => {
      active.state.paused = true;
    };

    await expect(active.run(4)).resolves.toMatchObject({ outcome: "paused" });
    expect(active.settlements).toEqual([]);
    expectUnpublished(active);
  });

  it("waits while nobody could correct a person, and goes on once somebody can", async () => {
    const s = await withSource();
    s.state.isCorrectable = false;
    await expect(s.run(4)).resolves.toMatchObject({ outcome: "paused" });
    expect(s.state.handedOut).toBe(false);
    expect(s.settlements).toEqual([]);
    expect(s.owner.locks).toEqual([]);

    s.state.isCorrectable = true;
    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.lines).toHaveLength(1);
  });

  it("rejects missing required fields already left out of the file", async () => {
    const s = await withSource();
    s.row.withheld.push("postcode");
    s.payload.left_out_fields.push("postcode");
    s.payload.required_fields.push("postcode");

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.settlements).toMatchObject([
      { p_code: "held_row_has_closed_column" },
    ]);
    expect(s.state.handedOut).toBe(false);
  });

  it("uses the completed claim to dispatch the next review row", async () => {
    const s = await withSource();
    s.state.more = true;

    await expect(s.run()).resolves.toMatchObject({
      outcome: "completed",
      next: "dispatched",
    });
    expect(s.box.events).toMatchObject([
      {
        data: {
          tenantId: s.tenantId,
          subject: { type: "import_review", id: s.reviewId },
          context: { chunk: 2, planRevision: 3 },
        },
      },
    ]);
    expect(s.lines).toHaveLength(1);
    expect(s.owner.locks).toHaveLength(1);
  });

  it("only exposes committed cached answers inside this ministry", async () => {
    const s = await withSource();

    const ask = async (tenantId: typeof s.importId) =>
      await s.owner.writesOf({
        actingPerson: { tenantId, personId: s.reviewer },
        importId: s.importId,
        identities: [`import/${s.importId}/plan/3/row/7`],
      });

    const tenant = identifier(s.tenantId);

    s.state.beforeSettle = async () => {
      await expect(ask(tenant)).resolves.toEqual([{ outcome: "not_written" }]);
    };

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    await expect(ask(tenant)).resolves.toMatchObject([
      { outcome: "written", personId: s.target },
    ]);
    await expect(ask(identifier(s.world.B))).resolves.toEqual([
      { outcome: "not_written" },
    ]);
  });

  it("compares the source ID to the same trimmed value as Confirm", async () => {
    const s = await withSource();
    s.row.effects[1] = { field: "donor", value: " D-2 " };

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect(s.bindings.saved()).toMatchObject([
      { sourceId: "D-2", target: { id: s.target } },
    ]);
  });

  it("retains a newer household chosen while the earlier restriction is pending", async () => {
    const s = await withSource();
    addValue(s, "household", "H-12");
    s.row.household_rows = 2;
    s.crm.hooks.before = ({ port }) => {
      if (port === "addToHousehold") {
        s.crm.staffSets(s.target, "household", "household", "H-44");
      }
    };

    await expect(s.run()).resolves.toMatchObject({ outcome: "completed" });
    expect([...s.crm.personOf(s.target).households]).toEqual(["H-44"]);
    expect(s.lines).toMatchObject([{ outcome: "kept", saved_with_kept: true }]);
  });
});
