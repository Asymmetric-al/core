import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { assert, describe, expect, it } from "vitest";

import { createDataToolsAccess } from "../../../../packages/api/src/admin/imports-migration/data-tools-access";
import { createHeldReview } from "../../../../packages/api/src/admin/imports-migration/held-review";
import {
  createHeldReviewJob,
  stillMatches,
} from "../../../../packages/api/src/admin/imports-migration/held-review-job";
import type { ReviewBatch } from "../../../../packages/api/src/admin/imports-migration/held-review-job";
import { openHeldReview } from "../../../../packages/api/src/admin/imports-migration/held-review-records";
import type {
  HeldRefusal,
  ReviewResult,
} from "../../../../packages/api/src/admin/imports-migration/held-review-records";
import { createImportRecords } from "../../../../packages/api/src/admin/imports-migration/import-records";
import { createReviewRecords } from "../../../../packages/api/src/admin/imports-migration/review-records";
import { openImportReview } from "../../../../packages/api/src/identity/tenant-guard";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { requestWaitingImports } from "../../../../packages/api/src/workflows/waiting-imports";
import { recordedTelemetry } from "../issue-2545/harness";
import {
  clientOf,
  deliver,
  drain as drainWorkflow,
  outbox,
} from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import { readImport, target, turnOn } from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import {
  confirmedImport,
  failingOnce,
  nextEvent,
} from "../issue-2557/job-scenarios";
import { fileOf, knownPeople, recordIdOf } from "../issue-2561/people";
import { REPLACE, replaceStage } from "../issue-2575/replace-stage";
import { boundSources } from "../issue-2569/people";
import {
  endReviewIn,
  expire,
  openDownload,
  reasonsIn,
  REVIEW_TIME,
  resumeRemaining,
  stoppedWithHeld,
  finishedWithHeld,
  listedIn,
  statesOf,
  viewOf,
} from "./expiry-scenarios";
import { giveLevel, leaveOutRow, listHeld } from "./held-review";
import { reviewOwner } from "./review-owner";

const refused = (code: string) => ({ outcome: "refused", code });

async function guard(
  s: Stage,
  { write, review, reviewId }: ReviewBatch,
): Promise<HeldRefusal | "paused" | undefined> {
  const { actingPerson, fence, origin } = write;
  const { tenantId, personId } = actingPerson;
  const { work } = s.world;

  const dispatch = (await work.requests()).find(
    ({ id }) => id === fence.dispatchRequestId,
  );

  const current = await openHeldReview(clientOf(work), {
    tenantId,
    ...fence,
  }).read();

  if (current?.outcome !== "found") {
    throw new Error("The reviewed row is no longer leased");
  }

  if (current.refusal) {
    return current.refusal;
  }

  if (
    dispatch?.subject_type !== "import_review" ||
    dispatch.subject_id !== reviewId ||
    dispatch.tenant_id !== tenantId ||
    current.acting_profile_id !== personId ||
    current.import_id !== origin.importId ||
    current.row.ordinal !== origin.row ||
    current.plan_revision !== fence.planRevision ||
    !isDeepStrictEqual(current, { ...review, was_handed_out: true })
  ) {
    throw new Error("The reviewer, hand-out or target changed");
  }

  const rights = createDataToolsAccess(s.permissions.ports);
  const manage = await rights.decideManage(actingPerson);

  if (!manage.allowed) {
    return manage.reason === "not_held" ? "authority_lost" : "paused";
  }

  if (current.replaces) {
    const replace = await rights.decide(actingPerson, {
      key: "imports.replace_values",
    });

    if (!replace.allowed) {
      return replace.reason === "not_held" ? "replace_not_held" : "paused";
    }
  }

  const id = current.row.record_id;
  const [sight] = await s.owners.sightOf(actingPerson, [id]);

  if (sight?.sight !== "seen") {
    return "person_unavailable";
  }

  if (
    s.crm.gone.has(id) ||
    !(await stillMatches(s.owners, actingPerson, current))
  ) {
    return "held_row_cannot_be_used";
  }

  const fields = current.row.effects
    .filter(({ value }) => value.trim())
    .map(({ field }) => field);

  const editable = await s.owners.mayEditFields({ actingPerson, fields });

  return fields.some((_, index) => !editable[index])
    ? "held_row_has_closed_column"
    : undefined;
}

