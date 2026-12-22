import { readFileSync } from "node:fs";

import { assert, describe, expect, it } from "vitest";

import { processSignals } from "./support/process-signals";
import {
  DEFAULTS,
  TENANTS_STATEMENT,
  USAGE,
  main,
  parseArguments,
} from "../../../scripts/db/backfill-donor-giving.mjs";

const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const DONOR = "aaaaaaaa-0000-4000-8000-000000000001";
const K1 = "cad:2026-01-01:15";
const K2 = "usd:2026-04-01:3";
const K3 = "usd:2026-11-01:0";
const COMPLETE = "ok true 6 6 0 0 0 0";
const local = "postgresql://postgres:secret-value@127.0.0.1:54322/postgres";

const REBUILD =
  /private\.rebuild_giving_month\('([0-9a-f-]{36})'::uuid, (?:'([a-z]{3})'::text, '(\d{4}-\d{2}-\d{2})'::date, (\d+)::smallint|NULL::text, NULL::date, NULL::smallint), (\d+)\)/;

type Call = {
  kind: "tenants" | "batch" | "check";
  sql: string;
  tenant?: string;
  after?: string | null;
  size?: number;
};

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

    const batch = REBUILD.exec(sql);

    if (batch) {
      const [, tenant, currency, month, shard, size] = batch;
      assert.isDefined(size);
      const after = currency ? `${currency}:${month}:${shard}` : null;
      const call: Call = { kind: "batch", sql, tenant, after, size: +size };
      calls.push(call);
      script.onBatch?.(call);
      const answer = pending.get(`${tenant}/${after ?? "start"}`)?.shift();

      if (answer instanceof Error) {
        throw answer;
      }

      return `${answer ?? "ok "}\n`;
    }

    const check =
      /record_giving_month_coverage\('([0-9a-f-]{36})'::uuid\)/.exec(sql);

    if (check) {
      const [, tenant] = check;
      const call: Call = { kind: "check", sql, tenant };
      calls.push(call);
      script.onCheck?.(call);

      const answer =
        Object.entries(script.checks ?? {}).find(
          ([id]) => id === tenant,
        )?.[1] ?? COMPLETE;

      if (answer instanceof Error) {
        throw answer;
      }

      return `${answer}\n`;
    }

    throw new Error(`unexpected statement: ${sql.slice(0, 200)}`);
  };

  return { run, calls };
}

async function months(
  argv: string[],
  db: ReturnType<typeof fakeDatabase>,
  signals = processSignals(),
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
      sleep: async () => undefined,
      signals,
    },
  );

  return { status, lines, errors, output: [...lines, ...errors].join("\n") };
}

const parsed = (argv: string[]) => {
  try {
    return parseArguments(argv);
  } catch (error) {
    return String(error);
  }
};

const callSequence = (calls: Call[]) =>
  calls.map((c) => [c.kind, c.tenant ?? null, c.after ?? null]);

const deadline = () =>
  new Error("the client ran past its deadline (ETIMEDOUT)", {
    cause: { code: "ETIMEDOUT" },
  });

