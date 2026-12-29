import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { processSignals } from "./support/process-signals";
import {
  DEFAULTS,
  TENANTS_STATEMENT,
  admitDatabase,
  batchStatement,
  checkStatement,
  databaseRunner,
  main,
  parseArguments,
  pauseUnlessStopped,
  UsageError,
} from "../../../scripts/db/backfill-donor-giving.mjs";
import { buildPsqlQueryInvocation } from "../../../scripts/lib/psql.mjs";

const REF = "abcdefghijklmnopqrst";
const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const D1 = "aaaaaaaa-0000-4000-8000-000000000001";
const D2 = "aaaaaaaa-0000-4000-8000-000000000002";
const D3 = "aaaaaaaa-0000-4000-8000-000000000003";
const SCRIPT = "scripts/db/backfill-donor-giving.mjs";

const ca = fileURLToPath(
  new URL("release/fixtures/ca/ca.crt", import.meta.url),
);

const local = "postgresql://postgres:secret-value@127.0.0.1:54322/postgres";
const pooled = `postgresql://postgres.${REF}:secret-value@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=verify-full&sslrootcert=${encodeURIComponent(ca)}`;

type Call = {
  kind: "tenants" | "batch" | "check";
  sql: string;
  tenant?: string;
  after?: string | null;
};

const COMPLETE = "ok true 6 6 0 0 0 0";