const statusOf = async (s: Stage, importId: string) =>
  await createReviewRecords(
    openImportReview(s.caller().assignment, clientOf(s.world.work)),
    s.world.A,
  ).readHeldStatus(importId, 1);

export function describeBringIn<W extends World>(
  title: string,
  makeWorld: () => W | Promise<W>,
  committed: (
    world: W,
    batch: ReviewBatch,
    offered: ReviewResult | undefined,
  ) => Promise<boolean>,
) {
  describe(title, () => {
    const forReview = async <S extends Stage & { id: string }>(
      world: W,
      s: S,
      planRevision = 1,
    ) => {
      await s.seat("Ada Moss");
      giveLevel(s);
      const bindings = boundSources();

      const owner = reviewOwner(s, {
        bindings: bindings.owners,
        guard: async (batch) => await guard(s, batch),
        committed: async (batch, offered) =>
          await committed(world, batch, offered),
      });

      const job = createHeldReviewJob({
        owners: owner.owners,
        sources: bindings.sources,
        access: s.permissions.ports,
        registry: REGISTRY,
        telemetry: recordedTelemetry().ports,
      });

      const box = outbox();
      const commands = createHeldReview(s.ports);

      const select = async (...numbers: number[]) => {
        const page = await listHeld(s, s.id, { changes: { planRevision } });

        if (page.outcome === "refused") {
          throw new Error(page.code);
        }

        const items = numbers.map((row) => {
          const shown = page.rows.find((item) => item.row === row);
          expect(shown?.choices).toEqual(["bring_in", "leave_out"]);

          if (!shown?.previewId) {
            throw new Error("Missing preview");
          }

          return { row, previewId: shown.previewId };
        });

        return {
          importId: s.id,
          operationId: randomUUID(),
          planRevision,
          choice: "bring_in",
          items,
        };
      };

      const press = async (
        request: Awaited<ReturnType<typeof select>>,
        caller = s.caller(),
      ) => await commands.bringIn(caller, request, {});

      const start = async (request: Awaited<ReturnType<typeof select>>) => {
        const answer = await press(request);
        expect(answer).toMatchObject({ outcome: "recorded", refused: [] });

        if (answer.outcome === "refused" || !answer.job) {
          throw new Error("A new review must dispatch work");
        }

        await sendJob(answer.job, box.dispatcher);

        return answer.job;
      };

      return {
        world,
        s,
        select,
        press,
        start,
        commands,
        owner,
        box,
        run: async (event = nextEvent({ box }), work = world.work) =>
          await deliver(work, job, box, event),
        drain: async () => await drainWorkflow(world.work, job, box),
      };
    };

    const setup = async (finish = finishedWithHeld) => {
      const world = await makeWorld();
      await turnOn(world);

      return await forReview(world, await finish(world));
    };

    it("writes a held staff record as the reviewer exactly once, even after both replies are lost", async () => {
      const { world, s, select, press, start, run, owner, box } = await setup();
      const before = await readImport(s, s.id);
      const outcomes = await world.outcomes(s.id);
      const { assignment, subject } = s.caller();
      const request = await select(3);
      expect(s.crm.asked).toEqual([]);
      const job = await start(request);
      expect(job.subject.type).toBe("import_review");
      expect(job.subject.id).not.toBe(s.id);
      await expect(world.heldReviews(s.id)).resolves.toEqual([]);
      await expect(press(request)).resolves.toMatchObject({
        outcome: "existing",
        job: undefined,
        import: { revision: before.revision },
      });
      const event = nextEvent({ box });
      await expect(run(event)).resolves.toMatchObject({
        outcome: "completed",
        result: { reviewed: 1, released: 0 },
      });
      await expect(run(event)).resolves.toMatchObject({
        outcome: "completed",
        replayed: true,
      });
      await expect(
        press({ ...request, operationId: randomUUID() }),
      ).resolves.toMatchObject({ outcome: "existing", job: undefined });
      await expect(statesOf(world, s.id)).resolves.toEqual([
        [1, 3, "reviewed"],
        [1, 5, "held"],
      ]);
      await expect(world.heldReviews(s.id)).resolves.toMatchObject([
        {
          plan_revision: 1,
          row_number: 3,
          actor_id: assignment.userId,
          decision: "bring_in",
          outcome: "filled_in",
          operation_id: request.operationId,
          import_revision: before.revision,
        },
      ]);
      expect(owner.audits).toMatchObject([
        {
          port: "fillInPerson",
          request: {
            actingPerson: subject,
            origin: { kind: "import", importId: s.id, row: 3 },
            reviewedHeldRow: true,
          },
        },
      ]);
      expect(s.crm.personOf(recordIdOf("Held3x")).details).toMatchObject([
        { field: "email", values: ["held3x@file.example.org"] },
      ]);
      expect(owner.locks).toHaveLength(1);
      expect(owner.pending.size).toBe(0);
      const [batch] = owner.locks;
      assert.isDefined(batch);
      const { write } = batch;

      const obsolete = {
        ...write,
        fence: { ...write.fence, fencingToken: write.fence.fencingToken + 1 },
      };

      await expect(
        committed(
          world,
          { ...batch, write: obsolete },
          {
            row: 3,
            matched: "filled_in",
            changed: true,
          },
        ),
      ).resolves.toBe(false);
      expect(s.crm.outbox).toEqual([]);
      expect(box.events).toEqual([]);
      await expect(world.outcomes(s.id)).resolves.toEqual(outcomes);
      await expect(readImport(s, s.id)).resolves.toMatchObject({
        revision: before.revision,
        reviewSaved: true,
        broughtIn: 1,
        inReview: 1,
        plan: {
          rows: 5,
          updates: 0,
          groups: { held: 1, fill_in: 1, new: 2, left_out: 1 },
        },
      });
      await expect(listedIn(s, s.id, "fill_in")).resolves.toMatchObject({
        rows: [{ row: 3, notice: "Reviewed" }],
      });
      await expect(listedIn(s, s.id, "held")).resolves.toMatchObject({
        rows: [{ row: 5 }],
      });
      const view = await viewOf(s, s.id);
      expect(view.history).toContainEqual(
        expect.objectContaining({
          who: "Ada Moss",
          did: "Brought in held rows",
        }),
      );
      expect(view.status.code).toBe("needs_attention");
      expect(view.summary.reduce((sum, { count }) => sum + count, 0)).toBe(5);
    });

    it("admits a simultaneous retry once and keeps other work out of the same slot", async () => {
      const { world, select, press, drain, box, owner } = await setup();
      const request = await select(3);
      const other = await select(5);
      const answers = await Promise.all([press(request), press(request)]);
      expect(answers.map(({ outcome }) => outcome).toSorted()).toEqual([
        "existing",
        "recorded",
      ]);

      const jobs = answers.flatMap((answer) =>
        answer.outcome !== "refused" && answer.job ? [answer.job] : [],
      );

      expect(jobs).toHaveLength(1);
      assert.isDefined(jobs[0]);
      await expect(press(other)).resolves.toEqual(
        refused("other_import_running"),
      );
      expect(
        (await world.work.requests()).filter(
          (q) => q.subject_type === "import_review",
        ),
      ).toHaveLength(1);
      await sendJob(jobs[0], box.dispatcher);
      await drain();
      expect(owner.audits).toHaveLength(1);
    });

    it("dates reversal from the first saved review when Confirm saved nothing and never extends it", async () => {
      const world = await makeWorld();
      await turnOn(world);

      const s = await confirmedImport(
        world,
        fileOf(["Held", "Fresh", "Held"]),
        1,
        (prepared) => {
          knownPeople(prepared);
        },
      );

      s.answers.next = () => ({ outcome: "refused", code: "owner_refused" });
      await s.start();
      await s.drain();
      const { start, select, run } = await forReview(world, s);
      const records = createImportRecords(s.caller().client, world.A);
      const before = await records.read(s.id);
      assert(before.outcome === "found");
      expect(before.reversal_deadline).toBeNull();
      assert.isString(before.review_deadline);
      await start(await select(2, 4));
      await run();
      const [line] = await world.heldReviews(s.id);
      assert.isDefined(line);
      const first = await records.read(s.id);
      assert(first.outcome === "found");
      assert(first.reversal_deadline !== null);
      expect(Date.parse(first.reversal_deadline)).toBe(
        Date.parse(line.reviewed_at) + REVIEW_TIME,
      );
      expect(first.review_deadline).toBe(before.review_deadline);
      await run();
      await expect(records.read(s.id)).resolves.toMatchObject({
        reversal_deadline: first.reversal_deadline,
        review_deadline: null,
      });
    });

    it("sorts a selection and records no change and entirely kept rows without calling People", async () => {
      const { s, world, select, start, press, drain, owner } = await setup();
      s.answers.validate = ({ row }) => ({
        outcome: "accepted",
        changes: row === 3 ? [] : [{ field: "email", kept: true }],
      });
      const request = await select(5, 3);
      const job = await start(request);
      await expect(
        press({ ...request, items: request.items.toReversed() }),
      ).resolves.toMatchObject({ outcome: "existing", job: undefined });
      await expect(
        press({ ...request, items: request.items.slice(1) }),
      ).resolves.toEqual(refused("request_refused"));
      await expect(drain()).resolves.toMatchObject([
        { outcome: "completed", result: { reviewed: 1, released: 0 } },
        { outcome: "completed", result: { reviewed: 1, released: 0 } },
      ]);

      const leases = (await world.work.leases())
        .filter((lease) => lease.subject_id === job.subject.id)
        .toSorted((a, b) => a.chunk_key - b.chunk_key);

      expect(
        leases.map((lease) => [
          lease.chunk_key,
          lease.chunk_size,
          lease.status,
          lease.result,
        ]),
      ).toEqual([
        [1, 1, "completed", { reviewed: 1, released: 0 }],
        [2, 1, "completed", { reviewed: 1, released: 0 }],
      ]);
      await expect(world.heldReviews(s.id)).resolves.toMatchObject([
        { row_number: 3, outcome: "no_change" },
        { row_number: 5, outcome: "kept" },
      ]);
      await expect(readImport(s, s.id)).resolves.toMatchObject({
        broughtIn: 2,
        inReview: 0,
        reviewSaved: false,
        plan: { groups: { held: 0, no_change: 1, kept: 1 } },
      });
      expect(owner.locks).toEqual([]);
      expect(s.crm.asked).toEqual([]);
      await expect(listedIn(s, s.id, "no_change")).resolves.toMatchObject({
        rows: [{ row: 3, notice: "Reviewed" }],
      });
      await expect(listedIn(s, s.id, "kept")).resolves.toMatchObject({
        rows: [{ row: 5, notice: "Reviewed" }],
      });
      await expect(reasonsIn(await openDownload(s, s.id))).resolves.toEqual([
        ["Gone4x", "Left out"],
      ]);
    });

    it("requires a fresh preview after an edit and keeps a later staff edit alongside the approved fill", async () => {
      const { s, world, select, press, start, drain, owner } = await setup();
      const id = recordIdOf("Held3x");
      const stale = await select(3);
      s.answers.revision = () => "r2";
      s.answers.validate = () => ({
        outcome: "accepted",
        changes: [
          { field: "first_name", kept: false, result: "Held3x" },
          { field: "last_name", kept: false, result: "Reyes" },
        ],
      });
      await expect(press(stale)).resolves.toEqual(refused("changed_elsewhere"));
      const current = await select(3);
      await start(current);
      s.crm.edit(id, "last_name", "");
      s.answers.revision = () => "r3";
      await drain();
      expect(owner.audits).toMatchObject([
        { port: "fillInPerson", request: { record: { id, revision: "r1" } } },
      ]);
      expect(s.crm.personOf(id).fields.get("first_name")?.value).toBe("Held3x");
      expect(s.crm.personOf(id).fields.get("last_name")).toEqual({
        value: "",
        changedIn: 2,
      });
      await expect(world.heldReviews(s.id)).resolves.toMatchObject([
        { row_number: 3, outcome: "kept" },
      ]);
      await expect(readImport(s, s.id)).resolves.toMatchObject({
        reviewSaved: true,
        plan: { groups: { held: 1, kept: 1, fill_in: 0 } },
      });
    });

    it("separates a denied replacement from a fill and rechecks Replace for a newly admitted retry", async () => {
      const world = await makeWorld();
      const r = await replaceStage(world);

      const ana = r.people.know("Ana", {
        first_name: "Ana",
        employer: "Old place",
      });

      const ben = r.people.know("Ben", { first_name: "Ben" });
      r.s.answers.staff = (id) => id === ana || id === ben;

      const { id } = await r.plan([
        { first_name: "New" },
        { first_name: "Ana", employer: "New place" },
        { first_name: "Ben", employer: "First place" },
      ]);

      const reviewed = await r.replacing(id, "employer");
      await r.run(id);

      const { s, select, press, box, start, drain, owner } = await forReview(
        world,
        { ...r.s, id },
        reviewed.plan?.revision,
      );

      s.take(REPLACE);
      const request = await select(3, 4);
      const answer = await press(request);
      expect(answer).toMatchObject({ outcome: "recorded", refused: [3] });

      if (answer.outcome === "refused" || !answer.job) {
        throw new Error("The fill should have been admitted");
      }

      await sendJob(answer.job, box.dispatcher);
      await drain();
      expect(s.crm.personOf(ben).fields.get("employer")?.value).toBe(
        "First place",
      );
      await expect(press(request)).resolves.toMatchObject({
        outcome: "existing",
        refused: [3],
        job: undefined,
      });
      const only = await select(3);
      await expect(press(only)).resolves.toEqual(refused("replace_not_held"));
      const { personId, tenantId } = s.caller().subject;
      const grant = s.permissions.grant(personId, REPLACE, { tenantId });
      await start(only);
      grant.revoke();
      await expect(drain()).resolves.toMatchObject([
        { result: { reviewed: 0, released: 1 } },
      ]);
      expect(s.crm.personOf(ana).fields.get("employer")?.value).toBe(
        "Old place",
      );
      await expect(world.heldReviews(id)).resolves.toMatchObject([
        { row_number: 4, outcome: "filled_in" },
      ]);
      expect(owner.audits).toHaveLength(1);
    });

    it("counts an owner refusal as a final unsuccessful review, with no change to the person", async () => {
      const { s, world, start, select, press, drain } = await setup();
      const request = await select(3);
      await start(request);
      s.crm.hooks.answer = () => ({
        outcome: "refused",
        code: "owner_refused",
      });
      await expect(drain()).resolves.toMatchObject([
        { result: { reviewed: 1, released: 0 } },
      ]);
      await expect(statusOf(s, s.id)).resolves.toMatchObject({
        rows: [
          {
            row: 3,
            state: "reviewed",
            outcome: "not_filled_in",
            reason_code: "owner_refused",
          },
        ],
      });
      await expect(readImport(s, s.id)).resolves.toMatchObject({
        broughtIn: 1,
        inReview: 1,
        reviewSaved: false,
        plan: { groups: { held: 1, fill_in: 1 } },
      });
      expect(s.crm.personOf(recordIdOf("Held3x")).details).toEqual([]);
      await expect(press(request)).resolves.toMatchObject({
        outcome: "existing",
        job: undefined,
      });
      await expect(world.heldReviews(s.id)).resolves.toHaveLength(1);
    });

    it("makes unknown, foreign and unseen targets indistinguishable and rechecks sight on receipt replay", async () => {
      const { world, s, press, select, start, drain, owner } = await setup();
      giveLevel(s, "manage", world.B);
      const request = await select(3);
      const missing = refused("held_row_not_found");
      await expect(
        press({ ...request, importId: randomUUID() }),
      ).resolves.toEqual(missing);
      await expect(press(request, s.caller(world.B))).resolves.toEqual(missing);
      const sight = s.answers.sight;
      s.answers.sight = () => ({ sight: "hidden" });
      await expect(press(request)).resolves.toEqual(missing);
      expect(
        (await world.work.requests()).filter(
          (q) => q.subject_type === "import_review",
        ),
      ).toEqual([]);
      s.answers.sight = sight;
      await start(request);
      await drain();
      s.answers.sight = () => ({ sight: "hidden" });
      await expect(press(request)).resolves.toEqual(missing);
      expect(owner.audits).toHaveLength(1);
    });

    it("releases just the unseen row and needs a new operation and assessment before retrying it", async () => {
      const { world, s, press, select, start, drain, owner } = await setup();
      const request = await select(3, 5);
      await start(request);
      const sight = s.answers.sight;
      s.answers.sight = (id, viewer) =>
        id === recordIdOf("Held3x")
          ? { sight: "hidden" }
          : (sight?.(id, viewer) ?? { sight: "hidden" });
      await expect(drain()).resolves.toMatchObject([
        { result: { reviewed: 0, released: 1 } },
        { result: { reviewed: 1, released: 0 } },
      ]);
      await expect(statesOf(world, s.id)).resolves.toEqual([
        [1, 3, "held"],
        [1, 5, "reviewed"],
      ]);
      s.answers.sight = sight;
      await expect(press(request)).resolves.toMatchObject({
        outcome: "existing",
        job: undefined,
      });

      const stale = {
        ...request,
        operationId: randomUUID(),
        items: request.items.slice(0, 1),
      };

      await expect(press(stale)).resolves.toEqual(refused("changed_elsewhere"));
      const fresh = await select(3);
      expect(fresh.items).not.toEqual(stale.items);
      await start(fresh);
      await drain();
      await expect(world.heldReviews(s.id)).resolves.toMatchObject([
        { row_number: 5, operation_id: request.operationId },
        { row_number: 3, operation_id: fresh.operationId },
      ]);
      expect(
        owner.audits.map(({ request: write }) => write.origin.row),
      ).toEqual([5, 3]);
    });

    it("reserves the import slot, stops between rows, and lets another reviewer retry only the released row", async () => {
      const { s, world, select, press, start, run, commands, owner, box } =
        await setup();

      const request = await select(3, 5);
      const job = await start(request);

      const stop = () =>
        commands.stop(
          s.caller(),
          {
            importId: s.id,
            choice: "stop",
            planRevision: 1,
            requestId: job.subject.id,
          },
          {},
        );

      await expect(listHeld(s, s.id)).resolves.toMatchObject({
        rows: [
          { row: 3, choices: [], open: "own" },
          { row: 5, choices: [], open: "own" },
        ],
      });
      await expect(leaveOutRow(s, s.id, 5)).resolves.toEqual(
        refused("changed_elsewhere"),
      );
      await expect(run()).resolves.toMatchObject({ result: { reviewed: 1 } });
      const next = nextEvent({ box });
      await expect(stop()).resolves.toMatchObject({ outcome: "recorded" });
      await expect(statusOf(s, s.id)).resolves.toMatchObject({
        request_id: job.subject.id,
        rows: [
          { row: 3, state: "reviewed", outcome: "filled_in", code: null },
          { row: 5, state: "held", code: "stopped_by_person" },
        ],
      });
      await expect(world.heldReviews(s.id)).resolves.toMatchObject([
        { row_number: 3 },
      ]);
      await s.seat("Ben Okoro");
      giveLevel(s);
      await expect(
        press({
          ...request,
          operationId: randomUUID(),
          items: request.items.slice(0, 1),
        }),
      ).resolves.toEqual(refused("held_row_already_reviewed"));
      await start(await select(5));
      await expect(stop()).resolves.toEqual(refused("held_row_not_found"));
      await expect(run(next)).resolves.toMatchObject({ outcome: "stopped" });
      await expect(run()).resolves.toMatchObject({ result: { reviewed: 1 } });
      expect(
        owner.audits.map(({ request: write }) => write.actingPerson.personId),
      ).toEqual([job.facts.actorId, world.personOf(world.A)]);
      await expect(statesOf(world, s.id)).resolves.toEqual([
        [1, 3, "reviewed"],
        [1, 5, "reviewed"],
      ]);
    });

    it("lets admitted work finish after the deadline but expires a row released then", async () => {
      const { s, world, start, select, drain, owner } = await setup();
      await start(await select(3, 5));
      await endReviewIn(world, s.id, -1000);
      await expect(expire(world)).resolves.toEqual({
        expired: 0,
        finished: true,
      });
      const sight = s.answers.sight;
      s.answers.sight = (id, viewer) =>
        id === recordIdOf("Held5x")
          ? { sight: "hidden" }
          : (sight?.(id, viewer) ?? { sight: "hidden" });
      await expect(drain()).resolves.toMatchObject([
        { result: { reviewed: 1 } },
        { result: { released: 1 } },
      ]);
      await expect(statesOf(world, s.id)).resolves.toEqual([
        [1, 3, "reviewed"],
        [1, 5, "expired"],
      ]);
      await expect(readImport(s, s.id)).resolves.toMatchObject({
        broughtIn: 1,
        notReviewedInTime: 1,
        plan: { groups: { held: 0, left_out: 2, fill_in: 1 } },
      });
      expect(owner.audits).toHaveLength(1);
    });

    it("reassesses the email match under the owner lock and cannot transfer the approved write", async () => {
      const { s, world, start, select, run, owner } = await setup();
      const other = recordIdOf("Other person");
      await start(await select(3));
      s.crm.hooks.after = () => {
        s.answers.find = () => ({
          found: "one_person",
          record: { id: other, revision: "r1", firstName: "agrees" },
        });
      };

      await expect(run()).resolves.toMatchObject({
        result: { reviewed: 0, released: 1 },
      });
      await expect(statusOf(s, s.id)).resolves.toMatchObject({
        rows: [{ row: 3, state: "held", code: "held_row_cannot_be_used" }],
      });
      expect(s.crm.asked).toHaveLength(1);
      expect(s.crm.personOf(recordIdOf("Held3x")).details).toEqual([]);
      expect(s.crm.personOf(other).details).toEqual([]);
      expect(owner.audits).toEqual([]);
      await expect(world.heldReviews(s.id)).resolves.toEqual([]);
    });

    it("rolls back staged People changes if the reviewer loses field access inside the owner lock", async () => {
      const { s, world, start, select, run, owner } = await setup();
      await start(await select(3));
      s.crm.hooks.after = () => {
        s.answers.mayEdit = (field) => field !== "email";
      };

      await expect(run()).resolves.toMatchObject({
        result: { reviewed: 0, released: 1 },
      });
      expect(s.crm.asked).toHaveLength(1);
      expect(s.crm.personOf(recordIdOf("Held3x")).details).toEqual([]);
      expect(owner.saved.size).toBe(0);
      await expect(statusOf(s, s.id)).resolves.toMatchObject({
        rows: [{ row: 3, state: "held", code: "held_row_has_closed_column" }],
      });
      expect(owner.audits).toEqual([]);
      await expect(world.heldReviews(s.id)).resolves.toEqual([]);
      await expect(listHeld(s, s.id)).resolves.toMatchObject({
        rows: [
          {
            row: 3,
            blocked: "held_row_has_closed_column",
            choices: ["leave_out"],
          },
          { row: 5, blocked: "held_row_has_closed_column" },
        ],
      });
    });

    it("releases the whole selection if the original reviewer has lost the assignment", async () => {
      const { world, s, start, select, drain, owner } = await setup();
      await start(await select(3, 5));
      await world.endAssignment(world.A);
      await s.seat("Ben Okoro");
      giveLevel(s);
      await expect(drain()).resolves.toMatchObject([
        { result: { reviewed: 0, released: 2 } },
      ]);
      expect(owner.locks).toEqual([]);
      await expect(world.heldReviews(s.id)).resolves.toEqual([]);
      await expect(listHeld(s, s.id)).resolves.toMatchObject({
        rows: [
          { row: 3, choices: ["bring_in", "leave_out"] },
          { row: 5, choices: ["bring_in", "leave_out"] },
        ],
      });
    });

    it("discards a staged write when the lease expires at settlement and retries under a new token", async () => {
      const { world, s, start, select, run, box, owner } = await setup();
      await start(await select(3));
      const event = nextEvent({ box });
      const work = world.work;
      await expect(
        run(event, {
          ...work,
          rpc: async (name, args) => {
            if (name === "settle_held_review") {
              await work.expireLeases();
            }

            return await work.rpc(name, args);
          },
        }),
      ).resolves.toMatchObject({ outcome: "lease_lost" });
      await expect(world.heldReviews(s.id)).resolves.toEqual([]);
      expect(s.crm.personOf(recordIdOf("Held3x")).details).toEqual([]);
      expect(owner.audits).toEqual([]);
      await expect(run(event)).resolves.toMatchObject({
        result: { reviewed: 1, released: 0 },
      });
      expect(owner.locks).toHaveLength(2);
      const [first, second] = owner.locks;
      assert.isDefined(first);
      assert.isDefined(second);
      expect(second.write.fence.fencingToken).toBeGreaterThan(
        first.write.fence.fencingToken,
      );
      expect(owner.audits).toHaveLength(1);
      await expect(world.heldReviews(s.id)).resolves.toHaveLength(1);
    });

    it("verifies a committed line after the settlement reply is lost and replays without writing twice", async () => {
      const { world, s, start, select, run, box, owner } = await setup();
      await start(await select(3));
      const event = nextEvent({ box });
      await expect(
        run(event, failingOnce(world.work, "settle_held_review", "after")),
      ).rejects.toThrow("unexpected_failure");
      await expect(world.heldReviews(s.id)).resolves.toHaveLength(1);
      expect(owner.audits).toHaveLength(1);
      await expect(run(event)).resolves.toMatchObject({
        outcome: "completed",
        replayed: true,
      });
      expect(owner.locks).toHaveLength(1);
      expect(owner.audits).toHaveLength(1);
      expect(s.crm.personOf(recordIdOf("Held3x")).details).toHaveLength(1);
    });

    it("recovers a dead review dispatch without releasing the next review of the same row", async () => {
      const { s, world, start, select, box, owner, run } = await setup();
      const job = await start(await select(3));
      nextEvent({ box });
      await world.work.setRequest(job.dispatchRequestId, {
        status: "dead_letter",
        lease_expires_at: null,
      });

      const scan = async () =>
        await requestWaitingImports({
          client: clientOf(world.work),
          dispatcher: box.dispatcher,
          telemetry: recordedTelemetry().ports,
        });

      await expect(scan()).resolves.toEqual({ requested: 0, failed: 0 });
      await expect(statusOf(s, s.id)).resolves.toMatchObject({
        rows: [{ row: 3, state: "held", code: "repeated_failure" }],
      });
      await start(await select(3));
      await expect(scan()).resolves.toEqual({ requested: 0, failed: 0 });
      await expect(run()).resolves.toMatchObject({ result: { reviewed: 1 } });
      expect(owner.audits).toHaveLength(1);
      await expect(world.heldReviews(s.id)).resolves.toHaveLength(1);
    });

    it("blocks Resume during an open review and replays the admission revision after Resume and the completion after sweep", async () => {
      const { s, world, start, press, select, run, box, owner } =
        await setup(stoppedWithHeld);

      const before = await readImport(s, s.id);
      const request = await select(104);
      await start(request);
      await expect(
        s.commands.resume(s.caller(), target(before)),
      ).resolves.toEqual(refused("other_import_running"));
      const event = nextEvent({ box });
      await expect(run(event)).resolves.toMatchObject({
        result: { reviewed: 1 },
      });
      await resumeRemaining(s);
      await s.drain();
      expect((await readImport(s, s.id)).revision).toBeGreaterThan(
        before.revision,
      );
      await expect(press(request)).resolves.toMatchObject({
        outcome: "existing",
        job: undefined,
        import: { revision: before.revision },
      });
      await world.sweepRows(s.id);
      await expect(press(request)).resolves.toEqual(
        refused("held_row_not_found"),
      );
      await expect(run(event)).resolves.toMatchObject({
        outcome: "completed",
        replayed: true,
      });
      expect(owner.locks).toHaveLength(1);
      expect(owner.audits).toHaveLength(1);
    });
  });
}