describe("backfill months arguments", () => {
  it("reads --months for one organization with an optional bucket cursor, or for all of them, with a batch of 16 by default, from 1 to 16", () => {
    expect(parsed(["--months", "--tenant-id", T1.toUpperCase()])).toEqual({
      ...DEFAULTS,
      batchSize: 16,
      verifyOnly: false,
      months: true,
      tenantId: T1,
    });
    expect(
      parsed(["--tenant-id", T1, "--months", "--after-bucket", K2]),
    ).toMatchObject({ months: true, tenantId: T1, afterBucket: K2 });
    expect(
      parsed(["--months", "--all-tenants", "--batch-size", "1"]),
    ).toMatchObject({ months: true, allTenants: true, batchSize: 1 });
    expect(parsed(["--months", "--all-tenants", "--verify-only"])).toEqual({
      ...DEFAULTS,
      batchSize: 16,
      verifyOnly: true,
      months: true,
      allTenants: true,
    });
  });

  it("keeps the donor mode's batch of 200 by default and its bound of 1000, untouched by the months default", () => {
    expect(DEFAULTS.batchSize).toBe(200);
    expect(parsed(["--tenant-id", T1])).toMatchObject({ batchSize: 200 });
    expect(parsed(["--all-tenants", "--batch-size", "1000"])).toMatchObject({
      batchSize: 1000,
    });
  });

  it("names the months mode and its cursor in USAGE and keeps the donor lines first", async () => {
    expect(USAGE).toMatch(
      /^usage: node scripts\/db\/backfill-donor-giving\.mjs --tenant-id <uuid> \[--after-donor <uuid>\] \| --all-tenants\n/,
    );
    expect(USAGE).toContain(
      "--months --tenant-id <uuid> [--after-bucket <currency>:<YYYY-MM-01>:<shard>] | --months --all-tenants",
    );
    expect(USAGE).toContain("[--batch-size 1..16, default 16]");
    expect((await months(["--help"], fakeDatabase())).lines).toEqual([USAGE]);
  });

  it.each([
    ["--months --all-tenants --batch-size 0", /1 to 16/],
    ["--months --all-tenants --batch-size 17", /1 to 16/],
    ["--batch-size 17 --months --all-tenants", /1 to 16/],
    [
      `--months --tenant-id ${T1} --after-donor ${DONOR}`,
      /with --after-bucket/,
    ],
    [`--tenant-id ${T1} --after-bucket ${K2}`, /--after-bucket needs --months/],
    [`--months --all-tenants --after-bucket ${K2}`, /needs --tenant-id/],
    [
      `--months --tenant-id ${T1} --after-bucket ${K2} --verify-only`,
      /no --after/,
    ],
    ["--months --months --all-tenants", /--months is given twice/],
  ])("refuses %s with exit 2 before it connects", async (argv, why) => {
    const db = fakeDatabase();
    const result = await months(argv.split(" "), db);
    expect(result.status).toBe(2);
    expect(db.calls).toEqual([]);
    expect(result.errors.join("\n")).toMatch(/^error: /);
    expect(result.errors.join("\n")).toMatch(why);
  });

  it.each([
    "USD:2026-04-01:3",
    "us:2026-04-01:3",
    "usd:2026-04-02:3",
    "usd:2026-13-01:3",
    "usd:0000-01-01:3",
    "usd:2026-04-01:16",
    "usd:2026-04-01:-1",
    "usd:2026-04-01:03",
    "usd:2026-04-01",
    "usd:2026-04-01:3:0",
  ])(
    "refuses the bucket cursor %s with exit 2 before it connects",
    async (key) => {
      const db = fakeDatabase();
      const argv = ["--months", "--tenant-id", T1, "--after-bucket", key];
      const result = await months(argv, db);
      expect(result.status).toBe(2);
      expect(db.calls).toEqual([]);
      expect(result.errors.join("\n")).toMatch(/^error: --after-bucket needs /);
    },
  );
});

