/** #2407 PR (a) real stack [RS] (throwaway DB; skips cleanly without
 * TENANT_GUARD_IT_ADMIN_DATABASE_URL). Criteria 2-5 and 10 run twice: on
 * storage table grants only, then on criterion 9's hosted grants plus private
 * default privileges (applied before the forward migration). Criterion 11's
 * round trips and the mutant probes run on the first stack only, last.
 * Mutants: M1-M4 c3, M5 c4, M6 c2, M7 c5/c10, M18 c11, M19 c2/c11.
 */
import { readBoolean, readColumn } from "../../../fixtures/pg-results";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as H from "./harness";

const URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const { ALLOW3, DENY3, table } = H;

type Case = H.Case;

/** Runs allow/deny cases; returns the labels that did not behave. */
async function inserts(s: H.Stack, allow: Case[], deny: Case[]) {
  const issues: string[] = [];

  for (const [label, role, actor, name] of allow) {
    const r = await s.insert(role, actor, name, label.includes("RETURNING"));

    if (r.code || r.count !== 1) {
      issues.push(`allow ${label}: ${r.code}`);
    }
  }

  for (const [label, role, actor, name] of deny) {
    const before = await s.objects();
    const r = await s.insert(role, actor, name);

    if (r.code !== "42501" || (await s.objects()) !== before) {
      issues.push(`deny ${label}: ${r.code ?? "allowed"}`);
    }
  }

  return issues;
}

/** Criterion 4 (OQ12): returns the cases that did not behave. */
async function updates(s: H.Stack) {
  const issues: string[] = [];
  const seed = `${s.path("editor", "T", "A")}/seed.webp`;
  const legacy = `editor/${s.ids.A}-123.png`;
  const mine = await s.update("A", seed, {});

  if (mine.code || mine.count !== 1 || mine.rows[0]?.name !== seed) {
    issues.push(`owner in-folder update: ${mine.code ?? mine.count}`);
  }

  for (const [label, to] of [
    ["rename outside folder", `${s.path("editor", "T", "X")}/moved.webp`],
    ["rename to legacy", `editor/${s.ids.A}-999.png`],
  ] as const) {
    if ((await s.update("A", seed, { name: to })).code !== "42501") {
      issues.push(label);
    }
  }

  const other = await s.update("X", seed, {});

  if (other.code || other.count !== 0) {
    issues.push("non-owner update");
  }

  if ((await s.update("A", legacy, {})).code !== "42501") {
    issues.push("legacy in-place update");
  }

  const moved = await s.update("A", legacy, {
    name: `${s.path("editor", "T", "A")}/moved.png`,
  });

  if (moved.code || moved.count !== 1) {
    issues.push("legacy move into folder");
  }

  return issues;
}

/** Criterion 5: anon none, owner-only SELECT, owner-only DELETE. */
async function reads(s: H.Stack) {
  const issues: string[] = [];
  const anon = await s.list("anon", null);

  if (anon.code || anon.count !== 0) {
    issues.push(`anon sees ${anon.count} rows`);
  }

  const seed = `${s.path("editor", "T", "A")}/seed.webp`;

  for (const actor of ["A", "X"]) {
    const mine = await s.list("authenticated", actor);

    if (
      mine.code ||
      mine.count !== 2 ||
      mine.rows.some((r) => r.owner !== s.ids[actor])
    ) {
      issues.push(`${actor} does not see exactly own rows`);
    }
  }

  const foreign = await s.remove("X", seed);

  if (foreign.code || foreign.count !== 0) {
    issues.push("non-owner delete");
  }

  for (const name of [`editor/${s.ids.A}-123.png`, seed]) {
    const r = await s.remove("A", name);

    if (r.code || r.count !== 1) {
      issues.push(`owner delete ${name}`);
    }
  }

  return issues;
}

const bucketPolicy = (p: H.Policy) =>
  `${p.qual} ${p.with_check}`.includes(`'${H.BUCKET}'`);

const rest = (rows: H.Policy[]) => rows.filter((p) => !bucketPolicy(p));

const names = (rows: H.Policy[]) =>
  rows.flatMap((p) => (bucketPolicy(p) ? [p.policyname] : [])).sort();

const EXPECTED = [...H.NEW_POLICIES, H.DELETE_POLICY].sort();
const NEW_LIMITS = { size: String(H.LIMIT), types: H.TYPES };

