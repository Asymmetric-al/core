// The release job's own psql connection (scripts/release/lib/postgres.mjs):
// libpq takes the target from PG* variables built from the parsed address.
import { describe, expect, it, vi } from "vitest";

import {
  connectionEnvironment,
  runPsql,
} from "../../../../scripts/release/lib/postgres.mjs";

import { spawnFixture } from "../support/spawn-fixture";
import { HOSTILE_PG_ENV } from "../support/hostile-pg-env";

const hosted =
  "postgresql://postgres.abcdefghijklmnopqrst:pw@aws-0-us-west-2.pooler.supabase.com:5432/postgres?sslmode=verify-full";

describe("the release job's psql connection", () => {
  it.each([null, "require", "disable", "verify-ca"])(
    "refuses a hosted address with sslmode=%j even when the environment verifies TLS",
    (mode) => {
      const address = new URL(hosted);

      if (mode === null) {
        address.searchParams.delete("sslmode");
      } else {
        address.searchParams.set("sslmode", mode);
      }

      expect(() =>
        connectionEnvironment(address.href, {
          PGSSLMODE: "verify-full",
        }),
      ).toThrow(/must set sslmode=verify-full/);
    },
  );

  it("honours the query password over the login part", () => {
    expect(
      connectionEnvironment(
        "postgres://unit:login-fixture@localhost/unit?password=query-fixture",
        {},
      ).PGPASSWORD,
    ).toBe("query-fixture");
  });

  // Review L1: the builder never decodes the host, so an escaped comma or
  // slash can never become a host list or a socket directory.
  it("never decodes the host: an escaped comma is refused, not turned into a list", () => {
    expect(() =>
      connectionEnvironment(
        "postgresql://postgres.abcdefghijklmnopqrst@evil.example%2Caws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=require",
        {},
      ),
    ).toThrow(/host/);
    expect(
      connectionEnvironment(
        "postgresql://postgres.abcdefghijklmnopqrst@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=verify-full",
        {},
      ).PGHOST,
    ).toBe("aws-0-us-east-1.pooler.supabase.com");
  });

  // Review L1: the pooler authenticated with SCRAM on the preview project on
  // 18 November 2026, so a hosted server may never ask for the password in
  // clear text.
  it("requires SCRAM for a hosted address and leaves a loopback one alone", () => {
    expect(connectionEnvironment(hosted, {}).PGREQUIREAUTH).toBe(
      "scram-sha-256",
    );
    expect(
      connectionEnvironment(
        "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
        {},
      ).PGREQUIREAUTH,
    ).toBeUndefined();
  });
});

// Review L2: the release job's own psql refuses any address the one check
// refuses, so no query key or host can steer it.
describe("the release job's psql connection refuses what the one check refuses", () => {
  it.each([
    [
      "a key with a leading blank",
      "postgresql://postgres.abcdefghijklmnopqrst@aws-0-us-west-2.pooler.supabase.com:5432/postgres?sslmode=require&%20host=evil.example",
    ],
    [
      "a host list",
      "postgresql://postgres.abcdefghijklmnopqrst@evil.example,aws-0-us-west-2.pooler.supabase.com:5432/postgres?sslmode=require",
    ],
    [
      "options",
      "postgresql://postgres.abcdefghijklmnopqrst@aws-0-us-west-2.pooler.supabase.com:5432/postgres?sslmode=require&options=-c%20role%3Dauthenticator",
    ],
    [
      "an unknown key",
      "postgresql://postgres.abcdefghijklmnopqrst@aws-0-us-west-2.pooler.supabase.com:5432/postgres?sslmode=require&pgbouncer=true",
    ],
    [
      "a shape libpq reads otherwise",
      "postgres://localhost?x=@evil.example/db",
    ],
  ])("refuses %s", (_case, url) => {
    expect(() => connectionEnvironment(url, {})).toThrow(/refused/);
  });
});

const pgOnly = (env: Record<string, string | undefined>) =>
  Object.fromEntries(
    Object.entries(env).filter(([key]) => key.startsWith("PG")),
  );

describe("the release builder's ambient settings (review M3)", () => {
  it("keeps nothing of a hostile environment but what the address sets", () => {
    const env = connectionEnvironment(
      "postgresql://postgres.abcdefghijklmnopqrst:pw@aws-0-us-west-2.pooler.supabase.com:5432/postgres?sslmode=verify-full&sslrootcert=%2Fjob%2Froot.crt",
      {
        ...HOSTILE_PG_ENV,
        DATABASE_URL: "postgresql://evil",
        KEEP: "1",
      },
    );

    expect(pgOnly(env)).toEqual({
      PGHOST: "aws-0-us-west-2.pooler.supabase.com",
      PGPORT: "5432",
      PGDATABASE: "postgres",
      PGUSER: "postgres.abcdefghijklmnopqrst",
      PGPASSWORD: "pw",
      PGSSLMODE: "verify-full",
      PGSSLROOTCERT: "/job/root.crt",
      PGREQUIREAUTH: "scram-sha-256",
    });
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.KEEP).toBe("1");
  });
});

