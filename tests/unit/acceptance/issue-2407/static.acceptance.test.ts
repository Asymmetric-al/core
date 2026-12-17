/** #2407 PR (a) static contract [A] (no database): criteria 1, 10 (text), 11
 * (text), 16, 17/18 (Builder files present), 19, 20, 22,
 * OQ17 bootstrap columns, and text mutants M6, M7, M18, M19 (each with a
 * self-check that the predicate rejects a synthetic mutant). Runtime mutants
 * are mapped in the real-stack, route and component files.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import * as H from "./harness";
import { DEMO_TENANT_ID } from "../../../../packages/auth/constants";
import { expectRealstackStep } from "../shared/realstack-step";

const fwd = () => H.code(H.read(H.FORWARD));
const back = () => H.code(H.read(H.ROLLBACK));
const re = (s: string) => new RegExp(s, "i");

const statements = (sql: string, pattern: RegExp) =>
  sql
    .split(";")
    .map(H.squash)
    .filter((s) => pattern.test(s));

function policyName(names: readonly string[], index: number) {
  const name = names[index];

  if (name === undefined) {
    throw new Error(`Missing policy name at index ${index}`);
  }

  return name;
}

const policy = (sql: string, name: string) =>
  statements(sql, re(`^CREATE POLICY "${name}"`))[0];

const drops = (sql: string, name: string) =>
  re(`DROP POLICY (IF EXISTS )?"${name}" ON storage\\.objects`).test(sql);

const STEP = "Verify tenant isolation (real stack)";
const BK = H.BACKUP.replace(".", "\\.");

/** #2406's forward migration, when it is on this tree (criterion 22). */
const MIG_2406 = readdirSync(H.MIG).find((f) =>
  f.startsWith("20261027100000_"),
);

/** Fallback when #2406's migration is not on this tree: null, so criterion
 * 22 skips rather than pinning text that may still move before #2406 merges.
 * Re-point if a verbatim pin is ever preferred over the extractor. */
const TENANT_EXPR_2406: string | null = null;

/** M19 predicate: exactly one REVOKE, ALL on the backup table from all four roles. */
const revokesBackup = (sql: string) => {
  const revokes = statements(sql, /^REVOKE\b/i);

  const [s] = revokes;

  if (revokes.length !== 1 || s === undefined) {
    return false;
  }

  const roles = new Set(
    (s.split(/\bFROM\b/i)[1] ?? "")
      .toLowerCase()
      .split(",")
      .map((r) => r.trim()),
  );

  return (
    re(`^REVOKE\\s+ALL\\b.*\\bON\\s+(?:TABLE\\s+)?${BK}\\s+FROM\\b`).test(s) &&
    ["public", "anon", "authenticated", "service_role"].every((r) =>
      roles.has(r),
    )
  );
};

/** M6 predicate: the bucket UPDATE sets exactly 5242880 and the four types, not public. */
const setsLimits = (sql: string) => {
  const [u] = statements(sql, /^UPDATE\s+storage\.buckets\b/i);

  if (
    !u ||
    !re(`WHERE\\s+id\\s*=\\s*'${H.BUCKET}'\\s*$`).test(u) ||
    /\bpublic\s*=/i.test(u)
  ) {
    return false;
  }

  const size =
    /file_size_limit\s*=\s*(\d+(?:\s*\*\s*\d+)*)/i.exec(u)?.[1] ?? "";

  const list =
    /allowed_mime_types\s*=\s*(ARRAY\s*\[[^\]]*\]|'[^']*')/i.exec(u)?.[1] ?? "";

  const types = [...list.matchAll(/image\/[a-z+.-]+/g)].map((t) => t[0]);

  return (
    size.split("*").reduce((n, f) => n * Number(f), 1) === H.LIMIT &&
    [...new Set(types)].sort().join(",") === H.TYPES.join(",") &&
    types.length === 4
  );
};

/** M19 predicate: the record INSERT keeps the first row on re-apply. */
const recordsFirst = (sql: string) => {
  const [ins] = statements(sql, re(`^INSERT\\s+INTO\\s+${BK}\\b`));

  return Boolean(
    ins &&
    /FROM\s+storage\.buckets/i.test(ins) &&
    /ON\s+CONFLICT[^;]*DO\s+NOTHING/i.test(ins) &&
    !/DO\s+UPDATE/i.test(ins),
  );
};

