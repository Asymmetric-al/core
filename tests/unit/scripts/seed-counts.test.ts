// CI's "Verify seed counts" step (AL-2674): the expected counts live in
// supabase/seed-expectations.json, so a package that changes the seed changes
// that file and never the workflow. These tests read the tracked file without
// pinning its numbers, so such a change touches nothing here.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, assert, expect, it } from "vitest";
import { isNumber } from "../helpers/workflow-values";

import { SEED_READY } from "../helpers/migrate-jobs";
import {
  EXPECTATIONS_PATH,
  checkSeedCounts,
  countSql,
  main as runSeedCounts,
  readSeedExpectations,
  validateSeedExpectations,
} from "../../../scripts/verify/seed-counts.mjs";

const main: (
  options: NonNullable<Parameters<typeof runSeedCounts>[0]> & {
    count?: (table: string) => string;
  },
) => ReturnType<typeof runSeedCounts> = runSeedCounts;

const scratch = mkdtempSync(path.join(tmpdir(), "seed-counts-"));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function rootWith(content: string) {
  const root = mkdtempSync(path.join(scratch, "root-"));
  mkdirSync(path.join(root, "supabase"));
  writeFileSync(path.join(root, EXPECTATIONS_PATH), content);

  return root;
}

describe("the tracked expectation file", () => {
  it("is valid and holds the profile count the seed must produce", () => {
    const expectations = readSeedExpectations();
    expect(Object.keys(expectations)).toContain("public.profiles");
    expect(Number.isSafeInteger(expectations["public.profiles"])).toBe(true);
  });

  it("belongs to a seed that clears the marks of unfilled CRM giving rows before their organizations, which RESTRICT would otherwise keep, once the donors' giving rows are gone", () => {
    const seed = readFileSync("supabase/seed.sql", "utf-8");
    const marks = seed.indexOf("DELETE FROM private.crm_donor_giving_pending;");
    expect(marks).toBeGreaterThan(
      seed.indexOf("DELETE FROM private.donor_giving;"),
    );
    expect(marks).toBeLessThan(seed.indexOf("DELETE FROM public.tenants;"));
  });

  it("is what the local seed verifier prints and checks: the counts and one fixture id per seeded profile (D-18: AL-2671 ruling-pin-tax Q3: the script reads the file)", () => {
    const expectations = readSeedExpectations();
    const script = readFileSync("scripts/seed-demo.sh", "utf-8");
    const seed = readFileSync("supabase/seed.sql", "utf-8");
    expect(script).toContain(
      '"$SCRIPT_DIR/../supabase/seed-expectations.json"',
    );
    const snippet = /\bnode -e '([^']+)'/.exec(script)?.[1];
    assert.isDefined(snippet, "seed-demo.sh reads the counts with node -e");
    expect(snippet).not.toBe("");

    const printed = (file: string) => {
      const r = spawnSync(process.execPath, ["-e", snippet, file], {
        encoding: "utf-8",
      });

      expect(r.status, r.stderr).toBe(0);

      return r.stdout.trim();
    };

    const line = (c: Record<string, number>) =>
      `${c["public.profiles"]} profiles, ${c["public.tenants"]} tenants, ${c["authz.memberships"]} live memberships`;

    expect(printed(EXPECTATIONS_PATH)).toBe(line(expectations));

    const changed = {
      ...expectations,
      "public.profiles": 9,
      "public.tenants": 3,
      "authz.memberships": 11,
    };

    const root = rootWith(
      JSON.stringify({ description: "changed", counts: changed }),
    );

    expect(printed(path.join(root, EXPECTATIONS_PATH))).toBe(line(changed));

    const list = /WHERE id IN \(([^)]*)\)\) AS fixture_profile_rows/.exec(
      script,
    )?.[1];

    const ids = [...(list ?? "").matchAll(/'([0-9a-f-]{36})'/g)].map(
      ([, id]) => {
        assert.isDefined(id);

        return id;
      },
    );

    const profiles: unknown = expectations["public.profiles"];
    assert(isNumber(profiles));
    expect(ids).toHaveLength(profiles);

    for (const id of ids) {
      expect(seed).toContain(`('${id}', '`);
    }
  });

  it("stops the local seed verifier, naming the key, when an expected count is missing or not a count (D-18: AL-2671 pin-tax review finding 1)", () => {
    const script = readFileSync("scripts/seed-demo.sh", "utf-8");
    const snippet = /\bnode -e '([^']+)'/.exec(script)?.[1];
    assert.isDefined(snippet, "seed-demo.sh reads the counts with node -e");
    expect(snippet).not.toBe("");

    const run = (content: string) => {
      const file = path.join(rootWith(content), EXPECTATIONS_PATH);

      return spawnSync(process.execPath, ["-e", snippet, file], {
        encoding: "utf-8",
      });
    };

    const counts = readSeedExpectations();

    const without = Object.fromEntries(
      Object.entries(counts).filter(([key]) => key !== "authz.memberships"),
    );

    for (const [label, content, key] of [
      ["missing", JSON.stringify({ counts: without }), "authz.memberships"],
      [
        "null",
        JSON.stringify({ counts: { ...counts, "authz.memberships": null } }),
        "authz.memberships",
      ],
      [
        "a string",
        JSON.stringify({ counts: { ...counts, "authz.memberships": "7" } }),
        "authz.memberships",
      ],
      [
        "a fraction",
        JSON.stringify({ counts: { ...counts, "public.tenants": 1.5 } }),
        "public.tenants",
      ],
      [
        "negative",
        JSON.stringify({ counts: { ...counts, "public.profiles": -1 } }),
        "public.profiles",
      ],
      ["no counts object", JSON.stringify({ counts: [] }), "counts"],
    ] as const) {
      const r = run(content);
      expect(r.status, `${label}: ${r.stdout}${r.stderr}`).not.toBe(0);
      expect(r.stdout, label).toBe("");

      expect(r.stderr, label).toContain(key);
    }

    const malformed = run('{"counts": {');
    expect(
      malformed.status,
      `malformed JSON: ${malformed.stdout}${malformed.stderr}`,
    ).not.toBe(0);
    expect(malformed.stdout, "malformed JSON").toBe("");
  });

  it("is the step's only expectation: the workflow names the script, not a number", () => {
    const workflow = readFileSync(
      ".github/workflows/ci-integration.yml",
      "utf-8",
    );

    expect(workflow).toContain(
      `      - name: Verify seed counts\n        if: ${SEED_READY}\n        run: node scripts/verify/seed-counts.mjs\n`,
    );
    expect(workflow).not.toMatch(/SELECT COUNT\(\*\) FROM public\.profiles/i);
  });
});

