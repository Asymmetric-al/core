import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { expect, it } from "vitest";

import { guideOrg } from "../issue-2147/starting-guide-harness";
import {
  blockedBy,
  inTx,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  DAYS,
  OPERATIONS,
  TABLE,
  age,
  first,
  offered,
  openReadOnly,
  read,
  refusedSave,
  reserve,
  rows,
  save,
  setPeriod,
  stored,
} from "./private-check-in-harness";
import type { WithWriters } from "./private-check-in-harness";

const PERSON = "👩🏽‍⚕️";
const ACCENT = "e\u0301";

export function registerWritingTests(db: Client, withWriters: WithWriters) {
  it("the migration sets no period, and without one nothing can be written (AC28-C33-05)", async () => {
    await role(db, null);
    expect(
      (await db.query("select * from private.check_in_draft_period")).rows,
    ).toEqual([]);

    await inTx(db, async () => {
      const { missionary, tenant } = await guideOrg(db);
      await expect(offered(db, missionary)).resolves.toBe(false);
      await expect(read(db, missionary)).resolves.toEqual({
        outcome: "not_offered",
      });
      await expect(save(db, missionary, "Hello", null)).resolves.toEqual({
        outcome: "not_offered",
      });
      await expect(save(db, missionary, "", null)).resolves.toEqual({
        outcome: "not_offered",
      });
      await expect(rows(db, tenant)).resolves.toEqual([]);

      await setPeriod(db, DAYS);
      await expect(offered(db, missionary)).resolves.toBe(true);
      await expect(read(db, missionary)).resolves.toEqual({
        outcome: "offered",
        days: DAYS,
        draft: null,
      });
      await expect(rows(db, tenant)).resolves.toEqual([]);
    });
  });

  it("replays only the current reservation and never clears stored writing by reserving", async () => {
    await inTx(db, async () => {
      const { missionary, tenant } = await guideOrg(db);
      await setPeriod(db, DAYS);
      await expect(save(db, missionary, "No base", null)).resolves.toEqual({
        outcome: "conflict",
        days: DAYS,
        draft: null,
        operation_id: null,
      });
      await expect(rows(db, tenant)).resolves.toEqual([]);
      const reservation = randomUUID();
      const revision = await reserve(db, missionary, reservation);
      const marker = await stored(db, missionary);
      expect(marker).toMatchObject({
        body: "",
        revision,
        operation_id: reservation,
        expected_revision: null,
      });
      expect(marker.kept_until.getTime() - marker.saved_at.getTime()).toBe(
        DAYS * 86_400_000,
      );
      await expect(reserve(db, missionary, reservation)).resolves.toBe(
        revision,
      );
      await expect(read(db, missionary)).resolves.toEqual({
        outcome: "offered",
        days: DAYS,
        draft: null,
        blank_revision: revision,
      });

      const conflict = {
        outcome: "conflict",
        days: DAYS,
        draft: null,
        blank_revision: revision,
        operation_id: reservation,
      };

      await expect(save(db, missionary, "", null)).resolves.toEqual(conflict);
      await expect(
        save(db, missionary, "Changed command", revision, reservation),
      ).resolves.toEqual(conflict);
      await expect(stored(db, missionary)).resolves.toEqual(marker);
      const operation = randomUUID();

      const saved = await save(db, missionary, "Private", revision, operation);

      expect(saved.outcome).toBe("saved");
      expect(saved).not.toHaveProperty("blank_revision");
      await expect(
        save(db, missionary, "", null, reservation),
      ).resolves.toEqual({
        outcome: "conflict",
        days: DAYS,
        draft: saved.draft,
        operation_id: operation,
      });
      expect((await read(db, missionary)).draft).toEqual(saved.draft);
    });
  });

  it("keeps the reservation deadline through a period change and never offers an empty row while disabled", async () => {
    await inTx(db, async () => {
      const { missionary } = await guideOrg(db);
      await setPeriod(db, DAYS);
      const operation = randomUUID();
      const revision = await reserve(db, missionary, operation);
      await age(db, missionary, "89 days");
      const marker = await stored(db, missionary);
      await setPeriod(db, 7);
      await expect(reserve(db, missionary, operation)).resolves.toBe(revision);
      await expect(read(db, missionary)).resolves.toEqual({
        outcome: "offered",
        days: 7,
        draft: null,
        blank_revision: revision,
      });
      await setPeriod(db, null);
      await expect(offered(db, missionary)).resolves.toBe(false);
      await expect(read(db, missionary)).resolves.toEqual({
        outcome: "not_offered",
      });
      await expect(reserve(db, missionary, operation)).resolves.toBe(revision);
      await expect(save(db, missionary, "", null)).resolves.toEqual({
        outcome: "not_offered",
      });
      await expect(save(db, missionary, "New", revision)).resolves.toEqual({
        outcome: "not_offered",
      });
      await expect(stored(db, missionary)).resolves.toEqual(marker);
      await age(db, missionary, "1 day");
      await expect(save(db, missionary, "", null, operation)).resolves.toEqual({
        outcome: "not_offered",
      });
    });
  });

  it.each([0, -1, 3661])("refuses a period of %i days", async (days) => {
    await inTx(db, async () => {
      await expect(setPeriod(db, days)).rejects.toMatchObject({
        code: "23514",
      });
    });
  });

  it("keeps plain text with its line breaks, needs no coach, question or title, and says until when it is kept (AC28-C30-01, AC28-C33-04)", async () => {
    await inTx(db, async () => {
      const { missionary, tenant } = await guideOrg(db);
      await setPeriod(db, DAYS);

      const body = "Tired this week.\n\n<b>Not bold</b>\t& https://example.org";

      const saved = await save(
        db,
        missionary,
        body,
        await reserve(db, missionary),
      );

      assert.ok(saved.draft);
      expect(saved.outcome).toBe("saved");
      expect(saved.draft.body).toBe(body);
      expect(
        Date.parse(saved.draft.kept_until) - Date.parse(saved.draft.saved_at),
      ).toBe(DAYS * 86_400_000);
      await expect(read(db, missionary)).resolves.toEqual({
        outcome: "offered",
        days: DAYS,
        draft: saved.draft,
      });
      await expect(rows(db, tenant)).resolves.toEqual([
        { user_id: missionary.user, body },
      ]);
    });
  });

  it("moves the date with new text only: the same text again is saved and moves no date", async () => {
    await inTx(db, async () => {
      const { missionary } = await guideOrg(db);
      await setPeriod(db, DAYS);
      const written = await first(db, missionary, "One");
      const operation = randomUUID();

      const again = await save(
        db,
        missionary,
        "One",
        written.revision,
        operation,
      );

      assert.ok(again.draft);
      const { draft } = again;
      expect(draft).toEqual({ ...written, revision: draft.revision });
      expect(draft.revision).not.toBe(written.revision);

      for (const expected of [written.revision, null, randomUUID()]) {
        await expect(save(db, missionary, "One", expected)).resolves.toEqual({
          outcome: "conflict",
          days: DAYS,
          draft,
          operation_id: operation,
        });
      }

      const next = await save(db, missionary, "Two", draft.revision);
      expect(next.outcome).toBe("saved");
      expect(next.draft?.revision).not.toBe(draft.revision);
      expect(next.draft?.saved_at).not.toBe(draft.saved_at);
    });
  });

  it("overwrites no newer text: an older revision gets the stored text back and changes nothing (AC28-C30-03)", async () => {
    await inTx(db, async () => {
      const { missionary, tenant } = await guideOrg(db);
      await setPeriod(db, DAYS);
      const old = await first(db, missionary, "On the phone");

      const operation = randomUUID();

      const newer = await save(
        db,
        missionary,
        "On the laptop",
        old.revision,
        operation,
      );

      for (const [body, expected] of [
        ["Late, from the phone", old.revision],
        ["Written as if there were none", null],
        ["", old.revision],
      ] as const) {
        await expect(save(db, missionary, body, expected)).resolves.toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: newer.draft,
          operation_id: operation,
        });
      }

      await expect(rows(db, tenant)).resolves.toEqual([
        { user_id: missionary.user, body: "On the laptop" },
      ]);
    });
  });

  it("brings back nothing the writer took out: a save that arrives after the text was saved again meets a conflict (AC28-C30-03)", async () => {
    await inTx(db, async () => {
      const { missionary, tenant } = await guideOrg(db);
      await setPeriod(db, DAYS);
      const { revision } = await first(db, missionary, "Kept");
      const operation = randomUUID();
      const again = await save(db, missionary, "Kept", revision, operation);

      await expect(
        save(db, missionary, "Kept, and a sentence taken out", revision),
      ).resolves.toEqual({
        outcome: "conflict",
        days: DAYS,
        draft: again.draft,
        operation_id: operation,
      });
      await expect(rows(db, tenant)).resolves.toEqual([
        { user_id: missionary.user, body: "Kept" },
      ]);
    });
  });

  it("rejects delayed first text and stale reservations after another device wrote and cleared", async () => {
    await inTx(db, async () => {
      const { missionary } = await guideOrg(db);
      await setPeriod(db, DAYS);
      const reservation = randomUUID();
      const base = await reserve(db, missionary, reservation);

      const { draft: old } = await save(
        db,
        missionary,
        "From the laptop",
        base,
      );

      assert.ok(old);
      const cleared = randomUUID();
      await save(db, missionary, "", old.revision, cleared);
      const marker = await stored(db, missionary);

      const conflict = {
        outcome: "conflict",
        days: DAYS,
        draft: null,
        blank_revision: marker.revision,
        operation_id: cleared,
      };

      for (const operation of [reservation, randomUUID(), cleared]) {
        await expect(
          save(db, missionary, "", null, operation),
        ).resolves.toEqual(conflict);
      }

      for (const expected of [null, base, old.revision]) {
        await expect(save(db, missionary, "Late", expected)).resolves.toEqual(
          conflict,
        );
      }

      expect(marker.revision).not.toBe(base);
      await expect(stored(db, missionary)).resolves.toEqual(marker);
    });
  });

  it("refuses a lost reservation reply after a second tab reads its blank, writes and clears (AC28-C30-03)", async () => {
    await withWriters(async (one, two, writer) => {
      const lost = randomUUID();
      await one.query("BEGIN");
      await save(one, writer, "", null, lost);
      await one.query("COMMIT");

      const opened = await openReadOnly(two, writer);
      assert.ok(opened.blank_revision);
      expect(opened.draft).toBeNull();
      await two.query("BEGIN");

      const { draft } = await save(
        two,
        writer,
        "On the laptop",
        opened.blank_revision,
      );

      assert.ok(draft);
      const operation = randomUUID();
      const cleared = await save(two, writer, "", draft.revision, operation);
      assert.ok(cleared.blank_revision);
      expect(cleared.outcome).toBe("saved");
      expect(cleared.blank_revision).not.toBe(opened.blank_revision);
      await two.query("COMMIT");

      const marker = await stored(db, writer);
      await one.query("BEGIN");
      await expect(save(one, writer, "", null, lost)).resolves.toEqual({
        outcome: "conflict",
        days: DAYS,
        draft: null,
        blank_revision: cleared.blank_revision,
        operation_id: operation,
      });
      await one.query("COMMIT");
      await expect(stored(db, writer)).resolves.toEqual(marker);
      const fresh = await openReadOnly(two, writer);
      assert.ok(fresh.blank_revision);
      expect(fresh).toEqual({
        outcome: "offered",
        days: DAYS,
        draft: null,
        blank_revision: cleared.blank_revision,
      });
      await two.query("BEGIN");
      await expect(
        save(two, writer, "Fresh writing", fresh.blank_revision),
      ).resolves.toMatchObject({
        outcome: "saved",
        draft: { body: "Fresh writing" },
      });
      await two.query("COMMIT");
    });
  });

  it("never treats equal text as proof of a lost save after another device wrote it", async () => {
    await inTx(db, async () => {
      const { missionary } = await guideOrg(db);
      await setPeriod(db, DAYS);
      const old = await first(db, missionary, "Before");
      const lost = randomUUID();
      const newer = randomUUID();
      const mine = await save(db, missionary, "After", old.revision, lost);
      assert.ok(mine.draft);

      const theirs = await save(
        db,
        missionary,
        "After",
        mine.draft.revision,
        newer,
      );

      await expect(
        save(db, missionary, "After", old.revision, lost),
      ).resolves.toEqual({
        outcome: "conflict",
        days: DAYS,
        draft: theirs.draft,
        operation_id: newer,
      });
      expect((await read(db, missionary)).draft).toEqual(theirs.draft);
    });
  });

  it("rejects a lost operation after the text changes from A to B and back to A", async () => {
    await inTx(db, async () => {
      const { missionary } = await guideOrg(db);
      await setPeriod(db, DAYS);
      const base = await reserve(db, missionary);
      const lost = randomUUID();
      const latest = randomUUID();
      const firstA = await save(db, missionary, "A", base, lost);
      assert.ok(firstA.draft);
      const b = await save(db, missionary, "B", firstA.draft.revision);
      assert.ok(b.draft);
      const lastA = await save(db, missionary, "A", b.draft.revision, latest);
      assert.ok(lastA.draft);
      expect(lastA.draft.revision).not.toBe(firstA.draft.revision);
      await expect(save(db, missionary, "A", base, lost)).resolves.toEqual({
        outcome: "conflict",
        days: DAYS,
        draft: lastA.draft,
        operation_id: latest,
      });
      await expect(
        save(db, missionary, "", firstA.draft.revision),
      ).resolves.toEqual({
        outcome: "conflict",
        days: DAYS,
        draft: lastA.draft,
        operation_id: latest,
      });
    });
  });

  it("sees a disable committed while waiting for the writer lock", async () => {
    await withWriters(async (one, two, writer) => {
      await one.query("BEGIN");
      const old = await first(one, writer, "Before");
      await one.query("COMMIT");
      await one.query("BEGIN");
      await one.query(
        "select pg_advisory_xact_lock(hashtextextended('check_in_draft:' || $1 || ':' || $2, 0))",
        [writer.tenant, writer.user],
      );
      await two.query("BEGIN");
      const pid = await pidOf(two);
      const waiting = save(two, writer, "Late", old.revision);
      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await setPeriod(one, null);
      await one.query("COMMIT");
      await expect(waiting).resolves.toEqual({ outcome: "not_offered" });
      await two.query("COMMIT");
      await expect(rows(db, writer.tenant)).resolves.toEqual([
        { user_id: writer.user, body: "Before" },
      ]);
    });
  });

  it("erases the text on clear and replays only the last clear, even when two devices both cleared", async () => {
    await inTx(db, async () => {
      const { missionary } = await guideOrg(db);
      await setPeriod(db, DAYS);
      const old = await first(db, missionary, "To be deleted");
      await age(db, missionary, "89 days");
      const before = await stored(db, missionary);
      const mine = randomUUID();
      const theirs = randomUUID();
      const replay = () => save(db, missionary, "", old.revision, mine);
      const deleted = await replay();
      const cleared = await stored(db, missionary);
      expect(deleted).toEqual({
        outcome: "saved",
        days: DAYS,
        draft: null,
        blank_revision: cleared.revision,
      });
      expect(cleared).toEqual({
        ...before,
        body: "",
        revision: cleared.revision,
        operation_id: mine,
        expected_revision: old.revision,
      });
      expect(cleared.revision).not.toBe(old.revision);
      await expect(read(db, missionary)).resolves.toEqual({
        ...deleted,
        outcome: "offered",
      });
      await expect(replay()).resolves.toEqual(deleted);
      await expect(stored(db, missionary)).resolves.toEqual(cleared);
      const again = await save(db, missionary, "", cleared.revision, theirs);
      const second = await stored(db, missionary);
      expect(again).toEqual({ ...deleted, blank_revision: second.revision });
      expect(second.revision).not.toBe(cleared.revision);
      expect(second.kept_until).toEqual(before.kept_until);
      await expect(replay()).resolves.toEqual({
        outcome: "conflict",
        days: DAYS,
        draft: null,
        blank_revision: second.revision,
        operation_id: theirs,
      });

      const { draft: fresh } = await save(
        db,
        missionary,
        "A new one",
        second.revision,
      );

      assert.ok(fresh);
      await expect(
        save(db, missionary, "Written before", old.revision),
      ).resolves.toMatchObject({
        outcome: "conflict",
        days: DAYS,
        draft: fresh,
      });
    });
  });

  it("recovers the exact operation once, and refuses a different body or base under that identity", async () => {
    await inTx(db, async () => {
      const { missionary } = await guideOrg(db);
      await setPeriod(db, DAYS);
      const base = await reserve(db, missionary);
      const operation = randomUUID();
      const send = () => save(db, missionary, "Kept", base, operation);
      const accepted = await send();
      assert.ok(accepted.draft);
      expect(accepted.outcome).toBe("saved");
      const current = accepted.draft.revision;
      expect(current).not.toBe(base);
      const receipt = await stored(db, missionary);
      expect(receipt).toMatchObject({
        operation_id: operation,
        expected_revision: base,
      });
      await expect(send()).resolves.toEqual(accepted);

      for (const [body, expected] of [
        ["Different", base],
        ["Kept", current],
        ["Different", current],
        ["", current],
      ] as const) {
        await expect(
          save(db, missionary, body, expected, operation),
        ).resolves.toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: accepted.draft,
          operation_id: operation,
        });
      }

      await expect(stored(db, missionary)).resolves.toEqual(receipt);
      await expect(
        refusedSave(db, missionary, "", current, missionary.tenant, null),
      ).resolves.toMatchObject({ code: "22023" });
      await expect(stored(db, missionary)).resolves.toEqual(receipt);
    });
  });

  it("rejects a lost operation ID even against the latest revision after another device saves (AC28-Q12-03)", async () => {
    await withWriters(async (one, two, writer) => {
      const lost = randomUUID();
      const latest = randomUUID();
      await one.query("BEGIN");
      const base = await reserve(one, writer);
      const firstSave = await save(one, writer, "Phone", base, lost);
      assert.ok(firstSave.draft);
      await one.query("COMMIT");

      await two.query("BEGIN");
      const expected = firstSave.draft.revision;
      const updated = await save(two, writer, "Laptop", expected, latest);
      assert.ok(updated.draft);
      await two.query("COMMIT");

      const receipt = await stored(db, writer);
      await one.query("BEGIN");

      for (const body of ["Changed", "Phone", "Laptop", ""]) {
        await expect(
          save(one, writer, body, receipt.revision, lost),
        ).resolves.toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: updated.draft,
          operation_id: latest,
        });
      }

      await expect(
        save(one, writer, "Laptop", expected, latest),
      ).resolves.toEqual(updated);
      await one.query("COMMIT");
      await expect(stored(db, writer)).resolves.toEqual(receipt);
    });
  });

  it("keeps the draft row fixed in size and expires superseded IDs during active writing", async () => {
    await inTx(db, async () => {
      const { missionary } = await guideOrg(db);
      await setPeriod(db, DAYS);
      const oldest = randomUUID();
      const original = await first(db, missionary, "One", oldest);

      const size = async () => {
        await role(db, null);

        const result = await db.query<{ bytes: number }>(
          `select pg_column_size(d) as bytes from ${TABLE} d where user_id = $1`,
          [missionary.user],
        );

        return result.rows[0]?.bytes;
      };

      const before = await size();
      const clear = randomUUID();
      const blank = await save(db, missionary, "", original.revision, clear);
      assert.ok(blank.blank_revision);
      const recent = randomUUID();

      const next = await save(
        db,
        missionary,
        "Two",
        blank.blank_revision,
        recent,
      );

      assert.ok(next.draft);
      await expect(size()).resolves.toBe(before);

      const receipts = async () => {
        await role(db, null);

        const result = await db.query<{ operation_id: string }>(
          `select operation_id from ${OPERATIONS} where user_id = $1`,
          [missionary.user],
        );

        return result.rows.map(({ operation_id }) => operation_id);
      };

      await expect(receipts()).resolves.toHaveLength(3);

      const expired = await db.query(
        `update ${OPERATIONS} set expires_at = now() - interval '1 day'
            where user_id = $1 and expires_at = $2`,
        [missionary.user, original.kept_until],
      );

      expect(expired.rowCount).toBe(2);
      const changed = await save(db, missionary, "Now", next.draft.revision);
      assert.ok(changed.draft);
      await expect(receipts()).resolves.toContain(recent);
      await expect(receipts()).resolves.not.toContain(oldest);
      await expect(receipts()).resolves.not.toContain(clear);
      await expect(
        save(db, missionary, "", changed.draft.revision, recent),
      ).resolves.toMatchObject({
        outcome: "conflict",
        draft: changed.draft,
      });
      await expect(
        save(db, missionary, "New", changed.draft.revision, oldest),
      ).resolves.toMatchObject({
        outcome: "saved",
      });
      await expect(size()).resolves.toBe(before);
    });
  });

  it("recovers a committed save on another connection after a lost reply, without moving the deadline", async () => {
    await withWriters(async (one, two, writer) => {
      await one.query("BEGIN");
      const base = await reserve(one, writer);
      const operation = randomUUID();
      await save(one, writer, "Before", base, operation);
      await one.query("COMMIT");

      const receipt = await stored(db, writer);
      expect(receipt.operation_id).toBe(operation);
      await setPeriod(db, 7);
      await two.query("BEGIN");
      const current = await read(two, writer);
      expect(current.days).toBe(7);
      const replay = () => save(two, writer, "Before", base, operation);

      const recovered = {
        outcome: "saved",
        days: DAYS,
        draft: current.draft,
      };

      await expect(replay()).resolves.toEqual(recovered);
      await two.query("COMMIT");
      await setPeriod(db, null);
      await two.query("BEGIN");
      await expect(replay()).resolves.toEqual(recovered);
      await expect(
        save(two, writer, "Before", receipt.revision),
      ).resolves.toEqual({
        outcome: "not_offered",
      });
      await two.query("COMMIT");
      await expect(stored(db, writer)).resolves.toEqual(receipt);
    });
  });

  it("counts Unicode characters: 4,000 are kept whole, one more is refused and named nowhere (AC28-C33-02, AC28-C33-03)", async () => {
    await inTx(db, async () => {
      const { missionary, tenant } = await guideOrg(db);
      await setPeriod(db, DAYS);
      const unit = `${PERSON}${ACCENT}`;
      expect(unit).toMatch(/^.{7}$/su);
      const full = `${unit.repeat(571)}abc`;
      expect(full).toMatch(/^.{4000}$/su);
      const kept = await first(db, missionary, full);
      expect(kept.body).toBe(full);

      const refused = await refusedSave(
        db,
        missionary,
        `${full}Z`,
        kept.revision,
      );

      expect(refused).toMatchObject({ code: "22023" });
      expect(JSON.stringify(refused)).not.toContain("abc");
      await expect(
        refusedSave(db, missionary, null, kept.revision),
      ).resolves.toMatchObject({ code: "22023" });
      await expect(rows(db, tenant)).resolves.toEqual([
        { user_id: missionary.user, body: full },
      ]);
    });
  });

  it("still shows a text that is longer than today's limit (AC28-C33-05)", async () => {
    await inTx(db, async () => {
      const { missionary, tenant } = await guideOrg(db);
      await setPeriod(db, DAYS);
      await first(db, missionary, "Short");
      await role(db, null);
      await db.query(
        `update ${TABLE} set body = repeat('x', 5000) where tenant_id = $1`,
        [tenant],
      );
      const shown = await read(db, missionary);
      expect(shown.draft?.body).toHaveLength(5000);
      await expect(
        save(db, missionary, "Shorter again", shown.draft?.revision ?? null),
      ).resolves.toMatchObject({ outcome: "saved" });
    });
  });
}