function fakeDatabase(
  script: {
    tenants?: string[];
    batches?: Record<string, (string | Error)[]>;
    checks?: Record<string, string | Error>;
    onBatch?: (call: Call) => void;
    onCheck?: (call: Call) => void;
  } = {},
) {
  const calls: Call[] = [];

  const pending = new Map(
    Object.entries(script.batches ?? {}).map(([k, v]) => [k, [...v]]),
  );

  const run = async (sql: string) => {
    if (sql === TENANTS_STATEMENT) {
      calls.push({ kind: "tenants", sql });

      return `${(script.tenants ?? []).join("\n")}\n`;
    }

    if (sql.includes("private.rebuild_donor_giving(")) {
      const [, tenant, after] =
        /rebuild_donor_giving\('([0-9a-f-]{36})'::uuid, (?:'([0-9a-f-]{36})'::uuid|NULL::uuid),/.exec(
          sql,
        ) ?? [];

      const call: Call = { kind: "batch", sql, tenant, after: after ?? null };
      calls.push(call);
      script.onBatch?.(call);
      const answer = pending.get(`${tenant}/${after ?? "start"}`)?.shift();

      if (answer instanceof Error) {
        throw answer;
      }

      return `${answer ?? "ok "}\n`;
    }

    if (sql.includes("private.record_crm_donor_giving(")) {
      const tenant = /record_crm_donor_giving\('([0-9a-f-]{36})'::uuid\)/.exec(
        sql,
      )?.[1];

      const call: Call = { kind: "check", sql, tenant };
      calls.push(call);
      script.onCheck?.(call);
      const answer = script.checks?.[tenant ?? ""] ?? COMPLETE;

      if (answer instanceof Error) {
        throw answer;
      }

      return `${answer}\n`;
    }

    throw new Error(`unexpected statement: ${sql}`);
  };

  return { run, calls };
}

async function backfillWith(
  argv: string[],
  db: ReturnType<typeof fakeDatabase>,
  signals = processSignals(),
  sleep: (ms: number, signal?: AbortSignal) => Promise<void> = async () =>
    undefined,
) {
  const lines: string[] = [];
  const errors: string[] = [];

  const status = await main(
    argv,
    {},
    {
      run: db.run,
      log: (l: string) => lines.push(l),
      error: (l: string) => errors.push(l),
      sleep,
      signals,
    },
  );

  return { status, lines, errors, output: [...lines, ...errors].join("\n") };
}

describe("backfill arguments", () => {
  it("identifies a missing scope as a usage error", () => {
    const missingScope = () => parseArguments([]);

    expect(missingScope).toThrow(
      expect.objectContaining({ name: "UsageError" }),
    );
    expect(missingScope).toThrow(/^name exactly one scope\./);
  });

  it("reads one organization with an optional cursor, or all of them, with the documented defaults", () => {
    expect(parseArguments(["--tenant-id", T1.toUpperCase()])).toEqual({
      ...DEFAULTS,
      verifyOnly: false,
      tenantId: T1,
    });
    expect(DEFAULTS).toEqual({
      batchSize: 200,
      lockTimeout: 2000,
      maxRetries: 5,
      checkTimeout: 600_000,
      clientTimeout: 900,
    });
    expect(
      parseArguments([
        "--all-tenants",
        "--batch-size",
        "1000",
        "--lock-timeout",
        "500",
        "--max-retries",
        "20",
        "--check-timeout",
        "60000",
        "--client-timeout",
        "7200",
        "--verify-only",
      ]),
    ).toEqual({
      allTenants: true,
      batchSize: 1000,
      lockTimeout: 500,
      maxRetries: 20,
      checkTimeout: 60_000,
      clientTimeout: 7200,
      verifyOnly: true,
    });
    expect(
      parseArguments(["--tenant-id", T1, "--client-timeout", "30"]),
    ).toMatchObject({ clientTimeout: 30 });
    expect(
      parseArguments(["--tenant-id", T1, "--after-donor", D1]),
    ).toMatchObject({ tenantId: T1, afterDonor: D1 });
    expect(parseArguments(["--help"])).toEqual({ help: true });
  });

  it.each([
    ["no scope", []],
    ["both scopes", ["--tenant-id", T1, "--all-tenants"]],
    [
      "a cursor without an organization",
      ["--all-tenants", "--after-donor", D1],
    ],
    [
      "a cursor with --verify-only",
      ["--tenant-id", T1, "--after-donor", D1, "--verify-only"],
    ],
    ["an organization that is not an ID", ["--tenant-id", "acme"]],
    ["an organization with no value", ["--tenant-id"]],
    ["a batch of 0", ["--tenant-id", T1, "--batch-size", "0"]],
    ["a batch of 1001", ["--tenant-id", T1, "--batch-size", "1001"]],
    [
      "a batch that is not a number",
      ["--tenant-id", T1, "--batch-size", "ten"],
    ],
    ["a lock timeout of 0", ["--tenant-id", T1, "--lock-timeout", "0"]],
    ["21 retries", ["--tenant-id", T1, "--max-retries", "21"]],
    ["0 retries", ["--tenant-id", T1, "--max-retries", "0"]],
    [
      "a check timeout under a second",
      ["--tenant-id", T1, "--check-timeout", "999"],
    ],
    [
      "a client deadline under 30 seconds",
      ["--tenant-id", T1, "--client-timeout", "29"],
    ],
    [
      "a client deadline over two hours",
      ["--tenant-id", T1, "--client-timeout", "7201"],
    ],
    [
      "a client deadline that is not whole seconds",
      ["--tenant-id", T1, "--client-timeout", "90.5"],
    ],
    [
      "a client deadline with no value",
      ["--tenant-id", T1, "--client-timeout"],
    ],
    ["a flag given twice", ["--tenant-id", T1, "--tenant-id", T2]],
    ["an unknown flag", ["--tenant-id", T1, "--tenant", T2]],
  ])("refuses %s with exit 2 before it connects", async (_name, argv) => {
    const db = fakeDatabase();
    const result = await backfillWith(argv, db);
    expect(result.status).toBe(2);
    expect(db.calls).toEqual([]);
    expect(result.errors.join("\n")).toMatch(/^error: /);
  });

  it.each([
    ["an address", ["--tenant-id", T1, local]],
    ["an address after a flag", ["--database-url", pooled, "--tenant-id", T1]],
    ["a password", ["--tenant-id", T1, "--password", "x"]],
    ["a password setting", ["--tenant-id", T1, "password=secret-value"]],
  ])(
    "refuses %s on the command line without repeating it",
    async (_name, argv) => {
      const db = fakeDatabase();
      const result = await backfillWith(argv, db);
      expect(result.status).toBe(2);
      expect(result.output).toMatch(/BACKFILL_DATABASE_URL/);
      expect(result.output).not.toMatch(
        /secret-value|pooler\.supabase\.com|127\.0\.0\.1/,
      );
      expect(db.calls).toEqual([]);
    },
  );
});

describe("backfill arguments named like an object's own keys", () => {
  it.each(["toString", "constructor", "__proto__", "hasOwnProperty"])(
    "refuses %s as an argument it does not understand, not as a broken number",
    (flag) => {
      expect(() => parseArguments([flag, "5", "--all-tenants"])).toThrow(
        UsageError,
      );
      expect(() => parseArguments([flag, "5", "--all-tenants"])).toThrow(
        /an argument is not understood/,
      );
    },
  );
});

type BackfillQuery = {
  databaseUrl: string;
  sql: string;
  psqlBin: string;
  baseEnv: NodeJS.ProcessEnv;
  noPassword: boolean;
  timeoutMs: number;
};

describe("backfill database runner", () => {
  it("never lets psql ask for a password, gives each call the client deadline (900 seconds unless set), and reads the environment it is given, not the process's", async () => {
    const env = { PSQL_BIN: " /opt/pg/bin/psql ", PGPASSWORD: "given" };
    const query = vi.fn(() => "ok \n");

    await expect(databaseRunner(local, env, query)("SELECT 1;")).resolves.toBe(
      "ok \n",
    );
    await expect(
      databaseRunner(local, env, query, 45_000)("SELECT 2;"),
    ).resolves.toBe("ok \n");
    expect(query).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenNthCalledWith(1, {
      databaseUrl: local,
      sql: "SELECT 1;",
      psqlBin: "/opt/pg/bin/psql",
      baseEnv: env,
      noPassword: true,
      timeoutMs: 900_000,
    } satisfies BackfillQuery);
    expect(query).toHaveBeenNthCalledWith(2, {
      databaseUrl: local,
      sql: "SELECT 2;",
      psqlBin: "/opt/pg/bin/psql",
      baseEnv: env,
      noPassword: true,
      timeoutMs: 45_000,
    } satisfies BackfillQuery);
  });

  it("starts every psql call of a whole run, the list, each batch and each check, with --no-password and the deadline from --client-timeout", async () => {
    const db = fakeDatabase({
      tenants: [T1, T2],
      batches: { [`${T1}/start`]: [`ok ${D1}`], [`${T2}/start`]: ["ok "] },
    });

    const calls: BackfillQuery[] = [];
    const lines: string[] = [];

    const status = await main(
      ["--all-tenants", "--client-timeout", "45"],
      { BACKFILL_DATABASE_URL: local },
      {
        query: async (args: BackfillQuery) => {
          calls.push(args);

          return await db.run(args.sql);
        },
        log: (l: string) => lines.push(l),
        error: (l: string) => lines.push(l),
        signals: processSignals(),
      },
    );

    expect(status, lines.join("\n")).toBe(0);
    expect(db.calls.map((c) => c.kind)).toEqual([
      "tenants",
      "batch",
      "batch",
      "batch",
      "check",
      "check",
    ]);
    expect(calls).toHaveLength(6);

    for (const call of calls) {
      expect(call).toMatchObject({
        databaseUrl: local,
        noPassword: true,
        timeoutMs: 45_000,
      });
    }
  });

  it("puts --no-password right after the connection, inline or on stdin", () => {
    for (const platform of ["linux", "win32"] as const) {
      const sql = platform === "win32" ? "x".repeat(20_000) : "SELECT 1;";

      const { args } = buildPsqlQueryInvocation({
        connection: "postgresql://127.0.0.1/db",
        sql,
        platform,
        noPassword: true,
      });

      expect(args.slice(0, 2), platform).toEqual([
        "postgresql://127.0.0.1/db",
        "--no-password",
      ]);
    }

    expect(
      buildPsqlQueryInvocation({
        connection: "postgresql://127.0.0.1/db",
        sql: "SELECT 1;",
        platform: "linux",
      }).args,
    ).not.toContain("--no-password");
  });
});

describe("backfill target (the release job's one address check)", () => {
  it("admits a database on this machine without a project ref", () => {
    expect(admitDatabase({ BACKFILL_DATABASE_URL: local })).toBe(local);
  });

  it("admits the session pooler only for the postgres role of the named project, with TLS and its CA", () => {
    expect(
      admitDatabase({
        BACKFILL_DATABASE_URL: pooled,
        BACKFILL_SUPABASE_PROJECT_REF: REF,
      }),
    ).toBe(pooled);
  });

  it.each<[string, Record<string, string>]>([
    ["no URL", {}],
    ["a hosted address with no project ref", { BACKFILL_DATABASE_URL: pooled }],
    [
      "the transaction pooler",
      {
        BACKFILL_DATABASE_URL: pooled.replace(":5432/", ":6543/"),
        BACKFILL_SUPABASE_PROJECT_REF: REF,
      },
    ],
    [
      "a hosted address of another project",
      {
        BACKFILL_DATABASE_URL: pooled,
        BACKFILL_SUPABASE_PROJECT_REF: "zyxwvutsrqponmlkjihg",
      },
    ],
    [
      "a hosted address without TLS",
      {
        BACKFILL_DATABASE_URL: pooled.replace("sslmode=verify-full&", ""),
        BACKFILL_SUPABASE_PROJECT_REF: REF,
      },
    ],
    [
      "a hosted address with no CA",
      {
        BACKFILL_DATABASE_URL: pooled.replace(/&sslrootcert=.*/, ""),
        BACKFILL_SUPABASE_PROJECT_REF: REF,
      },
    ],
    [
      "a hosted address with the system CA store",
      {
        BACKFILL_DATABASE_URL: pooled.replace(encodeURIComponent(ca), "system"),
        BACKFILL_SUPABASE_PROJECT_REF: REF,
      },
    ],
    [
      "a hosted address as another role",
      {
        BACKFILL_DATABASE_URL: pooled.replace(
          `postgres.${REF}`,
          `authenticator.${REF}`,
        ),
        BACKFILL_SUPABASE_PROJECT_REF: REF,
      },
    ],
    [
      "a local-looking address with a routing override",
      { BACKFILL_DATABASE_URL: `${local}?host=db.${REF}.supabase.co` },
    ],
  ])("refuses %s, without repeating the address", (_name, env) => {
    let message = "";

    try {
      admitDatabase(env);
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }

      message = error.message;
    }

    expect(message).toMatch(/BACKFILL_/);
    expect(message).not.toMatch(
      /secret-value|pooler\.supabase\.com|127\.0\.0\.1|supabase\.co\b/,
    );
  });

  it("refuses a loopback address carrying options as a usage error, exit 2 before any psql call, printing neither the address nor the password (psql would refuse it, and that used to read as a connection error, exit 1)", async () => {
    const withOptions = `${local}?options=-c%20statement_timeout%3D0`;

    expect(() => admitDatabase({ BACKFILL_DATABASE_URL: withOptions })).toThrow(
      UsageError,
    );

    const calls: unknown[] = [];
    const lines: string[] = [];

    const status = await main(
      ["--tenant-id", T1],
      { BACKFILL_DATABASE_URL: withOptions },
      {
        query: (args: unknown) => {
          calls.push(args);

          return "ok \n";
        },
        log: (l: string) => lines.push(l),
        error: (l: string) => lines.push(l),
        signals: processSignals(),
      },
    );

    expect(status).toBe(2);
    expect(calls).toEqual([]);
    expect(lines.join("\n")).toMatch(/^error: BACKFILL_DATABASE_URL/);
    expect(lines.join("\n")).not.toMatch(
      /secret-value|127\.0\.0\.1|54322|statement_timeout/,
    );
  });

  it("names the session pooler's port when it refuses the transaction pooler", () => {
    expect(() =>
      admitDatabase({
        BACKFILL_DATABASE_URL: pooled.replace(":5432/", ":6543/"),
        BACKFILL_SUPABASE_PROJECT_REF: REF,
      }),
    ).toThrow(/6543.*session pooler on port 5432/);
  });

  it("exits 2 on a refused target and 1 when the database cannot be reached, printing no address, secret or stack", () => {
    const refused = spawnSync(process.execPath, [SCRIPT, "--tenant-id", T1], {
      encoding: "utf-8",
      timeout: 60_000,
      env: {
        ...process.env,
        BACKFILL_DATABASE_URL: pooled,
        BACKFILL_SUPABASE_PROJECT_REF: "",
      },
    });

    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain("BACKFILL_SUPABASE_PROJECT_REF");

    const unreachable = spawnSync(
      process.execPath,
      [SCRIPT, "--tenant-id", T1],
      {
        encoding: "utf-8",
        timeout: 60_000,
        env: {
          ...process.env,
          BACKFILL_DATABASE_URL: local,
          BACKFILL_SUPABASE_PROJECT_REF: "",
          PSQL_BIN: `${ca}.missing`,
        },
      },
    );

    expect(unreachable.status).toBe(1);
    expect(unreachable.stdout).toMatch(/could not be reached/);
    expect(unreachable.stdout).toContain(`--tenant-id ${T1}`);

    for (const out of [
      refused.stdout,
      refused.stderr,
      unreachable.stdout,
      unreachable.stderr,
    ]) {
      expect(out).not.toMatch(
        /secret-value|pooler\.supabase\.com|127\.0\.0\.1|\n\s+at /,
      );
    }
  });
});

