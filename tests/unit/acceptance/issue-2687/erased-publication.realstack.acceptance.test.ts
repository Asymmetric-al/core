import { createHash, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readColumn, readText } from "../../../fixtures/pg-results";
import { value } from "../issue-2683/identity-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  endClean,
  inTx,
} from "../issue-2681/wp8a-rest1-harness";
import {
  addWorker,
  draft,
  eraseWorker,
  fulfilPublish,
  headOf,
  publicationWorld,
  publish,
  releaseOf,
  requestPublish,
  reviewMove,
  screened,
} from "./erased-publication-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const ZWNJ = "\u200C";
const ZWJ = "\u200D";

const WITHHELD = {
  ok: false,
  code: "42501",
  hint: "withheld_name_in_content",
};

const FINAL = { ok: false, code: "42501", message: "erased_person_is_final" };

describe.skipIf(!ADMIN_URL)(
  "AL-2687 and AL-2683: an erased worker's names stay out of what is published",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => await db.connect());

    afterAll(async () => await endClean(db));

    it("refuses a draft that was never published, and the same draft with other edits", () =>
      inTx(db, async () => {
        const { A, admin, siteA } = await publicationWorld(db);

        const { party } = await addWorker(db, A, {
          display: "Ana Kestrel",
          legal: "Anastasia Kestrelova",
          alias: "Birch Hollow",
        });

        const doc = draft();

        const first = {
          text: "We thank Ana Kestrel for ten years of service.",
        };

        await expect(
          publish(db, admin, siteA, doc, first),
        ).resolves.toMatchObject(WITHHELD);

        await eraseWorker(db, admin, party);

        for (const text of [
          first,
          { text: "Thanks to ANA  KESTREL!" },
          { text: "Meet Ana-Kestrel's team" },
          { text: "Her passport says Anastasia Kestrelova" },
          { text: "Birch Hollow wrote to us" },
          { title: "Ána Kestrel" },
          { slug: "ana-kestrel" },
          { menu: "Ana Kestrel" },
        ]) {
          await expect(
            publish(db, admin, siteA, doc, text),
            JSON.stringify(text),
          ).resolves.toMatchObject(WITHHELD);
        }

        await expect(
          publish(db, admin, siteA, doc, {
            text: "We thank Ana and the Kestrels for ten years of service.",
          }),
        ).resolves.toMatchObject({ ok: true });
      }));

    it("refuses a superseded release that no withdrawal recorded, and keeps it as evidence", () =>
      inTx(db, async () => {
        const { A, admin, siteA } = await publicationWorld(db);

        const { party } = await addWorker(db, A, {
          display: "Ana Kestrel",
          level: "standard",
        });

        const doc = draft();
        const naming = { text: "Ana Kestrel leads the school." };
        await expect(
          publish(db, admin, siteA, doc, naming),
        ).resolves.toMatchObject({ ok: true });
        const old = await releaseOf(db, doc);
        await expect(
          publish(db, admin, siteA, doc, { text: "A new leader." }),
        ).resolves.toMatchObject({ ok: true });
        const current = await releaseOf(db, doc);

        const evidence = async () =>
          await value(
            db,
            "jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.site_releases AS r WHERE r.doc_id = $1",
            [doc.page],
          );

        const before = await evidence();

        await eraseWorker(db, admin, party);

        await expect(
          value(
            db,
            "count(*)::int FROM private.site_release_withdrawals WHERE release_id = $1",
            [old],
          ),
        ).resolves.toBe(0);
        await expect(headOf(db, doc)).resolves.toEqual({
          status: "live",
          release: current,
        });
        await expect(
          attempt(
            db,
            "UPDATE public.site_release_heads SET release_id = $1, head_revision = head_revision + 1 WHERE doc_id = $2",
            [old, doc.page],
          ),
        ).resolves.toMatchObject(FINAL);
        await expect(
          publish(db, admin, siteA, doc, naming),
        ).resolves.toMatchObject(WITHHELD);
        await expect(
          attempt(
            db,
            `INSERT INTO public.site_releases
               SELECT (jsonb_populate_record(r, jsonb_build_object('id', gen_random_uuid(), 'doc_id', gen_random_uuid()))).*
                 FROM public.site_releases AS r WHERE r.id = $1`,
            [old],
          ),
        ).resolves.toMatchObject(FINAL);
        await expect(evidence()).resolves.toEqual(before);
      }));

    it("refuses to move a page when an address below it would then hold the name", () =>
      inTx(db, async () => {
        const { A, admin, siteA } = await publicationWorld(db);
        const { party } = await addWorker(db, A, { display: "Ana Kestrel" });
        const parent = draft();
        const child = { ...draft(), menu: parent.menu };

        for (const [doc, slug] of [
          [parent, "team"],
          [child, "team/kestrel"],
        ] as const) {
          await expect(
            publish(db, admin, siteA, doc, { slug }),
          ).resolves.toMatchObject({ ok: true });
        }

        await eraseWorker(db, admin, party);

        const move = async (slug: string) => {
          const branch = await reviewMove(db, admin, siteA, parent, `/${slug}`);

          const moved = await publish(db, admin, siteA, parent, {
            slug,
            branchDigest: readText(readColumn(branch, "digest")),
          });

          return { branch, moved };
        };

        for (const online of [true, false]) {
          await db.query("SAVEPOINT below");

          if (!online) {
            await db.query(
              "INSERT INTO cms.site_presentations (id, tenant) VALUES ($1, $2)",
              [siteA, A.tenant],
            );
            await db.query(
              "INSERT INTO cms.pages (id, site_id, tenant, slug) VALUES ($1, $2, $3, 'team/kestrel')",
              [child.page, siteA, A.tenant],
            );
            await db.query(
              `UPDATE public.site_release_heads
                  SET status = 'withdrawn', release_id = NULL, withdrawal_cause = 'manual'
                WHERE doc_id = $1`,
              [child.page],
            );
          }

          await expect(move("ana"), `online: ${online}`).resolves.toMatchObject(
            {
              branch: {
                blockerCount: 1,
                rows: [
                  { blocker: "Choose another address to protect a worker." },
                ],
              },
              moved: { ok: false, code: "22023", hint: "branch_blocked" },
            },
          );
          await expect(
            reviewMove(db, admin, siteA, parent, "/ana-kestrel"),
            `rootBlocker online: ${online}`,
          ).resolves.toMatchObject({
            rootBlocker: "Choose another address to protect a worker.",
          });
          await expect(
            move("group"),
            `online: ${online}`,
          ).resolves.toMatchObject({
            branch: { blockerCount: 0, rootBlocker: null },
            moved: { ok: true },
          });
          await db.query("ROLLBACK TO SAVEPOINT below");
        }
      }));

    it("refuses a live page an address that holds the name, whatever its release says", () =>
      inTx(db, async () => {
        const { A, admin, siteA } = await publicationWorld(db);
        const { party } = await addWorker(db, A, { display: "Ana Kestrel" });
        const doc = draft();
        await expect(publish(db, admin, siteA, doc, {})).resolves.toMatchObject(
          { ok: true },
        );
        await eraseWorker(db, admin, party);

        const address = async (path: string) =>
          await attempt(
            db,
            "UPDATE public.site_release_heads SET path = $1 WHERE doc_id = $2",
            [path, doc.page],
          );

        await expect(address("/ana-kestrel")).resolves.toMatchObject(FINAL);
        await expect(address("/kestrel")).resolves.toMatchObject({ ok: true });
      }));

    it("refuses a publish that was asked for before the erasure and finished after it", () =>
      inTx(db, async () => {
        const { A, admin, siteA } = await publicationWorld(db);

        const { party } = await addWorker(db, A, {
          display: "Ana Kestrel",
          level: "standard",
        });

        const doc = draft();
        const { result, version } = await requestPublish(db, admin, siteA, doc);
        const intent = readText(readColumn(result.rows[0], "r", "intent_id"));

        await eraseWorker(db, admin, party);

        await expect(
          fulfilPublish(
            db,
            admin,
            doc,
            { intent, version },
            { text: "With Ana Kestrel" },
          ),
        ).resolves.toMatchObject(WITHHELD);
      }));

    it("knows a name that only a profile revision or the worker's own fund held", () =>
      inTx(db, async () => {
        const { A, admin } = await publicationWorld(db);

        const { party, worker } = await addWorker(db, A, {
          revision: "Ana Kestrel",
          ownFund: "Kestrel Family Support",
        });

        await eraseWorker(db, admin, party);
        await db.query(
          "UPDATE public.funds SET name = 'Worker support' WHERE missionary_id = $1",
          [worker],
        );

        for (const name of ["Ana Kestrel", "Kestrel Family Support"]) {
          await expect(
            screened(db, A.tenant, `News of ${name}`),
            name,
          ).resolves.toEqual(["page title"]);
        }
      }));

    it("compares as the live check did, in every spelling", () =>
      inTx(db, async () => {
        const { A, admin } = await publicationWorld(db);

        const names = [
          `مهر${ZWNJ}داد رضایی`,
          "مهرداد رضایی",
          `سید${ZWNJ}علی حسینی${ZWNJ}نژاد`,
          `گوڵ${ZWNJ}باخ ئەحمەد`,
          `शक्${ZWJ}ति वर्मा`,
          `Ana${ZWNJ}Reyes Jones`,
          "Ana-Reyes Jones",
          "José Ruiz",
          "Madonna",
        ];

        const texts = [
          ...names,
          `${names[0]}${ZWNJ}ها`,
          "مهر داد رضایی",
          "مهر-داد رضایی",
          `مهر${ZWJ}داد رضایی`,
          "مهر داد رضاییان",
          "شاهمهر داد رضایی",
          `مهر${ZWNJ}داد`,
          "سیدعلی حسینی نژاد",
          "گوڵ باخ ئەحمەد",
          "शक्ति वर्मा",
          "An Areyes Jones",
          "AnaReyes Jones",
          "Ana Reyes Jones",
          "Ana Reyes Joneses",
          `A${ZWNJ}n${ZWNJ}aReyes Jo${ZWJ}nes`,
          "Jose Ruiz",
          "jos ruiz",
          "https://news.example.test/people/jos-ruiz",
          "Mehrdad and Jones",
        ].map((text) => `before ${text} after`);

        const verdicts = async () => {
          const found: unknown[] = [];

          for (const text of texts) {
            found.push([text, await screened(db, A.tenant, text)]);
          }

          return found;
        };

        for (const display of names) {
          await db.query("SAVEPOINT one_name");

          const { party } = await addWorker(db, A, {
            display,
            alias: "Birch",
          });

          const live = await verdicts();
          await eraseWorker(db, admin, party);
          await expect(verdicts(), display).resolves.toEqual(live);
          await db.query("ROLLBACK TO SAVEPOINT one_name");
        }
      }));

    it("still finds a name with more joining characters than it spells out", () =>
      inTx(db, async () => {
        const { A, admin } = await publicationWorld(db);
        const many = `${"a b c d e f g h i j".replaceAll(" ", ZWNJ)} kestrel`;
        const { party } = await addWorker(db, A, { display: many });
        const plain = await addWorker(db, A, { display: "Abcdefghijk Jones" });
        await eraseWorker(db, admin, party);
        await eraseWorker(db, admin, plain.party);

        for (const text of [
          many,
          "abcdefghij kestrel",
          `${"a b c d e f g h i j k".replaceAll(" ", ZWNJ)} Jones`,
        ]) {
          await expect(
            screened(db, A.tenant, `x ${text} y`),
            text,
          ).resolves.toEqual(["page title"]);
        }

        await expect(
          screened(db, A.tenant, "abcdefghi kestrel"),
        ).resolves.toEqual([]);
      }));

    it("stops at the organization that erased", () =>
      inTx(db, async () => {
        const { A, B, admin, adminB, siteB } = await publicationWorld(db);
        const here = await addWorker(db, A, { display: "Ana Kestrel" });
        await addWorker(db, B, { display: "Ana Kestrel", level: "standard" });
        await eraseWorker(db, admin, here.party);

        const doc = draft();
        await expect(
          publish(db, adminB, siteB, doc, { text: "Ana Kestrel is here." }),
        ).resolves.toMatchObject({ ok: true });
        await expect(headOf(db, doc)).resolves.toMatchObject({
          status: "live",
        });
        await expect(
          value(
            db,
            "count(*)::int FROM private.erased_name_keys WHERE tenant_id = $1",
            [B.tenant],
          ),
        ).resolves.toBe(0);
      }));

    it("keeps no name, no plain hash of one, and nothing two organizations could compare", () =>
      inTx(db, async () => {
        const { A, B, admin, adminB } = await publicationWorld(db);
        const name = "Ana Kestrel";
        const here = await addWorker(db, A, { display: name });
        const there = await addWorker(db, B, { display: name });
        await eraseWorker(db, admin, here.party);
        await eraseWorker(db, adminB, there.party);

        const kept = async (tenant: string) =>
          readText(
            await value(
              db,
              `(SELECT string_agg(to_jsonb(m)::text, '' ORDER BY m.mark) FROM private.erased_name_marks AS m WHERE m.tenant_id = $1)
                 || (SELECT to_jsonb(k)::text FROM private.erased_name_keys AS k WHERE k.tenant_id = $1)`,
              [tenant],
            ),
          );

        const marks = async (tenant: string) =>
          await value(
            db,
            "array_agg(encode(m.mark, 'hex') ORDER BY m.mark) FROM private.erased_name_marks AS m WHERE m.tenant_id = $1",
            [tenant],
          );

        const rows = await kept(A.tenant);
        expect(rows).not.toMatch(/ana|kestrel/iu);

        for (const spelling of [
          name,
          "ana kestrel",
          " ana kestrel ",
          "-ana-kestrel-",
          "anakestrel",
        ]) {
          expect(rows).not.toContain(
            createHash("sha256").update(spelling).digest("hex"),
          );
        }

        const ours = await marks(A.tenant);

        const theirs = new Set(
          JSON.stringify(await marks(B.tenant)).split('"'),
        );

        expect(
          JSON.stringify(ours)
            .split('"')
            .filter((part) => part.length === 64 && theirs.has(part)),
        ).toEqual([]);
      }));

    it("gives no role the marks, the key or a way to ask about a name", () =>
      inTx(db, async () => {
        await expect(
          value(
            db,
            `array_agg(r.rolname || ' ' || t.name ORDER BY 1)
               FROM pg_roles AS r
              CROSS JOIN unnest(ARRAY['private.erased_name_marks', 'private.erased_name_keys']) AS t (name)
              WHERE r.rolname IN ('anon', 'authenticated', 'service_role', 'tenant_guard')
                AND has_table_privilege(r.oid, t.name, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')`,
          ),
        ).resolves.toBeNull();
        await expect(
          value(
            db,
            `array_agg(r.rolname || ' ' || p.proname ORDER BY 1)
               FROM pg_roles AS r
              CROSS JOIN pg_proc AS p
              WHERE r.rolname IN ('anon', 'authenticated', 'service_role', 'tenant_guard')
                AND p.pronamespace = 'private'::regnamespace
                AND p.proname IN ('name_spellings', 'mark_erased_names', 'lines_naming_erased', 'refuse_erased_names')
                AND has_function_privilege(r.oid, p.oid, 'EXECUTE')`,
          ),
        ).resolves.toBeNull();
      }));

    it("does not list a hidden fund, or show donors words, that name the person", () =>
      inTx(db, async () => {
        const { A, admin } = await publicationWorld(db);

        const { party } = await addWorker(db, A, {
          display: "Ana Kestrel",
          ownFund: "Clean Water",
        });

        await eraseWorker(db, admin, party);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          A.tenant,
        ]);

        const check = async (name: string, note: string | null) =>
          await attempt(
            db,
            "SELECT private.refuse_worker_name_in_fund($1, $2, $3)",
            [A.tenant, name, note],
          );

        await expect(
          check("Ana Kestrel Memorial", null),
        ).resolves.toMatchObject({
          ok: false,
          code: "23514",
        });
        await expect(
          check("School", "In honor of Ana Kestrel"),
        ).resolves.toMatchObject({ ok: false, code: "23514" });
        await expect(check("Clean Water Wells", null)).resolves.toMatchObject({
          ok: true,
        });
        await expect(
          value(
            db,
            "array_agg(t ORDER BY t) FROM private.texts_naming_withheld_worker($1, ARRAY['For Ana Kestrel', 'For clean water']) AS t",
            [A.tenant],
          ),
        ).resolves.toEqual(["For Ana Kestrel"]);
      }));

    it("refuses nothing because of an erased giver who was no worker", () =>
      inTx(db, async () => {
        const { A, admin } = await publicationWorld(db);
        const party = randomUUID();
        await db.query(
          `INSERT INTO public.parties (id, tenant_id, display_name, party_kind, party_kind_source)
           VALUES ($1, $2, 'Robin Example', 'person', 'staff')`,
          [party, A.tenant],
        );
        await eraseWorker(db, admin, party);
        await expect(
          screened(db, A.tenant, "Robin Example gives"),
        ).resolves.toEqual([]);
        await expect(
          value(
            db,
            "count(*)::int FROM private.erased_name_keys WHERE tenant_id = $1",
            [A.tenant],
          ),
        ).resolves.toBe(0);
      }));
  },
);