describe("validateSeedExpectations", () => {
  const counts = (value: unknown) => ({ counts: value });

  it("accepts schema-qualified tables with whole counts, and a description", () => {
    expect(
      validateSeedExpectations({
        description: "x",
        counts: { "public.profiles": 3, "public.tenants": 2, "authz.x_y": 0 },
      }),
    ).toEqual({ "public.profiles": 3, "public.tenants": 2, "authz.x_y": 0 });
  });

  it.each([
    ["not an object", []],
    ["null", null],
    ["an unknown key", { counts: { "public.profiles": 1 }, extra: 1 }],
    ["no counts", { description: "x" }],
    ["counts not an object", counts([1])],
    ["no table", counts({})],
  ])("refuses %s", (_label, value) => {
    expect(() => validateSeedExpectations(value)).toThrow(EXPECTATIONS_PATH);
  });

  it.each([
    "profiles",
    "public.profiles; DROP TABLE public.donors",
    'public."profiles"',
    "Public.Profiles",
    "public.profiles.extra",
    " public.profiles",
  ])("refuses the table name %j", (table) => {
    expect(() => validateSeedExpectations(counts({ [table]: 1 }))).toThrow(
      /schema-qualified table name/,
    );
  });

  it.each([-1, 1.5, "1", null, Number.NaN, 2 ** 53])(
    "refuses the count %j",
    (value) => {
      expect(() =>
        validateSeedExpectations(counts({ "public.profiles": value })),
      ).toThrow(/whole number of rows/);
    },
  );
});

describe("countSql", () => {
  it("quotes both identifiers", () => {
    expect(countSql("public.profiles")).toBe(
      'SELECT count(*) FROM "public"."profiles";',
    );
  });

  it("refuses an unvalidated name", () => {
    expect(() => countSql("public.profiles;--")).toThrow(/not a table name/);
  });
});

describe("checkSeedCounts", () => {
  const expectations = { "public.profiles": 1, "public.tenants": 2 };

  it("passes when every count matches, and says what it verified", () => {
    const found = {
      "public.profiles": "1",
      "public.tenants": "2",
    };

    expect(
      checkSeedCounts({
        expectations,
        count: (table: keyof typeof found) => found[table],
      }),
    ).toEqual({
      ok: true,
      lines: [
        "Verified public.profiles seeded row count: 1",
        "Verified public.tenants seeded row count: 2",
      ],
    });
  });

  it("fails on a wrong count and says what it found, checking every table", () => {
    const found = {
      "public.profiles": "3",
      "public.tenants": "2",
    };

    expect(
      checkSeedCounts({
        expectations,
        count: (table: keyof typeof found) => found[table],
      }),
    ).toEqual({
      ok: false,
      lines: [
        "Expected public.profiles count to be 1 after seeding, got: 3",
        "Verified public.tenants seeded row count: 2",
      ],
    });
  });

  it("fails when the count is empty", () => {
    expect(
      checkSeedCounts({
        expectations: { "public.profiles": 1 },
        count: () => "",
      }),
    ).toEqual({
      ok: false,
      lines: ["Expected public.profiles count to be 1 after seeding, got: "],
    });
  });
});