function criteria(hosted: boolean) {
  const tag = hosted ? " [c9 hosted grants]" : "";
  const title = `#2407a real-stack [RS]${hosted ? " (criterion 9: hosted grants + private default privileges before migrating)" : ""}`;
  describe.skipIf(!URL)(title, () => {
    let s: H.Stack;
    let initialized = false;
    beforeAll(async () => {
      s = new H.Stack(URL, hosted);
      initialized = true;
      await s.open();
    }, 300_000);

    afterAll(async () => {
      if (initialized) {
        await s.close();
      }
    });

    const criterion = (name: string) => `#2407a criterion ${name}${tag}`;

    it(
      criterion(
        "2: document-uploads public with 5242880 / four types, no bucket added, other buckets unchanged, backup row = prior values, backup table unreachable (M6/M19)",
      ),
      () => {
        H.migrated();

        return s.tx(async () => {
          expect(
            s.priorApplied,
            "storage.buckets lacks the limit columns (bootstrap, OQ17)",
          ).toBe(true);

          const [b] = await s.rows(
            "select public from storage.buckets where id=$1",
            [H.BUCKET],
          );

          expect(readBoolean(readColumn(b, "public"))).toBe(true);
          await expect(s.limits()).resolves.toEqual(NEW_LIMITS);

          const others = (rows: H.Row[]) =>
            rows.filter((r) => r.id !== H.BUCKET);
          // (b) relaxes this for its care bucket; (a) adds no bucket.

          expect(others(await s.buckets())).toEqual(others(s.pre.buckets));
          await expect(
            s.rows(
              `select bucket_id, file_size_limit::text as size, allowed_mime_types as types from ${H.BACKUP}`,
            ),
          ).resolves.toEqual([{ bucket_id: H.BUCKET, ...H.PRIOR }]);
          await expect(
            s.rows(
              `select r as role, p as privilege from unnest(array['anon','authenticated','service_role']) r,
           unnest(array['SELECT','INSERT','UPDATE','DELETE']) p where has_table_privilege(r::name, $1::text, p)`,
              [H.BACKUP],
            ),
          ).resolves.toEqual([]);
        });
      },
    );

    it(
      criterion(
        "3: M, A, S2 insert editor/T/{self}/<uuid>.webp (A also RETURNING id); S only under demo",
      ),
      () => {
        H.migrated();

        return s.tx(async () => {
          await expect(inserts(s, table(s, ALLOW3), [])).resolves.toEqual([]);
        });
      },
    );

    it(
      criterion(
        "3: RLS refuses every off-layout, cross-actor or unauthenticated INSERT with 42501 and no row (M1-M4)",
      ),
      () => {
        H.migrated();

        return s.tx(async () => {
          await expect(inserts(s, [], table(s, DENY3))).resolves.toEqual([]);
        });
      },
    );

    it(
      criterion(
        "4: owner UPDATE stays in folder, non-owner 0 rows, legacy can only move in (M5)",
      ),
      () => {
        H.migrated();

        return s.tx(async () => {
          await expect(updates(s)).resolves.toEqual([]);
        });
      },
    );

    it(
      criterion(
        "5: anon lists 0 rows, each user sees only owner = self, owner-only DELETE, P4 qual unchanged (M7)",
      ),
      () => {
        H.migrated();

        return s.tx(async () => {
          await expect(reads(s)).resolves.toEqual([]);

          const del = (rows: H.Policy[]) =>
            rows.find((p) => p.policyname === H.DELETE_POLICY);

          expect(del(s.pre.policies)).toBeDefined();
          expect(del(await s.policies())).toEqual(del(s.pre.policies));
        });
      },
    );

    it(
      criterion(
        "10 + Chief (a): document-uploads policies are exactly N1, N2, N3, P4 (P2->N1 and P1->N3 together); P1-P3 absent; other policies unchanged (M7)",
      ),
      () => {
        H.migrated();

        return s.tx(async () => {
          const now = await s.policies();
          expect(names(now)).toEqual(EXPECTED);

          for (const old of H.OLD_POLICIES) {
            expect(now.map((p) => p.policyname)).not.toContain(old);
          }

          const policyCommands = Object.fromEntries(
            now.map((p) => [p.policyname, [p.cmd, p.roles]]),
          );

          expect(policyCommands).toMatchObject({
            [H.NEW_POLICIES[0]]: ["INSERT", ["authenticated"]],
            [H.NEW_POLICIES[1]]: ["UPDATE", ["authenticated"]],
            [H.NEW_POLICIES[2]]: ["SELECT", ["authenticated"]],
          });
          expect(rest(now)).toEqual(rest(s.pre.policies));
          expect(rest(now).map((p) => p.policyname)).toContain(
            "Public read email-assets",
          );
        });
      },
    );

    if (hosted) {
      return;
    }

    // Probes: swap in a known mutant and show the criterion check flags it.
    const tenantOf = `(select coalesce(p.tenant_id::text, case when p.role = 'super_admin' then '${H.DEMO}' end)
      from public.profiles p where p.user_id = (select auth.uid()))`;

    const part = {
      bucket: `bucket_id = '${H.BUCKET}'`,
      purpose: "split_part(name,'/',1) = 'editor'",
      tenant: `split_part(name,'/',2) = ${tenantOf}`,
      uid: "split_part(name,'/',3) = (select auth.uid())::text",
      rest: "split_part(name,'/',4) <> ''",
    };

    const ref = (drop: keyof typeof part | null, extra = "") =>
      Object.entries(part)
        .filter(([k]) => k !== drop)
        .map(
          ([, v]) =>
            `(${v}${extra && v === part.tenant ? ` or ${extra}` : ""})`,
        )
        .join(" and ");

    const anySuper = `(split_part(name,'/',2) = '${H.DEMO}' and exists (select 1 from public.profiles p
      where p.user_id = (select auth.uid()) and p.role = 'super_admin'))`;

    it.each([
      ["reference policy (harness self-check)", ref(null), null],
      [
        "M1 drops the uid segment check",
        ref("uid"),
        "deny uid segment != A: allowed",
      ],
      [
        "M2 drops the tenant segment check",
        ref("tenant"),
        "deny tenant segment != T: allowed",
      ],
      [
        "M2 demo tenant for any super_admin",
        ref(null, anySuper),
        "deny S2 into demo: allowed",
      ],
      [
        "M3 accepts any purpose",
        ref("purpose"),
        "deny purpose care-note: allowed",
      ],
      [
        "M4 accepts three segments",
        ref("rest"),
        "deny three segments: allowed",
      ],
    ])("#2407a mutant probe: N1 %s", (_label, expr, issue) => {
      H.migrated();

      return s.tx(async () => {
        await s.db.query(
          `alter policy "${H.NEW_POLICIES[0]}" on storage.objects with check (${expr})`,
        );
        const found = await inserts(s, table(s, ALLOW3), table(s, DENY3));

        const observed = issue ? found.includes(issue) : found;
        expect(observed).toEqual(issue ? true : []);
      });
    });

    it("#2407a mutant probes: M5 N2 WITH CHECK without folder; M7 N3 without owner / P1 kept", () => {
      H.migrated();

      return s.tx(async () => {
        await s.db.query("savepoint probe");
        await s.db.query(`alter policy "${H.NEW_POLICIES[1]}" on storage.objects
          with check (bucket_id = '${H.BUCKET}' and owner = (select auth.uid()))`);
        await expect(updates(s)).resolves.toContain("rename outside folder");
        await s.db.query("rollback to savepoint probe");
        await s.db.query(
          `alter policy "${H.NEW_POLICIES[2]}" on storage.objects using (bucket_id = '${H.BUCKET}')`,
        );
        await expect(reads(s)).resolves.toContain(
          "A does not see exactly own rows",
        );
        await s.db.query("rollback to savepoint probe");
        await s.db.query(
          `create policy "${H.OLD_POLICIES[2]}" on storage.objects for select using (bucket_id = '${H.BUCKET}')`,
        );
        expect((await reads(s))[0]).toMatch(/^anon sees [1-9]/);
      });
    });

    describe("#2407a criterion 11: rollback (runs last; mutates the stack)", () => {
      const run = (path: string) => expect(s.psql(path).status, path).toBe(0);

      const gone = () =>
        s.rows("select to_regclass($1)::text as r", [H.BACKUP]);

      it("#2407a criterion 11: migrate -> rollback -> migrate; rollback restores the pre-migration catalog (P1-P3 back, N1-N3 gone) and recorded non-NULL limits, drops the backup (M18)", async () => {
        H.migrated();
        expect(s.priorApplied).toBe(true);
        run(H.ROLLBACK);
        await expect(s.policies()).resolves.toEqual(s.pre.policies);
        await expect(s.limits()).resolves.toEqual(H.PRIOR);
        await expect(gone()).resolves.toEqual([{ r: null }]);
        run(H.FORWARD);
        await expect(s.limits()).resolves.toEqual(NEW_LIMITS);
        expect(names(await s.policies())).toEqual(EXPECTED);
      });

      it("#2407a criterion 11: a run starting from NULL limits round-trips back to NULL (M18)", async () => {
        H.migrated();
        run(H.ROLLBACK);
        await s.db.query(
          "update storage.buckets set file_size_limit=null, allowed_mime_types=null where id=$1",
          [H.BUCKET],
        );
        run(H.FORWARD);
        await expect(s.limits()).resolves.toEqual(NEW_LIMITS);
        run(H.ROLLBACK);
        await expect(s.limits()).resolves.toEqual({ size: null, types: null });
        await expect(s.policies()).resolves.toEqual(s.pre.policies);
        run(H.FORWARD);
      });

      it("#2407a criterion 11: rollback without the recorded row raises and changes nothing (M19)", async () => {
        H.migrated();
        await s.db.query(`delete from ${H.BACKUP}`);

        const before = {
          policies: await s.policies(),
          limits: await s.limits(),
        };

        expect(s.psql(H.ROLLBACK).status, "rollback must fail").not.toBe(0);
        expect({
          policies: await s.policies(),
          limits: await s.limits(),
        }).toEqual(before);
      });
    });
  });
}

criteria(false);

criteria(true);
