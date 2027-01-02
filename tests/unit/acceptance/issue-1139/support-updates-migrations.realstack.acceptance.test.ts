import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { catalogOf } from "../issue-1133/support-assignment-harness";
import { migrationBody } from "../issue-2674/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { filesFrom, redoing, undoing } from "../issue-1133/field-files";
import { supportRoles } from "./support-roles-harness";
import { choosing, saveUpdates } from "./support-updates-harness";

const PROOF = "20270357366790_al1139_reader_proof.sql";
const UPDATES = "20270357366791_al1139_support_updates.sql";
const FILES = filesFrom(PROOF);

const sqlOf = (name: string) => migrationBody(`supabase/migrations/${name}`);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1139 the migrations", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
  });

  it("go back one at a time and forward again, and each step has the exact catalog it had before", async () => {
    await inTx(db, async () => {
      await db.query("SET LOCAL search_path = ''");
      const seen = [await catalogOf(db)];

      for (const name of undoing(FILES)) {
        await db.query(sqlOf(name));
        const now = await catalogOf(db);
        expect(now, `${name} changes something`).not.toEqual(seen.at(-1));
        seen.push(now);
      }

      for (const name of FILES) {
        seen.pop();

        for (const file of redoing([name])) {
          await db.query(sqlOf(file));
        }

        await expect(catalogOf(db), name).resolves.toEqual(seen.at(-1));
      }
    });
  });

  it.each([PROOF, UPDATES] as const)(
    "%s stops when it already ran, and so does its rollback",
    async (name) => {
      await inTx(db, async () => {
        await expect(attempt(db, sqlOf(name))).resolves.toMatchObject({
          ok: false,
        });

        for (const back of undoing(filesFrom(name))) {
          await db.query(sqlOf(back));
        }

        await expect(
          attempt(db, sqlOf(`rollback_${name}`)),
        ).resolves.toMatchObject({ ok: false });
      });
    },
  );

  it("keep a choice that somebody made instead of going back over it", async () => {
    await inTx(db, async () => {
      const org = await supportRoles(db);
      await saveUpdates(
        db,
        org.finance,
        choosing(org.x, org.reader.assignment),
      );
      await role(db, null);

      for (const later of undoing(filesFrom(UPDATES)).slice(0, -1)) {
        await db.query(sqlOf(later));
      }

      await expect(
        attempt(db, sqlOf(`rollback_${UPDATES}`)),
      ).resolves.toMatchObject({
        ok: false,
        code: "23514",
        message: "support_updates_already_in_use",
      });
    });
  });
});