describe("main", () => {
  const capture = () => {
    const out: string[] = [];
    const err: string[] = [];

    return {
      out,
      err,
      print: (line: string) => out.push(line),
      printError: (line: string) => err.push(line),
    };
  };

  const root = () => rootWith('{"counts": {"public.profiles": 1}}\n');

  it("exits 0 when the counts match", () => {
    const io = capture();
    expect(main({ root: root(), count: () => "1", ...io })).toBe(0);
    expect(io.out).toEqual(["Verified public.profiles seeded row count: 1"]);
    expect(io.err).toEqual([]);
  });

  it("exits 1 on a wrong count, on standard error", () => {
    const io = capture();
    expect(main({ root: root(), count: () => "3", ...io })).toBe(1);
    expect(io.err).toEqual([
      "Expected public.profiles count to be 1 after seeding, got: 3",
    ]);
  });

  it("exits 1 without DATABASE_URL", () => {
    const io = capture();
    expect(main({ root: root(), env: {}, ...io })).toBe(1);
    expect(io.err.join("\n")).toMatch(/Set DATABASE_URL/);
  });

  it("exits 1 on a malformed expectation file, before counting", () => {
    const io = capture();
    let counted = false;
    const bad = rootWith('{"counts": {"profiles": 1}}\n');
    expect(
      main({
        root: bad,
        count: () => {
          counted = true;

          return "1";
        },
        ...io,
      }),
    ).toBe(1);
    expect(counted).toBe(false);
    expect(io.err.join("\n")).toMatch(/schema-qualified table name/);
  });
});

// The script as the step runs it, against a fake psql that answers from the
// tracked expectations (or wrongly, or fails), and records what it was given.
describe.runIf(process.platform !== "win32")(
  "node scripts/verify/seed-counts.mjs",
  () => {
    const expectations = readSeedExpectations();

    const databaseUrl =
      "postgresql://postgres:postgres@127.0.0.1:5432/seed_counts_fixture";

    function fakePsql(body: string) {
      const dir = mkdtempSync(path.join(scratch, "psql-"));
      const bin = path.join(dir, "psql");
      writeFileSync(
        bin,
        `#!/usr/bin/env bash\nprintf '%s\\n' "$@" >> "${dir}/args"\nprintf '%s|%s\\n' "\${PGPASSWORD:-}" "\${PGHOSTADDR:-}" >> "${dir}/env"\n${body}\n`,
      );
      chmodSync(bin, 0o755);

      return {
        bin,
        args: () => readFileSync(path.join(dir, "args"), "utf-8"),
        env: () => readFileSync(path.join(dir, "env"), "utf-8"),
      };
    }

    const run = (bin: string, env: NodeJS.ProcessEnv = {}) =>
      spawnSync(process.execPath, ["scripts/verify/seed-counts.mjs"], {
        encoding: "utf-8",
        env: {
          ...process.env,
          PSQL_BIN: bin,
          DATABASE_URL: databaseUrl,
          ...env,
        },
      });

    it("exits 0 when the database holds the expected counts", () => {
      const cases = Object.entries(expectations)
        .map(([table, count]) => {
          const [schema, name] = table.split(".");

          return `  *'"${schema}"."${name}"'*) echo " ${count} " ;;`;
        })
        .join("\n");

      const psql = fakePsql(
        `sql="\${@: -1}"\ncase "$sql" in\n${cases}\n  *) exit 3 ;;\nesac`,
      );

      const result = run(psql.bin, { PGHOSTADDR: "10.9.9.9" });
      expect(result.status, result.stderr).toBe(0);

      for (const [table, count] of Object.entries(expectations)) {
        expect(result.stdout).toContain(
          `Verified ${table} seeded row count: ${count}`,
        );
      }

      // Council round 2, A8b: through the shared runner (scripts/lib/psql.mjs).
      // psql gets the URL's parsed parts as libpq keywords (H11), never its
      // password; the password travels in PGPASSWORD, and an ambient
      // PGHOSTADDR cannot redirect the connection.
      const tables = Object.keys(expectations).length;
      const args = psql.args().split("\n");
      expect(
        args.filter(
          (arg) =>
            arg ===
            "host='127.0.0.1' port='5432' dbname='seed_counts_fixture' user='postgres'",
        ),
      ).toHaveLength(tables);
      expect(args.join("\n")).not.toContain("postgres:postgres@");
      expect(psql.env().trim().split("\n")).toEqual(
        Array.from({ length: tables }, () => "postgres|"),
      );
    });

    it("exits 1 on a wrong count and reports it", () => {
      const result = run(fakePsql("echo -1").bin);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        `Expected public.profiles count to be ${expectations["public.profiles"]} after seeding, got: -1`,
      );
    });

    it("exits 1 when psql fails, and says so", () => {
      const result = run(fakePsql('echo "connection refused" >&2; exit 2').bin);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(
        /psql could not count public\.profiles: connection refused/,
      );
    });

    it("exits 1 without DATABASE_URL", () => {
      const result = run(fakePsql("echo 1").bin, { DATABASE_URL: "" });
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/Set DATABASE_URL/);
    });
  },
);