describe("backfill months loop on a fake database", () => {
  it("walks one organization from its bucket cursor, passing each last key on, until an empty batch, then checks it and exits 0", async () => {
    const db = fakeDatabase({
      batches: { [`${T1}/${K1}`]: [`ok ${K2}`], [`${T1}/${K2}`]: [`ok ${K3}`] },
    });

    const result = await months(
      [
        "--months",
        "--tenant-id",
        T1,
        "--after-bucket",
        K1,
        "--batch-size",
        "16",
      ],
      db,
    );

    expect(result.status, result.output).toBe(0);
    expect(callSequence(db.calls)).toEqual([
      ["batch", T1, K1],
      ["batch", T1, K2],
      ["batch", T1, K3],
      ["check", T1, null],
    ]);

    for (const call of db.calls.filter((c) => c.kind === "batch")) {
      expect(call.size).toBe(16);
      expect(call.sql).toMatch(
        /^BEGIN ISOLATION LEVEL READ COMMITTED;\nSET LOCAL lock_timeout = '2000ms';\n/,
      );
    }

    expect(db.calls.at(-1)?.sql).toMatch(
      /^BEGIN ISOLATION LEVEL READ COMMITTED;\nSET LOCAL statement_timeout = '300000ms';\n/,
    );
    expect(result.lines).toContain(
      `organization ${T1}: batch 2 committed through bucket ${K3}.`,
    );
    expect(result.lines).toContain(`organization ${T1}: rebuilt in 2 batches.`);
    expect(result.lines).toContain(
      `organization ${T1}: complete=true expected=6 stored=6 missing=0 extra=0 unready=0 mismatched=0`,
    );
    expect(result.lines.at(-1)).toBe("coverage: complete");
  });

  it("walks every organization in the order the database lists them, each from the start with a batch of 16, then checks each", async () => {
    const db = fakeDatabase({
      tenants: [T1, T2],
      batches: { [`${T1}/start`]: [`ok ${K1}`], [`${T2}/start`]: [`ok ${K2}`] },
    });

    const result = await months(["--months", "--all-tenants"], db);

    expect(result.status, result.output).toBe(0);
    expect(callSequence(db.calls)).toEqual([
      ["tenants", null, null],
      ["batch", T1, null],
      ["batch", T1, K1],
      ["batch", T2, null],
      ["batch", T2, K2],
      ["check", T1, null],
      ["check", T2, null],
    ]);
    expect(
      db.calls.filter((c) => c.kind === "batch").map((c) => c.size),
    ).toEqual([16, 16, 16, 16]);
  });

  it("passes a batch of 16 to private.rebuild_giving_month when no --batch-size is given, and 1 when it is asked for", async () => {
    for (const [argv, size] of [
      [["--months", "--tenant-id", T1], 16],
      [["--months", "--tenant-id", T1, "--batch-size", "1"], 1],
    ] as const) {
      const db = fakeDatabase();
      const result = await months([...argv], db);
      expect(result.status, result.output).toBe(0);
      expect(db.calls[0]?.sql).toContain(
        `private.rebuild_giving_month('${T1}'::uuid, NULL::text, NULL::date, NULL::smallint, ${size}) AS b;`,
      );
    }
  });

  it("only checks with --verify-only", async () => {
    const db = fakeDatabase({ tenants: [T1, T2] });

    const result = await months(
      ["--months", "--all-tenants", "--verify-only"],
      db,
    );

    expect(result.status, result.output).toBe(0);
    expect(db.calls.map((c) => c.kind)).toEqual(["tenants", "check", "check"]);
    expect(result.lines.at(-1)).toBe("coverage: complete");
  });

  it.each(["40001", "55P03", "40P01"])(
    "retries the same batch after %s and goes on (the codes are written out here)",
    async (code) => {
      const db = fakeDatabase({
        batches: { [`${T1}/start`]: [`${code} `, `${code} `, `ok ${K2}`] },
      });

      const result = await months(["--months", "--tenant-id", T1], db);

      expect(result.status, result.output).toBe(0);
      expect(
        db.calls.filter((c) => c.kind === "batch").map((c) => c.after),
      ).toEqual([null, null, null, K2]);
      expect(
        result.lines.filter((l) => l.includes(`met SQLSTATE ${code}`)),
      ).toHaveLength(2);
    },
  );

  it("stops after --max-retries retries, printing the bucket cursor in the form --after-bucket takes, and never checks", async () => {
    const db = fakeDatabase({
      batches: { [`${T1}/${K2}`]: Array.from({ length: 10 }, () => "55P03 ") },
    });

    const result = await months(
      [
        "--months",
        "--tenant-id",
        T1,
        "--after-bucket",
        K2,
        "--max-retries",
        "3",
      ],
      db,
    );

    expect(result.status).toBe(1);
    expect(db.calls.filter((c) => c.kind === "batch")).toHaveLength(4);
    expect(db.calls.some((c) => c.kind === "check")).toBe(false);
    expect(result.lines.at(-1)).toBe(
      `error: organization ${T1}: batch after ${K2} still met SQLSTATE 55P03 after 3 retries; resume with --months --tenant-id ${T1} --after-bucket ${K2}, or run again.`,
    );
  });

  it("stops at once on any other error, printing the cursor", async () => {
    const db = fakeDatabase({
      batches: { [`${T1}/start`]: [`ok ${K1}`], [`${T1}/${K1}`]: ["22023 "] },
    });

    const result = await months(["--months", "--tenant-id", T1], db);

    expect(result.status).toBe(1);
    expect(result.lines.at(-1)).toBe(
      `error: organization ${T1}: batch after ${K1} failed with SQLSTATE 22023; resume with --months --tenant-id ${T1} --after-bucket ${K1}, or run again.`,
    );
  });

  it("stops between batches on SIGINT or SIGTERM: no new call, no check, never coverage: complete, and a resume line whose cursor --after-bucket takes", async () => {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      const signals = processSignals();

      const db = fakeDatabase({
        batches: {
          [`${T1}/start`]: [`ok ${K2}`],
          [`${T1}/${K2}`]: [`ok ${K3}`],
        },
        onBatch: (call) => {
          if (call.after === null) {
            signals.emit(signal);
          }
        },
      });

      const result = await months(["--months", "--tenant-id", T1], db, signals);

      expect(result.status, signal).toBe(1);
      expect(
        db.calls.map((c) => c.kind),
        signal,
      ).toEqual(["batch"]);
      expect(result.output, signal).not.toContain("coverage: complete");
      expect(result.lines.at(-1), signal).toBe(
        `stopped: organization ${T1}; resume with --months --tenant-id ${T1} --after-bucket ${K2}, or run again.`,
      );

      const resume =
        /resume with (.+), or run again\.$/.exec(
          result.lines.at(-1) ?? "",
        )?.[1] ?? "";

      expect(parsed(resume.split(" ")), signal).toMatchObject({
        months: true,
        tenantId: T1,
        afterBucket: K2,
      });
      expect(signals.listenerCount(signal), signal).toBe(0);
    }
  });

  it("stops during the end check without printing coverage: complete and gives the months line to check again", async () => {
    const signals = processSignals();

    const db = fakeDatabase({
      tenants: [T1, T2],
      onCheck: (call) => {
        if (call.tenant === T1) {
          signals.emit("SIGINT");
        }
      },
    });

    const result = await months(["--months", "--all-tenants"], db, signals);

    expect(result.status).toBe(1);
    expect(callSequence(db.calls).filter(([kind]) => kind === "check")).toEqual(
      [["check", T1, null]],
    );
    expect(result.output).not.toContain("coverage: complete");
    expect(result.lines.at(-1)).toBe(
      `stopped: before checking organization ${T2}; not verified; check with --months --tenant-id ${T2} --verify-only, or run again.`,
    );
  });

  it("stops at once when the client deadline ends a batch: the cursor does not move, the outcome is unknown, no check runs, exit 1", async () => {
    const db = fakeDatabase({
      batches: {
        [`${T1}/start`]: [`ok ${K2}`],
        [`${T1}/${K2}`]: [deadline(), `ok ${K3}`],
      },
    });

    const result = await months(
      ["--months", "--tenant-id", T1, "--client-timeout", "60"],
      db,
    );

    expect(result.status).toBe(1);
    expect(callSequence(db.calls)).toEqual([
      ["batch", T1, null],
      ["batch", T1, K2],
    ]);
    expect(result.lines.at(-1)).toBe(
      `error: organization ${T1}: batch after ${K2} ran past --client-timeout (60 seconds); its outcome is unknown (it may have committed); resume with --months --tenant-id ${T1} --after-bucket ${K2}, or run again.`,
    );
  });

  it("reports a check ended by the client deadline in a --months --all-tenants run as not verified, checks no further organization, never prints coverage: complete, exits 1 and gives the months line to check again", async () => {
    const db = fakeDatabase({
      tenants: [T1, T2],
      checks: { [T1]: deadline() },
    });

    const result = await months(["--months", "--all-tenants"], db);

    expect(result.status).toBe(1);
    expect(callSequence(db.calls).filter(([kind]) => kind === "check")).toEqual(
      [["check", T1, null]],
    );
    expect(result.output).not.toContain("coverage: complete");
    expect(result.lines.at(-1)).toBe(
      `error: checking organization ${T1} ran past --client-timeout (900 seconds); not verified; check with --months --all-tenants --verify-only, or run again.`,
    );
  });

  it("never prints coverage: complete when a stop arrives during the last organization's check of a --months --all-tenants run, exits 1 and gives the months line to check again", async () => {
    const signals = processSignals();

    const db = fakeDatabase({
      tenants: [T1, T2],
      onCheck: (call) => {
        if (call.tenant === T2) {
          signals.emit("SIGINT");
        }
      },
    });

    const result = await months(["--months", "--all-tenants"], db, signals);

    expect(result.status).toBe(1);
    expect(result.output).not.toContain("coverage: complete");
    expect(result.lines.at(-1)).toBe(
      `stopped: after checking organization ${T2}, so coverage is not reported; check with --months --all-tenants --verify-only, or run again.`,
    );
  });

  it("starts every database call of a whole months run with --no-password and the deadline from --client-timeout", async () => {
    const db = fakeDatabase({
      tenants: [T1, T2],
      batches: { [`${T1}/start`]: [`ok ${K1}`] },
    });

    const calls: { sql: unknown }[] = [];
    const lines: string[] = [];

    const status = await main(
      ["--months", "--all-tenants", "--client-timeout", "45"],
      { BACKFILL_DATABASE_URL: local },
      {
        query: async (args: { sql: unknown }) => {
          calls.push(args);

          return await db.run(String(args.sql));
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

  it("names an incomplete organization with its bucket counts, prints coverage: NOT complete and exits 1", async () => {
    const db = fakeDatabase({
      tenants: [T1, T2],
      checks: { [T2]: "ok false 10 8 2 0 1 0" },
    });

    const result = await months(["--months", "--all-tenants"], db);

    expect(result.status).toBe(1);
    expect(result.lines).toContain(
      `organization ${T2}: complete=false expected=10 stored=8 missing=2 extra=0 unready=1 mismatched=0`,
    );
    expect(result.lines.at(-1)).toBe("coverage: NOT complete");
  });

  it("refuses a batch answer that is not a bucket key and never prints it, so no donor ID reaches the output", async () => {
    const db = fakeDatabase({ batches: { [`${T1}/start`]: [`ok ${DONOR}`] } });
    const result = await months(["--months", "--tenant-id", T1], db);
    expect(result.status).toBe(1);
    expect(result.output).not.toContain(DONOR);
    expect(result.lines.at(-1)).toMatch(
      /failed with SQLSTATE unknown; resume with --months --tenant-id/,
    );
  });

  it("prints organization IDs, bucket keys, counts and SQLSTATEs only: no other ID, no amount", async () => {
    const db = fakeDatabase({
      tenants: [T1, T2],
      batches: {
        [`${T1}/start`]: ["40001 ", `ok ${K1}`],
        [`${T1}/${K1}`]: [`ok ${K2}`],
        [`${T2}/start`]: [`ok ${K3}`],
      },
      checks: { [T2]: "ok false 4 3 1 0 0 0" },
    });

    const result = await months(["--months", "--all-tenants"], db);
    const ids = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

    expect(result.status).toBe(1);

    for (const line of result.lines) {
      expect(
        [...line.matchAll(ids)].flatMap(([id]) =>
          id === T1 || id === T2 ? [] : [id],
        ),
        line,
      ).toEqual([]);

      const words = line
        .replaceAll(ids, "ID")
        .replaceAll(/\b[a-z]{3}:\d{4}-\d{2}-01:\d{1,2}\b/g, "KEY")
        .replaceAll(/\b(SQLSTATE) [0-9A-Z]{5}\b/g, "$1 CODE");

      expect(words, line).toMatch(
        /^[A-Za-z ,.:;=()-]*(?:\d+[A-Za-z ,.:;=()-]*)*$/,
      );
      expect(words, line).not.toMatch(/\$|cents|amount|name/i);
    }
  });
});

describe("the runbook's months backfill step", () => {
  const RUNBOOK = readFileSync("docs/ops/release-job.md", "utf-8");
  const at = RUNBOOK.indexOf("### Donor giving backfill");
  const section = RUNBOOK.slice(at, RUNBOOK.indexOf("\n### ", at + 1));

  it("replaces the passage that said the step did not exist with the two command lines and the resume cursor", () => {
    expect(section).not.toMatch(/does\s+not\s+exist\s+yet/);
    expect(section).toContain(
      "node scripts/db/backfill-donor-giving.mjs --months --all-tenants",
    );
    expect(section).toContain(
      "node scripts/db/backfill-donor-giving.mjs --months --tenant-id <uuid>",
    );
    expect(section).toContain("--after-bucket <currency>:<YYYY-MM-01>:<shard>");
    expect(section).toContain("private.rebuild_giving_month");
    expect(section).toContain("private.check_giving_month_coverage");
    expect(section).toContain("private.record_giving_month_coverage");
    expect(section).toMatch(
      /`--batch-size`[^.]*1\s+to\s+16[^.]*16\s+by\s+default/,
    );
  });

  it("says when to run it, again after a Down and a second apply of either migration, never during one, and that coverage complete for every organization is the condition for any reader", () => {
    expect(section).toMatch(
      /any\s+time\s+after\s+the\s+release\s+that\s+applies\s+`20270211010000`/,
    );
    expect(section).toMatch(
      /again\s+after\s+any\s+Down\s+and\s+second\s+apply\s+of\s+`20270211010000`\s+or\s+`20270187010000`/,
    );
    expect(section).toMatch(
      /never\s+while\s+one\s+of\s+them\s+is\s+being\s+rolled\s+back\s+or\s+applied/,
    );
    expect(section).toMatch(
      /No\s+reader\s+uses\s+an\s+organization's\s+months\s+in\s+`private\.giving_month`\s+until\s+the\s+months\s+backfill\s+has\s+printed\s+its\s+counts\s+line\s+with\s+`complete=true`/,
    );
    expect(section).toMatch(/committed\s+through\s+bucket/);
    expect(section).toMatch(
      /run\s+past\s+`--client-timeout`|ran\s+past\s+`--client-timeout`/,
    );
  });

  it("says the release that adds the designated gift count needs the full months rebuild, not --verify-only, and again after its Down and second apply", () => {
    expect(section).toMatch(
      /After\s+the\s+release\s+that\s+applies\s+`20270270008000`\s+and\s+`20270270010000`,\s+run\s+`node scripts\/db\/backfill-donor-giving\.mjs --months --all-tenants`\s+once/,
    );
    expect(section).toMatch(
      /`--verify-only`\s+alone\s+answers\s+`complete=false`\s+until\s+every\s+bucket\s+of\s+the\s+organization\s+was\s+rebuilt/,
    );
    expect(section).toMatch(
      /again\s+after\s+a\s+Down\s+and\s+second\s+apply\s+of\s+`20270270008000`/,
    );
  });

  it("says the printed line resumes one organization", () => {
    expect(section).toMatch(
      /The\s+line\s+the\s+script\s+prints[\s\S]{0,200}?resumes\s+one\s+organization/,
    );
  });

  it("says a stop or an error before the first committed batch prints the line without --after-bucket", () => {
    expect(section).toMatch(
      /before\s+that\s+organization's\s+first\s+committed\s+batch\s+prints\s+the\s+line\s+without\s+`--after-bucket`/,
    );
  });

  it("says that after a resumed organization the gate is met only by --months --all-tenants, or its --verify-only once every organization was rebuilt", () => {
    expect(section).toMatch(
      /gate\s+is\s+met\s+only\s+when\s+`--months --all-tenants`\s+prints\s+`coverage: complete`,\s+or,\s+once\s+every\s+organization\s+was\s+rebuilt,\s+`--months --all-tenants --verify-only`\s+does/,
    );
  });

  it("says a stop or the client deadline during the checks prints a --verify-only line", () => {
    expect(section).toMatch(
      /A\s+stop,\s+or\s+a\s+call\s+past\s+`--client-timeout`,\s+during\s+the\s+checks\s+prints\s+a\s+`--verify-only`\s+line/,
    );
  });

  it("says a database that keeps meeting 55P03 is run again with a lower --batch-size", () => {
    expect(section).toMatch(
      /keeps\s+meeting\s+`55P03`,\s+run\s+again\s+with\s+a\s+lower\s+`--batch-size`/,
    );
  });

  it("keeps how a ready bucket moves, the rollback order and the Up's lock wait", () => {
    expect(section).toMatch(
      /A\s+bucket\s+that\s+is\s+ready\s+moves\s+by\s+the\s+amounts\s+of\s+the\s+write/,
    );
    expect(section).toMatch(
      /Roll\s+`20270211010000`\s+back\s+before\s+`20270187010000`/,
    );
    expect(section).toMatch(
      /at\s+most\s+2\s+seconds\s+at\s+each\s+lock\s+it\s+takes/,
    );
    expect(RUNBOOK.indexOf("\n### ", at + 1)).toBe(
      RUNBOOK.indexOf("\n### The database's certificate"),
    );
  });
});