// Review N6: the release builder asks psql's version for a hosted address,
// wherever it runs, not only inside the release job's steps.
describe("the release builder on an older psql (review N6)", () => {
  const fake = (version: string) =>
    vi.fn((_bin: string, args: string[]) =>
      args[0] === "--version"
        ? { status: 0, stdout: version, stderr: "" }
        : { status: 0, stdout: "1\n", stderr: "" },
    );

  it("stops on psql 15 for a hosted address, before the query", () => {
    const run = fake("psql (PostgreSQL) 15.8\n");
    expect(() =>
      runPsql({
        databaseUrl:
          "postgresql://postgres.abcdefghijklmnopqrst:pw@aws-0-us-west-2.pooler.supabase.com:5432/postgres?sslmode=verify-full&sslrootcert=%2Fjob%2Froot.crt",
        sql: "select 1",
        run: spawnFixture(run),
        label: "probe",
      }),
    ).toThrow(/probe: .*psql 15\.8.*16 or later/);
    expect(run.mock.calls.map((c) => c[1][0])).toEqual(["--version"]);
  });

  it.each([
    "PGAPPNAME",
    "PGREQUIREAUTH",
    "pgHost",
    "DATABASE_URL",
    "database_url",
  ])("refuses reserved variable %s before any launch", (name) => {
    const run = fake("psql (PostgreSQL) 17.0");
    expect(() =>
      runPsql({
        databaseUrl: "postgres://localhost/unit",
        sql: "select 1",
        variables: { [name]: "fixture" },
        run: spawnFixture(run),
      }),
    ).toThrow(/reserved/i);
    expect(run).not.toHaveBeenCalled();
  });

  it("runs on psql 16, and asks nothing for a loopback address", () => {
    const hostedRun = fake("psql (PostgreSQL) 16.4\n");
    expect(
      runPsql({
        databaseUrl:
          "postgresql://postgres.abcdefghijklmnopqrst:pw@aws-0-us-west-2.pooler.supabase.com:5432/postgres?sslmode=verify-full&sslrootcert=%2Fjob%2Froot.crt",
        sql: "select 1",
        run: spawnFixture(hostedRun),
      }),
    ).toBe("1\n");
    const loopback = fake("psql (PostgreSQL) 15.8\n");
    runPsql({
      databaseUrl: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
      sql: "select 1",
      run: spawnFixture(loopback),
    });
    expect(loopback.mock.calls.map((c) => c[1][0])).not.toContain("--version");
  });
});

describe("what the release job says when psql fails (AL-2671)", () => {
  const failure = (stderr: string) => {
    try {
      runPsql({
        databaseUrl: "postgres://localhost/unit",
        sql: "select 1",
        label: "write",
        run: spawnFixture(() => ({ status: 3, stdout: "", stderr })),
      });
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }

    return "no failure";
  };

  it.each([
    [
      "names the error above a longer context, and hides what it hid before",
      [
        "psql:<stdin>:4: NOTICE:  starting",
        "psql:<stdin>:18: ERROR:  canceling statement due to lock timeout at postgres://unit:pw@db/unit",
        "CONTEXT:  while locking tuple (0,1)",
        'SQL statement "SELECT 1',
        '  FOR UPDATE"',
        "PL/pgSQL function inline_code_block line 5 at PERFORM",
      ],
      'write: psql exited 3. psql:<stdin>:18: ERROR:  canceling statement due to lock timeout at [redacted-connection] SQL statement "SELECT 1   FOR UPDATE" PL/pgSQL function inline_code_block line 5 at PERFORM',
    ],
    [
      "says a short answer once",
      ["psql:<stdin>:2: ERROR:  no such table", "LINE 1: SELECT"],
      "write: psql exited 3. psql:<stdin>:2: ERROR:  no such table LINE 1: SELECT",
    ],
    [
      "names a refused connection",
      ["psql: error: FATAL:  too many connections", "one", "two", "three"],
      "write: psql exited 3. psql: error: FATAL:  too many connections one two three",
    ],
    [
      "names a server that went down",
      ["psql:<stdin>:1: PANIC:  out of disk", "one", "two", "three"],
      "write: psql exited 3. psql:<stdin>:1: PANIC:  out of disk one two three",
    ],
    [
      "keeps the last three lines of an answer without a marked error",
      ["one", "two", "three", "four"],
      "write: psql exited 3. two three four",
    ],
  ])("%s", (_label, lines, message) => {
    expect(failure(`${lines.join("\n")}\n`)).toBe(message);
  });
});