describe("backfill statements", () => {
  it("runs one rebuild per committed transaction with the lock timeout set first", () => {
    const sql = batchStatement({
      tenantId: T1,
      after: D1,
      batchSize: 50,
      lockTimeout: 750,
    });

    expect(
      sql.startsWith(
        "BEGIN ISOLATION LEVEL READ COMMITTED;\nSET LOCAL lock_timeout = '750ms';\n",
      ),
    ).toBe(true);
    expect(sql.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(sql.match(/private\.rebuild_donor_giving\(/g)).toHaveLength(1);
    expect(sql).toContain(
      `private.rebuild_donor_giving('${T1}'::uuid, '${D1}'::uuid, 50)`,
    );
    expect(
      batchStatement({
        tenantId: T1,
        after: null,
        batchSize: 1,
        lockTimeout: 1,
      }),
    ).toContain(`private.rebuild_donor_giving('${T1}'::uuid, NULL::uuid, 1)`);
    expect(sql).not.toMatch(
      /LOCK TABLE|pg_advisory|FOR UPDATE|legal_entity_receipt_sequences/i,
    );
  });

  it("runs the check under its own statement timeout and reads back counts only", () => {
    const sql = checkStatement({ tenantId: T2, checkTimeout: 1234 });
    expect(
      sql.startsWith(
        "BEGIN ISOLATION LEVEL READ COMMITTED;\nSET LOCAL statement_timeout = '1234ms';\n",
      ),
    ).toBe(true);
    expect(sql).toContain(`private.record_crm_donor_giving('${T2}'::uuid)`);
    expect(
      sql,
      "FR-141: a database rolled back past 20270276230000 has no private.record_crm_donor_giving, so the check falls back to the coverage check that stays",
    ).toContain(`private.check_donor_giving_coverage('${T2}'::uuid)`);
    expect(new Set(sql.match(/\bprivate\.\w+\(/g))).toEqual(
      new Set([
        "private.record_crm_donor_giving(",
        "private.check_donor_giving_coverage(",
      ]),
    );
    expect(sql).toMatch(/WHEN query_canceled THEN/);
  });

  it("opens the batch and the check at READ COMMITTED whatever the database or role default, so the rebuild's later statements see rows committed while it waited for the table lock", () => {
    const opening = "BEGIN ISOLATION LEVEL READ COMMITTED;\n";

    for (const sql of [
      batchStatement({
        tenantId: T1,
        after: D1,
        batchSize: 50,
        lockTimeout: 750,
      }),
      batchStatement({
        tenantId: T1,
        after: null,
        batchSize: 1,
        lockTimeout: 1,
      }),
      checkStatement({ tenantId: T2, checkTimeout: 1234 }),
    ]) {
      expect(sql.startsWith(opening), sql.slice(0, 80)).toBe(true);
      expect(sql.match(/^BEGIN\b/gm), sql.slice(0, 80)).toHaveLength(2);
    }
  });
});

describe("backfill loop on a fake database", () => {
  it("walks one organization to the end from its cursor, then checks it and exits 0", async () => {
    const db = fakeDatabase({
      batches: {
        [`${T1}/${D1}`]: [`ok ${D2}`],
        [`${T1}/${D2}`]: [`ok ${D3}`],
        [`${T1}/${D3}`]: ["ok "],
      },
    });

    const result = await backfillWith(
      ["--tenant-id", T1, "--after-donor", D1, "--batch-size", "2"],
      db,
    );

    expect(result.status).toBe(0);
    expect(db.calls.map((c) => [c.kind, c.after ?? null])).toEqual([
      ["batch", D1],
      ["batch", D2],
      ["batch", D3],
      ["check", null],
    ]);

    for (const call of db.calls.filter((c) => c.kind === "batch")) {
      expect(call.sql).toContain("SET LOCAL lock_timeout = '2000ms';");
      expect(call.sql).toContain(", 2)::text");
    }

    expect(result.lines).toContain(
      `organization ${T1}: batch 2 committed through donor ${D3}.`,
    );
    expect(result.lines).toContain(
      `organization ${T1}: complete=true expected=6 stored=6 missing=0 extra=0 unready=0 mismatched=0`,
    );
    expect(result.lines.at(-1)).toBe("coverage: complete");
  });

  it("walks every organization in the order the database lists them, each from the start", async () => {
    const db = fakeDatabase({
      tenants: [T1, T2],
      batches: { [`${T1}/start`]: [`ok ${D1}`], [`${T2}/start`]: [`ok ${D2}`] },
    });

    const result = await backfillWith(["--all-tenants"], db);

    expect(result.status).toBe(0);
    expect(
      db.calls.map((c) => [c.kind, c.tenant ?? null, c.after ?? null]),
    ).toEqual([
      ["tenants", null, null],
      ["batch", T1, null],
      ["batch", T1, D1],
      ["batch", T2, null],
      ["batch", T2, D2],
      ["check", T1, null],
      ["check", T2, null],
    ]);
  });

  it("only checks with --verify-only", async () => {
    const db = fakeDatabase();
    const result = await backfillWith(["--tenant-id", T1, "--verify-only"], db);
    expect(result.status).toBe(0);
    expect(db.calls.map((c) => c.kind)).toEqual(["check"]);
  });

  it.each([
    ["giving_only true 6 6 0 0 0 0", 0, "coverage: complete"],
    ["giving_only false 6 6 0 0 0 1", 1, "coverage: NOT complete"],
  ])(
    "FR-141: on a database without the CRM list's recorder the coverage check decides (%s), and a line says the CRM list's own rows were not checked",
    async (answer, status, last) => {
      const db = fakeDatabase({ checks: { [T1]: answer } });

      const result = await backfillWith(
        ["--tenant-id", T1, "--verify-only"],
        db,
      );

      expect(result.status).toBe(status);
      expect(result.lines.filter((l) => l.includes("not checked"))).toEqual([
        `organization ${T1}: the CRM list's own rows were not checked: this database has no private.record_crm_donor_giving (20270276230000 is not applied).`,
      ]);
      expect(result.lines.at(-1)).toBe(last);
    },
  );

  it("FR-141: says nothing about the CRM list when its rows were checked too", async () => {
    const db = fakeDatabase();
    const result = await backfillWith(["--tenant-id", T1, "--verify-only"], db);
    expect(result.lines.join("\n")).not.toContain("not checked");
  });

  it.each(["40001", "55P03", "40P01"])(
    "retries the same batch after %s and goes on (the codes are written out here, so one dropped from the script's own list fails this case)",
    async (code) => {
      const db = fakeDatabase({
        batches: { [`${T1}/start`]: [`${code} `, `${code} `, `ok ${D1}`] },
      });

      const result = await backfillWith(["--tenant-id", T1], db);

      expect(result.status).toBe(0);
      expect(
        db.calls.filter((c) => c.kind === "batch").map((c) => c.after),
      ).toEqual([null, null, null, D1]);
      expect(
        result.lines.filter((l) => l.includes(`met SQLSTATE ${code}`)),
      ).toHaveLength(2);
    },
  );

  it.each(["40001", "55P03", "40P01"])(
    "stops after --max-retries retries of %s, printing the cursor, and never checks (the codes are written out here, so one dropped from the script's own list fails this case)",
    async (code) => {
      const db = fakeDatabase({
        batches: {
          [`${T1}/${D1}`]: Array.from({ length: 10 }, () => `${code} `),
        },
      });

      const result = await backfillWith(
        ["--tenant-id", T1, "--after-donor", D1, "--max-retries", "3"],
        db,
      );

      expect(result.status).toBe(1);
      expect(db.calls.filter((c) => c.kind === "batch")).toHaveLength(4);
      expect(db.calls.some((c) => c.kind === "check")).toBe(false);
      expect(result.lines.at(-1)).toMatch(
        new RegExp(
          `still met SQLSTATE ${code} after 3 retries; resume with --tenant-id ${T1} --after-donor ${D1}`,
        ),
      );
    },
  );

  it("stops at once on any other error, printing the cursor", async () => {
    const db = fakeDatabase({
      batches: { [`${T1}/start`]: [`ok ${D1}`], [`${T1}/${D1}`]: ["23514 "] },
    });

    const result = await backfillWith(["--tenant-id", T1], db);

    expect(result.status).toBe(1);
    expect(db.calls.filter((c) => c.kind === "batch")).toHaveLength(2);
    expect(db.calls.some((c) => c.kind === "check")).toBe(false);
    expect(result.lines.at(-1)).toMatch(
      new RegExp(
        `failed with SQLSTATE 23514; resume with --tenant-id ${T1} --after-donor ${D1}`,
      ),
    );
  });

  it("stops when the database cannot be reached, without printing what it said", async () => {
    const db = fakeDatabase({
      batches: {
        [`${T1}/start`]: [
          new Error(
            "could not connect to host secret-value.pooler.supabase.com",
          ),
        ],
      },
    });

    const result = await backfillWith(["--tenant-id", T1], db);

    expect(result.status).toBe(1);
    expect(result.output).toMatch(/could not be reached/);
    expect(result.output).not.toMatch(/secret-value|pooler/);
  });

  it("handles a queued stop before starting the next committed batch", async () => {
    const signals = processSignals();

    const db = fakeDatabase({
      batches: { [`${T1}/start`]: [`ok ${D1}`] },
      onBatch: () => {
        setImmediate(() => {
          signals.emit("SIGTERM");
        });
      },
    });

    const result = await backfillWith(["--tenant-id", T1], db, signals);

    expect(result.status).toBe(1);
    expect(db.calls.map((call) => call.kind)).toEqual(["batch"]);
    expect(result.lines.at(-1)).toBe(
      `stopped: organization ${T1}; resume with --tenant-id ${T1} --after-donor ${D1}, or run again.`,
    );
    expect(signals.listenerCount("SIGTERM")).toBe(0);
  });

  it("stops between batches on SIGINT or SIGTERM, prints the last committed cursor and exits non-zero", async () => {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      const signals = processSignals();

      const db = fakeDatabase({
        batches: {
          [`${T1}/start`]: [`ok ${D1}`],
          [`${T1}/${D1}`]: [`ok ${D2}`],
        },
        onBatch: (call) => {
          if (call.after === null) {
            signals.emit(signal);
          }
        },
      });

      const result = await backfillWith(["--tenant-id", T1], db, signals);

      expect(result.status, signal).toBe(1);
      expect(
        db.calls.map((c) => c.kind),
        signal,
      ).toEqual(["batch"]);
      expect(result.lines.at(-1), signal).toBe(
        `stopped: organization ${T1}; resume with --tenant-id ${T1} --after-donor ${D1}, or run again.`,
      );
      expect(signals.listenerCount(signal), signal).toBe(0);
    }
  });

  it("catches a cancelled rebuild inside the batch as SQLSTATE 57014", () => {
    expect(
      batchStatement({
        tenantId: T1,
        after: null,
        batchSize: 2,
        lockTimeout: 2000,
      }),
    ).toMatch(
      /EXCEPTION\s+WHEN query_canceled THEN\s+PERFORM pg_catalog\.set_config\('asym\.backfill_state', '57014', true\);\s+WHEN OTHERS THEN/,
    );
  });

  it("reports a batch cancelled outside its block as cancelled with SQLSTATE 57014 and the cursor, not as unreachable, and prints nothing the database said", async () => {
    for (const reason of ["statement timeout", "user request"]) {
      const db = fakeDatabase({
        batches: {
          [`${T1}/start`]: [`ok ${D1}`],
          [`${T1}/${D1}`]: [
            new Error(
              `ERROR:  canceling statement due to ${reason}\nCONTEXT: secret-value`,
            ),
          ],
        },
      });

      const result = await backfillWith(["--tenant-id", T1], db);

      expect(result.status, reason).toBe(1);
      expect(result.lines.at(-1), reason).toBe(
        `error: organization ${T1}: batch after ${D1} was cancelled (SQLSTATE 57014); resume with --tenant-id ${T1} --after-donor ${D1}, or run again.`,
      );
      expect(result.output, reason).not.toMatch(
        /could not be reached|secret-value|CONTEXT/,
      );
      expect(
        db.calls.some((c) => c.kind === "check"),
        reason,
      ).toBe(false);
    }
  });

  it("stops at the next safe point when a signal arrives during a retry wait, printing the cursor, and runs no further batch", async () => {
    const signals = processSignals();

    const db = fakeDatabase({
      batches: {
        [`${T1}/start`]: [`ok ${D1}`],
        [`${T1}/${D1}`]: ["40001 ", `ok ${D2}`],
      },
    });

    const result = await backfillWith(
      ["--tenant-id", T1],
      db,
      signals,
      async () => {
        signals.emit("SIGTERM");
      },
    );

    expect(result.status).toBe(1);
    expect(db.calls.filter((c) => c.kind === "batch")).toHaveLength(2);
    expect(db.calls.some((c) => c.kind === "check")).toBe(false);
    expect(result.lines.at(-1)).toBe(
      `stopped: organization ${T1}; resume with --tenant-id ${T1} --after-donor ${D1}, or run again.`,
    );
  });

  it("stops before the end check when a signal arrives with the last batch, and says to check again", async () => {
    const signals = processSignals();

    const db = fakeDatabase({
      tenants: [T1, T2],
      batches: { [`${T1}/start`]: ["ok "], [`${T2}/start`]: ["ok "] },
      onBatch: (call) => {
        if (call.tenant === T2) {
          signals.emit("SIGINT");
        }
      },
    });

    const result = await backfillWith(["--all-tenants"], db, signals);

    expect(result.status).toBe(1);
    expect(db.calls.some((c) => c.kind === "check")).toBe(false);
    expect(result.lines.at(-1)).toBe(
      `stopped: before checking organization ${T1}; not verified; check with --tenant-id ${T1} --verify-only, or run again.`,
    );
  });

  it("stops during the end check when a signal ends the check, naming the organization not verified", async () => {
    const signals = processSignals();

    const db = fakeDatabase({
      tenants: [T1, T2],
      checks: { [T2]: new Error("psql: terminated by signal") },
      onCheck: (call) => {
        if (call.tenant === T2) {
          signals.emit("SIGINT");
        }
      },
    });

    const result = await backfillWith(
      ["--all-tenants", "--verify-only"],
      db,
      signals,
    );

    expect(result.status).toBe(1);
    expect(db.calls.map((c) => [c.kind, c.tenant])).toEqual([
      ["tenants", undefined],
      ["check", T1],
      ["check", T2],
    ]);
    expect(result.output).not.toMatch(/could not be reached/);
    expect(result.lines.at(-1)).toBe(
      `stopped: before checking organization ${T2}; not verified; check with --tenant-id ${T2} --verify-only, or run again.`,
    );
  });

  it("ends the retry wait as soon as a stop arrives, starts no further call, exits 1 and keeps the cursor (a stop used to wait out the pause first)", async () => {
    const signals = processSignals();
    const waits: { ms: number; signal: AbortSignal | undefined }[] = [];

    const db = fakeDatabase({
      batches: {
        [`${T1}/start`]: [`ok ${D1}`],
        [`${T1}/${D1}`]: ["55P03 ", `ok ${D2}`],
      },
    });

    const result = await backfillWith(
      ["--tenant-id", T1],
      db,
      signals,
      async (ms: number, signal?: AbortSignal) => {
        waits.push({ ms, signal });
        expect(signal?.aborted).toBe(false);
        signals.emit("SIGINT");
        expect(signal?.aborted).toBe(true);
      },
    );

    expect(result.status).toBe(1);
    expect(waits.map((w) => w.ms)).toEqual([100]);
    expect(db.calls.map((c) => [c.kind, c.after])).toEqual([
      ["batch", null],
      ["batch", D1],
    ]);
    expect(result.lines.at(-1)).toBe(
      `stopped: organization ${T1}; resume with --tenant-id ${T1} --after-donor ${D1}, or run again.`,
    );
  });

  it("pauses for the time asked unless stopped, and a stop ends the pause at once, so a stop never waits out a retry wait", async () => {
    const started = Date.now();
    await pauseUnlessStopped(20, new AbortController().signal);
    expect(Date.now() - started).toBeGreaterThanOrEqual(15);

    const stop = new AbortController();
    const hour = pauseUnlessStopped(3_600_000, stop.signal);
    stop.abort();
    await hour;

    const stopped = new AbortController();
    stopped.abort();
    await pauseUnlessStopped(3_600_000, stopped.signal);
  });

  it("runs no check and never prints coverage: complete when a stop arrives with the last batch of the only organization", async () => {
    const signals = processSignals();

    const db = fakeDatabase({
      batches: { [`${T1}/start`]: [`ok ${D1}`], [`${T1}/${D1}`]: ["ok "] },
      onBatch: (call) => {
        if (call.after === D1) {
          signals.emit("SIGTERM");
        }
      },
    });

    const result = await backfillWith(["--tenant-id", T1], db, signals);

    expect(result.status).toBe(1);
    expect(db.calls.some((c) => c.kind === "check")).toBe(false);
    expect(result.output).not.toContain("coverage: complete");
    expect(result.lines.at(-1)).toBe(
      `stopped: before checking organization ${T1}; not verified; check with --tenant-id ${T1} --verify-only, or run again.`,
    );
  });

  it("checks no further organization when a stop arrives during a check that answers, and exits 1 naming the organization not checked", async () => {
    const signals = processSignals();

    const db = fakeDatabase({
      tenants: [T1, T2],
      onCheck: (call) => {
        if (call.tenant === T1) {
          signals.emit("SIGINT");
        }
      },
    });

    const result = await backfillWith(
      ["--all-tenants", "--verify-only"],
      db,
      signals,
    );

    expect(result.status).toBe(1);
    expect(db.calls.map((c) => [c.kind, c.tenant])).toEqual([
      ["tenants", undefined],
      ["check", T1],
    ]);
    expect(result.output).not.toContain("coverage: complete");
    expect(result.lines.at(-1)).toBe(
      `stopped: before checking organization ${T2}; not verified; check with --tenant-id ${T2} --verify-only, or run again.`,
    );
  });

  it("exits 1 and never prints coverage: complete when a stop arrives during the last organization's check, even though that check answered complete", async () => {
    for (const argv of [
      ["--all-tenants", "--verify-only"],
      ["--tenant-id", T2, "--verify-only"],
    ]) {
      const signals = processSignals();

      const db = fakeDatabase({
        tenants: [T1, T2],
        onCheck: (call) => {
          if (call.tenant === T2) {
            signals.emit("SIGTERM");
          }
        },
      });

      const result = await backfillWith(argv, db, signals);

      expect(result.status, argv.join(" ")).toBe(1);
      expect(result.output, argv.join(" ")).not.toContain("coverage: complete");
      expect(result.lines.at(-1), argv.join(" ")).toBe(
        `stopped: after checking organization ${T2}, so coverage is not reported; check with ${argv.join(" ")}, or run again.`,
      );
    }
  });

  const deadline = () =>
    new Error(
      "could not run psql: it ran past its 900000 ms deadline (ETIMEDOUT)",
      {
        cause: { code: "ETIMEDOUT" },
      },
    );

  it("exits 1 and never prints coverage: complete when a stop arrives while --all-tenants reads an empty list of organizations", async () => {
    const signals = processSignals();

    const result = await backfillWith(
      ["--all-tenants"],
      {
        calls: [],
        run: async () => {
          signals.emit("SIGTERM");

          return "\n";
        },
      },
      signals,
    );

    expect(result.status).toBe(1);
    expect(result.output).not.toContain("coverage: complete");
    expect(result.lines.at(-1)).toBe(
      "stopped: no organization was checked, so coverage is not reported; run again.",
    );
  });

  it("stops at once when the client deadline ends a batch: the cursor does not move, the outcome of that batch is unknown, no check runs, exit 1", async () => {
    const db = fakeDatabase({
      batches: {
        [`${T1}/start`]: [`ok ${D1}`],
        [`${T1}/${D1}`]: [deadline(), `ok ${D2}`],
      },
    });

    const result = await backfillWith(
      ["--tenant-id", T1, "--client-timeout", "60"],
      db,
    );

    expect(result.status).toBe(1);
    expect(db.calls.map((c) => [c.kind, c.after])).toEqual([
      ["batch", null],
      ["batch", D1],
    ]);
    expect(result.lines.at(-1)).toBe(
      `error: organization ${T1}: batch after ${D1} ran past --client-timeout (60 seconds); its outcome is unknown (it may have committed); resume with --tenant-id ${T1} --after-donor ${D1}, or run again.`,
    );
    expect(result.output).not.toMatch(/could not be reached|ETIMEDOUT/);
  });

  it("reports a check ended by the client deadline as not verified, checks no further organization, exits 1 and gives the line to verify again that a stop gives, in both modes", async () => {
    const modes: [string[], string][] = [
      [["--all-tenants", "--verify-only"], "--all-tenants --verify-only"],
      [["--tenant-id", T1, "--verify-only"], `--tenant-id ${T1} --verify-only`],
    ];

    for (const [argv, again] of modes) {
      const db = fakeDatabase({
        tenants: [T1, T2],
        checks: { [T1]: deadline() },
      });

      const result = await backfillWith(argv, db);

      expect(result.status, argv.join(" ")).toBe(1);
      expect(
        db.calls.filter((c) => c.kind === "check").map((c) => c.tenant),
        argv.join(" "),
      ).toEqual([T1]);
      expect(result.output, argv.join(" ")).not.toContain("coverage: complete");
      expect(result.lines.at(-1), argv.join(" ")).toBe(
        `error: checking organization ${T1} ran past --client-timeout (900 seconds); not verified; check with ${again}, or run again.`,
      );
    }
  });

  it("reports a list of organizations ended by the client deadline as such, not as an unreachable database, and exits 1", async () => {
    const result = await backfillWith(["--all-tenants"], {
      calls: [],
      run: async () => {
        throw deadline();
      },
    });

    expect(result.status).toBe(1);
    expect(result.lines.at(-1)).toBe(
      "error: listing organizations ran past --client-timeout (900 seconds); nothing was rebuilt; run again.",
    );
  });

  it("exits non-zero when any organization is incomplete, and reports a check past its timeout as not verified", async () => {
    const db = fakeDatabase({
      tenants: [T1, T2],
      checks: { [T1]: "ok false 7 6 1 0 0 0", [T2]: "timeout" },
    });

    const result = await backfillWith(["--all-tenants"], db);

    expect(result.status).toBe(1);
    expect(result.lines).toContain(
      `organization ${T1}: complete=false expected=7 stored=6 missing=1 extra=0 unready=0 mismatched=0`,
    );
    expect(result.lines).toContain(
      `organization ${T2}: not verified (the check ran past --check-timeout).`,
    );
    expect(result.lines.at(-1)).toBe("coverage: NOT complete");

    const refused = await backfillWith(
      ["--tenant-id", T1, "--verify-only"],
      fakeDatabase({ checks: { [T1]: "42501" } }),
    );

    expect(refused.status).toBe(1);
    expect(refused.lines).toContain(
      `organization ${T1}: not verified (the check failed with SQLSTATE 42501).`,
    );
  });

  it("logs counts, IDs and SQLSTATEs only", async () => {
    const db = fakeDatabase({
      tenants: [T1, T2],
      batches: {
        [`${T1}/start`]: ["40P01 ", `ok ${D1}`],
        [`${T2}/start`]: ["ok "],
      },
      checks: { [T2]: "ok false 3 4 0 1 0 0" },
    });

    const result = await backfillWith(["--all-tenants"], db);
    const ids = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

    for (const line of result.lines) {
      const words = line
        .replaceAll(ids, "ID")
        .replaceAll(/\b(SQLSTATE) [0-9A-Z]{5}\b/g, "$1 CODE");

      expect(words, line).toMatch(
        /^[A-Za-z ,.:;=()-]*(?:\d+[A-Za-z ,.:;=()-]*)*$/,
      );
      expect(words, line).not.toMatch(/\$|cents|amount|name/i);
    }
  });
});

describe("the runbook section", () => {
  const RUNBOOK = readFileSync("docs/ops/release-job.md", "utf-8");
  const HEADING = "### Donor giving backfill";

  it("gives an export a shell can run, promises unchanged figures rather than no change, says each organization is checked at its own moment, and names the client deadline and what a stop does in a retry wait and in the checks", () => {
    const at = RUNBOOK.indexOf(HEADING);
    const section = RUNBOOK.slice(at, RUNBOOK.indexOf("\n### ", at + 1));

    expect(section).not.toContain("=<ref>");
    expect(section).toContain('BACKFILL_SUPABASE_PROJECT_REF="$PROJECT_REF"');
    expect(section).not.toContain("a second pass changes nothing");
    expect(section).toMatch(/leaves\s+every\s+figure\s+as\s+it\s+was/);
    expect(section).toContain("`updated_at`");
    expect(section).toMatch(
      /`--all-tenants`\s+reads\s+the\s+list\s+of\s+organizations\s+once\s+and\s+checks\s+each\s+one\s+at\s+its\s+own\s+moment/,
    );
    expect(section).toMatch(/currency\s+added\s+to\s+a\s+legal\s+entity/);
    expect(section).toMatch(/organization\s+created\s+after\s+the\s+list/);
    expect(section).toContain("--client-timeout");
    expect(section).toMatch(/900\s+by\s+default,\s+from\s+30\s+to\s+7200/);
    expect(section).toMatch(/--check-timeout`\s+milliseconds\s+\(600000\)/);
    expect(section).not.toContain("(300000)");
    expect(section).not.toMatch(/300\s+seconds\s+that\s+the\s+default/);
    expect(section).toMatch(
      /A\s+batch\s+prints\s+that\s+its\s+outcome\s+is\s+unknown/,
    );
    expect(section).toMatch(
      /A\s+check\s+prints\s+that\s+the\s+organization\s+is\s+not\s+verified/,
    );
    expect(section).toMatch(
      /list\s+of\s+organizations\s+prints\s+that\s+nothing\s+was\s+rebuilt/,
    );
    expect(section).not.toMatch(/organization\s+not\s+checked/);
    expect(section).toMatch(
      /names\s+the\s+organization\s+whose\s+check\s+was\s+running/,
    );
    expect(section).toMatch(
      /pause\s+before\s+a\s+retry\s+ends\s+the\s+pause\s+at\s+once/,
    );
    expect(section).toMatch(
      /stop\s+during\s+the\s+checks[\s\S]*never\s+prints\s+`coverage: complete`/,
    );
  });

  it("sits between pausing refund reduction and the database's certificate", () => {
    const at = RUNBOOK.indexOf(HEADING);
    expect(at).toBeGreaterThan(RUNBOOK.indexOf("### Pausing refund reduction"));
    expect(RUNBOOK.indexOf("\n### ", at + 1)).toBe(
      RUNBOOK.indexOf("\n### The database's certificate"),
    );
  });

  it("says when to run, how to connect, how to stop and resume, what complete looks like, that a later donor needs no second run while a new currency or a second apply of the upkeep does, and that no run overlaps the upkeep's Down or Up (D-18, AL-2681: donor creation now writes the row)", () => {
    const at = RUNBOOK.indexOf(HEADING);
    const section = RUNBOOK.slice(at, RUNBOOK.indexOf("\n### ", at + 1));

    expect(section).toContain(SCRIPT);
    expect(section).toMatch(/after the release/i);
    expect(section).toMatch(/before any reader/i);
    expect(section).toMatch(/legacy/i);
    expect(section).toContain("#connecting-as-the-job-does");
    expect(section).toContain("5432");
    expect(section).toContain("6543");
    expect(section).toContain("BACKFILL_DATABASE_URL");
    expect(section).toContain("BACKFILL_SUPABASE_PROJECT_REF");
    expect(section).toContain("Ctrl+C");
    expect(section).toContain("--after-donor");
    expect(section).toContain("private.check_donor_giving_coverage");
    expect(section).toContain("private.record_crm_donor_giving");
    expect(
      section,
      "AL-2671: until the job records an organization, its CRM list keeps the slower path, and the runbook says so",
    ).toMatch(
      /`20270276230000_al2671_crm_kept_giving_list\.sql`[\s\S]*run\s+the\s+job\s+once\s+more[\s\S]*keeps\s+the\s+slower\s+path/,
    );
    expect(
      section,
      "FR-141: a full pass rewrites the CRM rows of people who have a giving row only, and the runbook says what repairs the others and what is checked after a Down",
    ).toMatch(
      /only\s+for\s+people\s+who\s+have\s+a\s+row\s+in\s+`private\.donor_giving`[\s\S]*`private\.refresh_crm_donor_giving`[\s\S]*After\s+a\s+Down\s+of\s+`20270276230000`[\s\S]*rows\s+were\s+not\s+checked/,
    );
    expect(section).toContain("coverage: complete");
    expect(section).toMatch(/exit(s)? (status )?`?0`?/);
    expect(section).not.toMatch(/missing\s+key[\s\S]*next\s+run/);
    expect(section).toMatch(
      /created\s+after\s+a\s+run[\s\S]*no\s+second\s+run/,
    );
    expect(section).toMatch(
      /currency\s+added[\s\S]*not\s+by\s+a\s+trigger[\s\S]*run\s+the\s+script\s+again/,
    );
    expect(section).toMatch(
      /Down\s+and\s+a\s+second\s+apply\s+of\s+the\s+upkeep[\s\S]*again\s+before\s+any\s+reader\s+trusts\s+the\s+table/,
    );
    expect(section).toMatch(
      /not\s+started\s+while\s+the\s+upkeep\s+migration\s+is\s+being\s+rolled\s+back\s+or\s+applied\s+again[\s\S]*overlapped\s+one\s+is\s+run\s+again\s+from\s+the\s+start/,
    );
    expect(
      section,
      "AL-2681: an apply of the upkeep migration refused by a deadlock or a lock wait leaves nothing behind, and the runbook says to run it again",
    ).toMatch(
      /apply\s+of\s+the\s+upkeep\s+migration\s+that\s+fails\s+with\s+`40P01`\s+or\s+`55P03`\s+has\s+left\s+nothing\s+behind[\s\S]*run\s+again/,
    );
    expect(
      section,
      "AL-2681: a Down of the zero-rows migration leaves donors created before its next apply without a stored row, and the runbook says to run the job after that apply",
    ).toMatch(
      /zero-rows\s+migration\s+\(`20270197010000`\)\s+is\s+itself\s+rolled\s+back[\s\S]*donors\s+created\s+before\s+it\s+is\s+applied\s+again\s+have\s+no\s+stored\s+row[\s\S]*run\s+again\s+after\s+it\s+is\s+applied\s+again/,
    );
  });
});
