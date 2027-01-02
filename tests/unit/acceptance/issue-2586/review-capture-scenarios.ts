import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { turnOn } from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import { failingOnce, nextEvent } from "../issue-2557/job-scenarios";
import { recordIdOf } from "../issue-2561/people";
import { replaceStage } from "../issue-2575/replace-stage";
import { finishedWithHeld } from "../issue-2579/expiry-scenarios";
import { reviewStage } from "../issue-2579/review-stage";
import type { Committed } from "../issue-2579/review-stage";

const HELD = recordIdOf("Held3x");

export function describeReviewCapture<Given extends World>(
  title: string,
  makeWorld: () => Promise<Given> | Given,
  committed: Committed<Given>,
) {
  describe(title, () => {
    const withHeldRows = async () => {
      const world = await makeWorld();
      await turnOn(world);
      const s = await finishedWithHeld(world);
      const imported = await world.captured(s.id);

      return { ...(await reviewStage(world, s, committed)), imported };
    };

    it("is kept under the reviewer, after what the import itself changed", async () => {
      const { world, s, imported, select, start, drain } = await withHeldRows();
      const { userId } = s.caller().assignment;
      await start(await select(3));
      await drain();

      const { counts, effects } = await world.captured(s.id);
      const own = effects.slice(imported.effects.length);

      expect(counts).toEqual([
        { row_number: 2, captured_effects: 1 },
        { row_number: 3, captured_effects: own.length },
        { row_number: 6, captured_effects: 1 },
      ]);
      expect(effects.slice(0, imported.effects.length)).toEqual(
        imported.effects,
      );
      expect(own).toMatchObject([
        {
          row_number: 3,
          ordinal: 1,
          part: "fill_in",
          kind: "contact_added",
          record_id: HELD,
          field_key: "email",
          stays: false,
          written_in: "held_review",
          written_by: userId,
          before: null,
        },
      ]);
      expect(imported.effects.map((each) => each.written_by)).not.toContain(
        userId,
      );
    });

    it("is kept with the value that it replaced, which stands nowhere else", async () => {
      const world = await makeWorld();
      const r = await replaceStage(world);
      const marker = `m${randomUUID()}`;
      const ana = r.people.know("Ana");
      r.s.crm.edit(ana, "employer", `${marker}-before`);
      const write = r.s.crm.personOf(ana).marks.get("field/employer");
      r.s.answers.staff = (id) => id === ana;

      const { id } = await r.plan([
        { first_name: "New" },
        { first_name: "Ana", employer: `${marker}-after` },
      ]);

      const { plan } = await r.replacing(id, "employer");
      await r.run(id);

      const { select, start, drain, box, telemetry } = await reviewStage(
        world,
        { ...r.s, id },
        committed,
        plan?.revision,
      );

      await start(await select(3));
      const sent = structuredClone(box.events);
      const answers = await drain();
      const { effects } = await world.captured(id);

      expect(write).toBeDefined();
      expect(effects).toMatchObject([
        { row_number: 2, kind: "person_created", written_in: "import" },
        {
          row_number: 3,
          part: "fill_in",
          kind: "field_replaced",
          record_id: ana,
          field_key: "employer",
          written_in: "held_review",
          before: {
            state: "value",
            type: "text",
            value: `${marker}-before`,
            write_id: write,
          },
        },
      ]);

      const told = JSON.stringify([
        sent,
        answers,
        telemetry.emitted,
        await world.work.requests(),
        await world.work.leases(),
        await world.heldReviews(id),
      ]);

      expect(told).toContain(id);
      expect(told).not.toContain(marker);
    });

    it("counts to zero for a row that changed nothing or was refused", async () => {
      const { world, s, imported, select, start, drain } = await withHeldRows();

      s.answers.validate = ({ row }) => ({
        outcome: "accepted",
        changes:
          row === 3
            ? []
            : [{ field: "email", kept: false, result: "held5x@example.org" }],
      });

      s.crm.hooks.answer = () => ({
        outcome: "refused",
        code: "owner_refused",
      });

      await start(await select(3, 5));
      await drain();

      await expect(world.heldReviews(s.id)).resolves.toMatchObject([
        { row_number: 3, outcome: "no_change" },
        { row_number: 5, outcome: "not_filled_in" },
      ]);
      await expect(world.captured(s.id)).resolves.toEqual({
        counts: [
          { row_number: 2, captured_effects: 1 },
          { row_number: 3, captured_effects: 0 },
          { row_number: 5, captured_effects: 0 },
          { row_number: 6, captured_effects: 1 },
        ],
        effects: imported.effects,
      });
    });

    it("is not kept for a row that goes back to the held rows", async () => {
      const { world, s, imported, select, start, drain } = await withHeldRows();
      await start(await select(3));
      s.answers.sight = () => ({ sight: "hidden" });

      await expect(drain()).resolves.toMatchObject([
        { result: { reviewed: 0, released: 1 } },
      ]);
      await expect(world.captured(s.id)).resolves.toEqual(imported);
    });

    it("is kept with the row and the person, or none of the three", async () => {
      const { world, s, imported, select, start, run, box } =
        await withHeldRows();

      await start(await select(3));
      const event = nextEvent({ box });
      await world.failEffects(true);

      await expect(run(event)).rejects.toThrow();
      expect(s.crm.personOf(HELD).details).toEqual([]);
      await expect(world.heldReviews(s.id)).resolves.toEqual([]);
      await expect(world.captured(s.id)).resolves.toEqual(imported);

      await world.failEffects(false);
      await world.work.expireLeases();

      await expect(run(event)).resolves.toMatchObject({
        result: { reviewed: 1, released: 0 },
      });
      expect(s.crm.personOf(HELD).details).toHaveLength(1);
      await expect(world.heldReviews(s.id)).resolves.toHaveLength(1);

      const { effects } = await world.captured(s.id);

      expect(effects.map(({ kind }) => kind)).toEqual([
        ...imported.effects.map(({ kind }) => kind),
        "contact_added",
      ]);
    });

    it("is kept once when the answer gets lost", async () => {
      const { world, s, select, start, run, box } = await withHeldRows();
      await start(await select(3));
      const event = nextEvent({ box });

      await expect(
        run(event, failingOnce(world.work, "settle_held_review", "after")),
      ).rejects.toThrow("unexpected_failure");

      const once = await world.captured(s.id);
      expect(once.effects.map(({ row_number: row }) => row)).toEqual([2, 6, 3]);

      await expect(run(event)).resolves.toMatchObject({ replayed: true });
      await expect(world.captured(s.id)).resolves.toEqual(once);
    });
  });
}
