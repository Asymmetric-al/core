import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  pgError,
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  fixtureIds,
  fixtureSql,
  keepAs,
  lit,
  submitSql,
  who,
} from "./harness";

import type { Ids, Who } from "./harness";
import {
  readColumn,
  readRequiredRow,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

function saveSql(
  tenant: string,
  post: string | null,
  title: string,
  options: {
    publish?: boolean;
    expected?: string | null;
    expectedDraft?: boolean;
  } = {},
) {
  const expected = options.expected
    ? `${lit(options.expected)}::timestamptz`
    : "null::timestamptz";

  return `select public.save_ministry_update(${lit(tenant)}, ${post ? `${lit(post)}::uuid` : "null::uuid"}, ${lit(title)}, ${lit(`${title} body`)}, '[]'::jsonb, 'public', null, ${options.publish ?? false}, ${expected}, ${options.expectedDraft ?? false}) as answer`;
}

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 pull request 1e: a save's revision comes from that save (issue 2850 items 27 and 28)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id: Ids = fixtureIds();
    const writeAs = keepAs(db, id);
    const queryAs = asRole(db, id);
    const missionary = who(id, "UM", "mM", "TA");
    const secondMissionary = who(id, "UM2", "mM2", "TA");
    const reviewer = who(id, "UST", "mST", "TA");
    const donor = who(id, "UDA", "mDA", "TA");

    const missionaryOfBnamingA: Who = {
      sub: "UMBO",
      headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mMBO },
    };

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const act = (caller: Who, sql: string) =>
      writeAs("authenticated", caller, sql);

    const stored = async (post: string) =>
      readRequiredRow(
        (
          await db.query<{ title: string; status: string; revision: string }>(
            "select title, status, to_jsonb(updated_at) #>> '{}' as revision from public.posts where id = $1",
            [post],
          )
        ).rows[0],
      );

    const audits = async (post: string) =>
      Number(
        readColumn(
          (
            await db.query(
              "select count(*) from public.audit_logs where resource_id = $1 and action = 'ministry_update.submit'",
              [post],
            )
          ).rows[0],
          "count",
        ),
      );

    const save = async (sql: string, caller: Who = missionary) => {
      const r = await act(caller, sql);
      expect(r.code, r.message).toBeNull();

      const answer = readColumn(r.rows[0], "answer");

      return {
        id: readRowId(answer),
        revision: readText(readColumn(answer, "revision")),
      };
    };

    const moveRevision = (post: string) =>
      db.query(
        "update public.posts set updated_at = updated_at - interval '1 minute' where id = $1",
        [post],
      );

    it("answers the update's id with the revision its own write stored, on a new update and on an edit, with one audit row each", async () => {
      const created = await save(saveSql(id.TA, null, "Revision one"));
      expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(created.revision).toBe((await stored(created.id)).revision);
      await expect(audits(created.id)).resolves.toBe(1);

      await moveRevision(created.id);
      const before = (await stored(created.id)).revision;

      const edited = await save(
        saveSql(id.TA, created.id, "Revision two", { expected: before }),
      );

      expect(edited.id).toBe(created.id);
      const after = await stored(created.id);
      expect(after.title).toBe("Revision two");
      expect(edited.revision).toBe(after.revision);
      expect(edited.revision).not.toBe(before);
      await expect(audits(created.id)).resolves.toBe(2);
    });

    it("refuses (40001) an edit whose stored revision moved and an autosave of an update that is no longer a draft, and changes nothing", async () => {
      const draft = await save(saveSql(id.TA, null, "Kept"));
      await moveRevision(draft.id);

      const moved = await act(
        missionary,
        saveSql(id.TA, draft.id, "Overwrite", { expected: draft.revision }),
      );

      expect(moved.code).toBe("40001");
      expect((await stored(draft.id)).title).toBe("Kept");

      const published = await save(
        saveSql(id.TA, null, "Published", { publish: true }),
      );

      const autosave = await act(
        missionary,
        saveSql(id.TA, published.id, "Autosaved", {
          expected: published.revision,
          expectedDraft: true,
        }),
      );

      expect(autosave.code).toBe("40001");
      await expect(stored(published.id)).resolves.toMatchObject({
        title: "Published",
        status: "published",
      });
    });

    it("refuses (42501) another missionary's edit, a reviewer, a donor and a missionary of B naming A, and writes nothing", async () => {
      const own = await save(saveSql(id.TA, null, "Only mine"));

      for (const [name, caller, post] of [
        ["another missionary", secondMissionary, own.id],
        ["a reviewer", reviewer, null],
        ["a donor", donor, null],
        ["a missionary of B naming A", missionaryOfBnamingA, null],
      ] as const) {
        const r = await act(
          caller,
          saveSql(id.TA, post, "Not theirs", { expected: own.revision }),
        );

        expect(r.code, name).toBe("42501");
      }

      expect((await stored(own.id)).title).toBe("Only mine");
      await expect(audits(own.id)).resolves.toBe(1);
    });

    it("every stored update has a revision: updated_at is not null, an insert naming none takes now(), and one naming null is refused (23502)", async () => {
      const column = await db.query(
        "select is_nullable, column_default from information_schema.columns where table_schema = 'public' and table_name = 'posts' and column_name = 'updated_at'",
      );

      expect(column.rows[0]).toEqual({
        is_nullable: "NO",
        column_default: "now()",
      });
      expect(
        Number(
          readColumn(
            (
              await db.query(
                "select count(*) from public.posts where updated_at is null",
              )
            ).rows[0],
            "count",
          ),
        ),
      ).toBe(0);
      await db.query("savepoint null_revision");

      const refused = await db
        .query("update public.posts set updated_at = null where id = $1", [
          (await save(saveSql(id.TA, null, "Never null"))).id,
        ])
        .then(() => null)
        .catch((error: unknown) => pgError(error).code ?? "?");

      await db.query("rollback to savepoint null_revision");
      expect(refused).toBe("23502");
    });

    it("submit_ministry_update, which release 8's pages call, still answers the bare id and keeps its preconditions", async () => {
      const r = await act(missionary, submitSql(id.TA, null, "Release 8"));
      expect(r.code, r.message).toBeNull();
      const post = readRowId(r.rows[0]);
      expect(post).toBeTypeOf("string");
      const revision = (await stored(post)).revision;
      await moveRevision(post);

      const moved = await act(
        missionary,
        submitSql(id.TA, post, "Release 8 overwrite", {
          expectedUpdatedAt: revision,
        }),
      );

      expect(moved.code).toBe("40001");
    });

    it("an anonymous caller cannot run the save (42501)", async () => {
      const r = await queryAs("anon", {}, saveSql(id.TA, null, "Anonymous"));
      expect(r.code).toBe("42501");
    });
  },
);