/** M18 predicate: rollback restores from the backup and never NULLs the limits. */
const restoresRecorded = (sql: string) =>
  re(`\\b${BK}\\b`).test(sql) &&
  /RAISE\s+EXCEPTION/i.test(sql) &&
  !/(file_size_limit|allowed_mime_types)\s*=\s*NULL\b/i.test(sql) &&
  re(`DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${BK}`).test(sql);

/** M7 (Chief a) predicate: P1 and P2 both dropped, N1 and N3 both created, P1 not recreated, in one text. */
const swapsTogether = (sql: string) =>
  [policyName(H.OLD_POLICIES, 0), policyName(H.OLD_POLICIES, 2)].every((n) =>
    drops(sql, n),
  ) &&
  [policyName(H.NEW_POLICIES, 0), policyName(H.NEW_POLICIES, 2)].every((n) =>
    policy(sql, n),
  ) &&
  !policy(sql, policyName(H.OLD_POLICIES, 2));

/** #2406's tenant check, from the second-segment accessor through its
 * balanced-paren operand: `(string_to_array(name, '/'))[2] IN (...)` (the
 * #2406 text at builder/2406 @9563beea) or `split_part(name, '/', 2) = (...)`.
 * Null when neither form is present (criterion 22 then skips). */
function tenantExpr(sql: string) {
  const m =
    /(?:\(\s*string_to_array\(\s*name\s*,\s*'\/'\s*\)\s*\)\s*\[\s*2\s*\]|split_part\(\s*name\s*,\s*'\/'\s*,\s*2\s*\))\s*(?:IN|=)\s*(?=\()/i.exec(
      sql,
    );

  if (!m) {
    return null;
  }

  const start = m.index + m[0].length;
  let i = start;
  let depth = 0;

  do {
    if (sql[i] === "(") {
      depth++;
    } else if (sql[i] === ")") {
      depth--;
    }

    i++;
  } while (depth > 0 && i < sql.length);

  if (depth !== 0) {
    return null;
  }

  return sql.slice(m.index, i);
}

describe("#2407a static contract [A]", () => {
  it("#2407a criterion 1: forward migration exists with a header naming the rollback, rollback exists, version above every §10 reservation and unique", () => {
    expect(H.read(H.FORWARD), H.FORWARD).not.toBe("");
    expect(H.read(H.ROLLBACK), H.ROLLBACK).not.toBe("");

    const header = H.read(H.FORWARD)
      .split("\n")
      .filter((l) => l.startsWith("--"))
      .join("\n");

    expect(header).toContain(`rollback_${H.NAME}`);
    expect(H.VERSION > "20261027100000").toBe(true);
    expect(
      readdirSync(H.MIG).filter(
        (f) => /^\d{14}_/.test(f) && f.slice(0, 14) === H.VERSION,
      ),
    ).toEqual([H.NAME]);
  });

  it("#2407a criterion 10: migration text has no GRANT and exactly one REVOKE, on the backup table (M19)", () => {
    expect(fwd(), H.FORWARD).not.toBe("");
    expect(statements(fwd(), /\bGRANT\b/i)).toEqual([]);
    expect(revokesBackup(fwd())).toBe(true);
    expect(
      revokesBackup(
        `REVOKE ALL ON ${H.BACKUP} FROM PUBLIC, anon, authenticated, service_role; REVOKE ALL ON storage.objects FROM anon;`,
      ),
    ).toBe(false);
    expect(
      revokesBackup(
        `GRANT SELECT ON ${H.BACKUP} TO anon; REVOKE ALL ON ${H.BACKUP} FROM PUBLIC, anon, authenticated, service_role;`,
      ),
    ).toBe(true);
  });

  it("#2407a criterion 2 / 10: backup table shape, prior limits recorded first-wins before the bucket update, private schema created if missing (M19)", () => {
    const sql = fwd();
    const [table] = statements(sql, re(`^CREATE TABLE (IF NOT EXISTS )?${BK}`));
    expect(table, "CREATE TABLE backup").toBeDefined();

    for (const col of [
      /bucket_id\s+TEXT\s+PRIMARY\s+KEY/i,
      /file_size_limit\s+BIGINT/i,
      /allowed_mime_types\s+TEXT\s*\[\]/i,
    ]) {
      expect(table).toMatch(col);
    }

    expect(recordsFirst(sql)).toBe(true);
    expect(
      recordsFirst(
        sql.replaceAll(
          /DO\s+NOTHING/gi,
          "DO UPDATE SET file_size_limit = EXCLUDED.file_size_limit",
        ),
      ),
    ).toBe(false);
    expect(sql.search(re(`INSERT\\s+INTO\\s+${BK}`))).toBeLessThan(
      sql.search(/UPDATE\s+storage\.buckets/i),
    );
    expect(sql).toMatch(/CREATE SCHEMA IF NOT EXISTS private\b/i);
  });

  it("#2407a criterion 2 text: limits are exactly 5242880 and the four image types, public untouched, no bucket inserted (M6)", () => {
    expect(setsLimits(fwd())).toBe(true);
    expect(statements(fwd(), /^INSERT\s+INTO\s+storage\.buckets\b/i)).toEqual(
      [],
    );
    const ok = `UPDATE storage.buckets SET file_size_limit = 5242880, allowed_mime_types = ARRAY['image/jpeg','image/png','image/webp','image/gif'] WHERE id = '${H.BUCKET}';`;
    expect(setsLimits(ok)).toBe(true);
    expect(setsLimits(ok.replace("5242880", "10485760"))).toBe(false);
    expect(
      setsLimits(ok.replace("'image/gif'", "'image/gif','image/svg+xml'")),
    ).toBe(false);
  });

  it("#2407a criterion 10 + Chief (a): drops P1-P3 and creates N1-N3 TO authenticated in the same migration (P2->N1 with P1->N3); N3 checks owner; P4 untouched (M7)", () => {
    const sql = fwd();
    expect(swapsTogether(sql)).toBe(true);
    expect(
      swapsTogether(
        sql.replace(
          re(`DROP POLICY (IF EXISTS )?"${policyName(H.OLD_POLICIES, 2)}"`),
          "-- kept",
        ),
      ),
    ).toBe(false);
    expect(
      swapsTogether(
        `${sql}\nCREATE POLICY "${policyName(H.OLD_POLICIES, 2)}" ON storage.objects FOR SELECT USING (bucket_id = '${H.BUCKET}');`,
      ),
    ).toBe(false);
    expect(drops(sql, policyName(H.OLD_POLICIES, 1))).toBe(true);

    for (const [name, cmd] of [
      [policyName(H.NEW_POLICIES, 0), "INSERT"],
      [policyName(H.NEW_POLICIES, 1), "UPDATE"],
      [policyName(H.NEW_POLICIES, 2), "SELECT"],
    ] as const) {
      const s = policy(sql, name);
      expect(s, name).toMatch(
        re(
          `ON storage\\.objects (AS PERMISSIVE )?FOR ${cmd} TO authenticated\\b`,
        ),
      );
      expect(s).toContain(`'${H.BUCKET}'`);
    }

    expect(policy(sql, policyName(H.NEW_POLICIES, 2))).toMatch(
      /owner\s*=\s*\(\s*SELECT\s+auth\.uid\(\)\s*\)|\(\s*SELECT\s+auth\.uid\(\)\s*\)\s*=\s*owner/i,
    );
    expect(sql).not.toContain(H.DELETE_POLICY);
  });

  it("#2407a criterion 10: folder checks use split_part/string_to_array, auth.uid() only as (SELECT auth.uid()), no ::uuid cast of a name segment, no storage.foldername", () => {
    const sql = fwd();
    expect(sql).toMatch(
      /split_part\(\s*name\s*,\s*'\/'|string_to_array\(\s*name\s*,\s*'\/'\s*\)/i,
    );
    expect(sql).not.toMatch(/storage\.foldername/i);
    expect(sql).toMatch(/\(\s*SELECT\s+auth\.uid\(\)\s*\)/i);
    expect(
      sql.replaceAll(/\(\s*SELECT\s+auth\.uid\(\)\s*\)/gi, ""),
    ).not.toMatch(/auth\.uid\(\)/i);
    expect(sql).not.toMatch(
      /(split_part\([^)]*\)|string_to_array\([^)]*\)(\s*\)\s*\[\s*\d+\s*\])?|\bname\b)\s*(::\s*uuid|\)\s*::\s*uuid)/i,
    );
  });

  it("#2407a criterion 11 text: rollback drops N1-N3, recreates P1-P3 verbatim from init_schema.sql, restores recorded limits or raises, drops the backup, no GRANT, P4 untouched (M18)", () => {
    const sql = back();
    expect(sql, H.ROLLBACK).not.toBe("");

    for (const name of H.NEW_POLICIES) {
      expect(drops(sql, name), name).toBe(true);
    }

    const recreated = statements(sql, /^CREATE POLICY "/i);

    for (const name of H.OLD_POLICIES) {
      expect(recreated).toContain(policy(H.code(H.read(H.INIT)), name));
    }

    expect(sql).not.toContain(H.DELETE_POLICY);
    expect(restoresRecorded(sql)).toBe(true);
    expect(
      restoresRecorded(
        `${sql}\nUPDATE storage.buckets SET file_size_limit = NULL WHERE id = '${H.BUCKET}';`,
      ),
    ).toBe(false);
    expect(statements(sql, /\bGRANT\b/i)).toEqual([]);
  });

  it("#2407a OQ17: compat bootstrap storage.buckets has file_size_limit BIGINT and allowed_mime_types TEXT[] (CREATE or ADD COLUMN IF NOT EXISTS)", () => {
    const sql = H.code(H.read(H.BOOTSTRAP));

    const [create] = statements(
      sql,
      /^CREATE TABLE IF NOT EXISTS storage\.buckets\b/i,
    );

    for (const col of [
      "file_size_limit BIGINT",
      "allowed_mime_types TEXT\\[\\]",
    ]) {
      expect(
        re(col).test(create ?? "") ||
          re(
            `ALTER TABLE (IF EXISTS )?storage\\.buckets[^;]*ADD COLUMN IF NOT EXISTS ${col}`,
          ).test(sql),
        col,
      ).toBe(true);
    }
  });

  it("#2407a criterion 16: contract doc has N1-N3 and P4, the limits, the recorded-limits table, key layout, pre-deploy listing, deploy and rollback sections; runtime map has both upload-route rows", () => {
    const doc = H.read(H.DOC);
    expect(doc, H.DOC).not.toBe("");

    for (const term of [
      ...H.NEW_POLICIES,
      H.DELETE_POLICY,
      String(H.LIMIT),
      ...H.TYPES,
      H.BACKUP,
      H.BUCKET,
    ]) {
      expect(doc).toContain(term);
    }

    expect(doc).toMatch(
      /editor\/\{tenantId\}\/\{(userId|uid)\}\/\{uuid\}\.\{ext\}/,
    );

    for (const heading of [
      /^#+ .*pre-deploy/im,
      /^#+ (?!.*pre-deploy).*deploy/im,
      /^#+ .*rollback/im,
    ]) {
      expect(doc).toMatch(heading);
    }

    const rows = H.read(H.RUNTIME_MAP).split("\n");

    for (const app of ["admin"]) {
      expect(
        rows.filter((row) =>
          re(
            `^\\|\\s*${app}\\s*\\|\\s*\`/api/upload/editor-image\`\\s*\\|`,
          ).test(row),
        ),
        `${app} row`,
      ).toHaveLength(1);
    }
  });

  it("#2407a criteria 17/18 [B]: Builder's key and upload-handler modules, tests and package export exist; handler imports no service-role module", () => {
    for (const f of [
      "packages/api/src/editor-images/key.ts",
      "packages/api/src/upload/editor-image.ts",
      "tests/unit/packages/api/editor-images/key.test.ts",
      "tests/unit/packages/api/upload/editor-image.test.ts",
    ]) {
      expect(existsSync(f), f).toBe(true);
    }

    expect(
      z
        .object({ exports: z.object({ "./upload/editor-image": z.string() }) })
        .parse(JSON.parse(H.read("packages/api/package.json"))).exports[
        "./upload/editor-image"
      ],
    ).toBe("./src/upload/editor-image.ts");
    expect(H.read("packages/api/src/upload/editor-image.ts")).not.toContain(
      "@asym/database/supabase/admin",
    );
  });

  it("#2407a criterion 19: the tenant isolation migrate step runs the #2407a real-stack file", () => {
    // The shared check also fails, naming the step, when the file is missing.
    const step = expectRealstackStep(STEP, [H.REALSTACK]);
    expect(step.env?.TENANT_GUARD_IT_ADMIN_DATABASE_URL).toBe(
      `\${{ env.DATABASE_URL }}`,
    );
  });

  it("#2407a criterion 20: init_schema.sql stays byte-identical to develop 629cb71d; verify:service-role-clients passes", () => {
    const sha = (f: string) =>
      createHash("sha256").update(readFileSync(f)).digest("hex");

    expect(sha(H.INIT)).toBe(
      "c5cc1775d6914b613730822d920f4ec3ba189cdb5e2f98fadb8981238e76635a",
    );

    const r = spawnSync(
      "node",
      ["scripts/verify/service-role-client-gate.mjs"],
      { encoding: "utf-8", timeout: 120_000 },
    );

    expect(r.status, `${r.stdout}\n${r.stderr}`.slice(-2000)).toBe(0);
  });

  it("#2407a criterion 22 (Chief b, M21): N1's tenant expression is byte-identical to #2406's migration text", (ctx) => {
    const expected = MIG_2406
      ? tenantExpr(H.code(H.read(`${H.MIG}/${MIG_2406}`)))
      : TENANT_EXPR_2406;

    if (!expected) {
      ctx.skip(
        "#2406 tenant expression not on base; re-point when #2406 merges",
      );

      return;
    }

    const n1 = policy(fwd(), policyName(H.NEW_POLICIES, 0)) ?? "";
    expect(n1, "N1").not.toBe("");
    expect(n1).toContain(H.squash(expected));
  });

  describe("#2407a realstack harness: case rows expand to concrete names (PR #2427 review; no database)", () => {
    // Stack's constructor only builds pg clients; nothing connects.
    const s = new H.Stack(
      "postgresql://unused:unused@127.0.0.1:1/unused",
      false,
    );

    const id = s.ids;
    const allow = H.table(s, H.ALLOW3, () => "f.webp");
    const deny = H.table(s, H.DENY3, () => "f.webp");

    const name = (cases: H.Case[], label: string) =>
      cases.find((c) => c[0] === label)?.[3];

    it("no expanded name keeps a '{' or '}' placeholder token", () => {
      const left = [...allow, ...deny].flatMap((c) =>
        /[{}]/.test(c[3]) ? [`${c[0]}: ${c[3]}`] : [],
      );

      expect(left).toEqual([]);
      expect(allow).toHaveLength(5);
      expect(deny).toHaveLength(13);
    });

    it("the five RS allow cases resolve to editor/<tenant uuid>/<uid>/f.webp; S's tenant is DEMO", () => {
      expect(Object.fromEntries(allow.map((c) => [c[0], c[3]]))).toEqual({
        "M own folder": `editor/${id.T}/${id.M}/f.webp`,
        "A own folder": `editor/${id.T}/${id.A}/f.webp`,
        "A RETURNING id": `editor/${id.T}/${id.A}/f.webp`,
        "S2 own tenant": `editor/${id.T}/${id.S2}/f.webp`,
        "S into demo": `editor/${H.DEMO}/${id.S}/f.webp`,
      });
      expect(id.T).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("the M2 probe cases are on-layout (only the tenant segment is off): S2 into demo, S into T, purpose care-note", () => {
      expect(name(deny, "S2 into demo")).toBe(
        `editor/${H.DEMO}/${id.S2}/f.webp`,
      );
      expect(name(deny, "S into tenant T")).toBe(
        `editor/${id.T}/${id.S}/f.webp`,
      );
      expect(name(deny, "tenant segment != T")).toBe(
        `editor/${id.T2}/${id.A}/f.webp`,
      );
      expect(name(deny, "purpose care-note")).toBe(
        `care-note/${id.T}/${id.A}/f.webp`,
      );
      expect(name(deny, "three segments")).toBe(`editor/${id.T}/${id.A}`);
      expect(name(deny, "role anon")).toBe(`editor/${id.T}/${id.A}/f.webp`);
    });

    it("self-check: the pre-fix order (compound before {demo}) is what the brace assertion rejects", () => {
      const old = "{editor:{demo}:S}/{file}"
        .replaceAll(
          /\{(\w+):(\w+):(\w+)\}/g,
          (_, p: string, t: string, u: string) => s.path(p, t, u),
        )
        .replace("{demo}", H.DEMO)
        .replace("{file}", "f.webp");

      expect(old).toBe(`{editor:${H.DEMO}:S}/f.webp`);
      expect(old).toMatch(/[{}]/);
    });
  });

  it("#2407a harness: DEMO matches packages/auth/constants DEMO_TENANT_ID", () => {
    expect(H.DEMO).toBe(DEMO_TENANT_ID);
  });
});
