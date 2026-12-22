import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { isNumber } from "../helpers/workflow-values";

type QueryResult = {
  data?: { id: string }[] | null;
  error?: { message: string; code?: string } | null;
  count?: number | null;
};

type ClientCalls = { key: string; selects: unknown[][] };

type SupabaseFixture = {
  anonProbe: QueryResult;
  serviceHead: QueryResult;
  clients: ClientCalls[];
};

const supabase = vi.hoisted((): SupabaseFixture => ({
  anonProbe: { data: [], error: null },
  serviceHead: { error: null, count: 3 },
  clients: [],
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Observe which key constructs each client and whether campaigns receives a limited ID probe or an exact head count, including the unused anonymous client in service mode.
vi.mock("@supabase/supabase-js", () => ({
  createClient: (_url: string, key: string) => {
    const client: ClientCalls = { key, selects: [] };
    supabase.clients.push(client);

    return {
      from: (table: string) => ({
        select: (...args: unknown[]) => {
          client.selects.push([table, ...args]);

          return Object.assign(Promise.resolve(supabase.serviceHead), {
            limit: async () => supabase.anonProbe,
          });
        },
      }),
    };
  },
}));

class ExitError extends Error {
  override name = "ExitError";
  readonly code: number | undefined;
  constructor(code: number | undefined) {
    super(`process.exit(${code})`);
    this.code = code;
  }
}

const ANON_KEY = "anon-key-for-tests";
const SERVICE_KEY = "service-key-for-tests";

let logs: string[];
let errors: string[];

beforeEach(() => {
  supabase.clients.length = 0;
  logs = [];
  errors = [];
  vi.resetModules();
  vi.spyOn(process, "loadEnvFile").mockReturnValue(undefined);

  for (const name of [
    "SUPABASE_SERVICE_ROLE_KEY",
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    "AUTH_SMOKE_EMAIL",
    "AUTH_SMOKE_PASSWORD",
    "DEMO_ADMIN_EMAIL",
    "DEMO_PASSWORD",
  ]) {
    vi.stubEnv(name, "");
  }

  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://supabase.example.com/");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", ANON_KEY);
  vi.spyOn(process, "exit").mockImplementation((code) => {
    assert(code === undefined || isNumber(code));
    throw new ExitError(code);
  });
  vi.spyOn(console, "log").mockImplementation((m: string) => {
    logs.push(m);
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation((m: string) => {
    errors.push(m);
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ name: "GoTrue", version: "v2" }, { status: 200 }),
    ),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Runs the script once; resolves to the exit code it requested, if any. */
async function runSmoke(): Promise<number | undefined> {
  try {
    await import("../../../scripts/supabase-env-smoke.mjs");

    return undefined;
  } catch (error) {
    if (error instanceof ExitError) {
      return error.code;
    }

    throw error;
  }
}

test("starts the plain Node command with or without a local environment file", ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "supabase-smoke-"));
  onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));

  const script = path.resolve(
    import.meta.dirname,
    "../../../scripts/supabase-env-smoke.mjs",
  );

  const start = (env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [script], {
      cwd,
      env: { NODE_ENV: "test", ...env },
      encoding: "utf-8",
    });

  const empty = start();
  expect(empty.status).toBe(1);
  expect(empty.stderr).toContain("FAIL: NEXT_PUBLIC_SUPABASE_URL is missing");

  writeFileSync(
    path.join(cwd, ".env.local"),
    "NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:9\n",
  );
  const file = start();
  expect(file.status).toBe(1);
  expect(file.stderr).toContain("FAIL: Missing NEXT_PUBLIC_SUPABASE_ANON_KEY");

  const explicit = start({ NEXT_PUBLIC_SUPABASE_URL: "" });
  expect(explicit.status).toBe(1);
  expect(explicit.stderr).toContain(
    "FAIL: NEXT_PUBLIC_SUPABASE_URL is missing",
  );
});

describe("supabase-env-smoke anon campaigns probe (#2312)", () => {
  it.each([
    [
      "code 42501",
      { message: "permission denied for table campaigns", code: "42501" },
    ],
    [
      "a permission denied message without the code",
      { message: "Permission denied for table campaigns" },
    ],
  ])("passes when anon is denied (%s)", async (_name, error) => {
    supabase.anonProbe = { data: null, error };

    await expect(runSmoke()).resolves.toBeUndefined();
    expect(errors).toEqual([]);
    expect(logs).toContain(
      "OK: database (PostgREST) — anon is denied campaigns (expected after #2312)",
    );
    expect(logs.at(-1)).toBe("Smoke test finished.");
    expect(supabase.clients.map((c) => c.key)).toEqual([ANON_KEY]);
    const client1 = supabase.clients[0];
    assert.isDefined(client1);
    expect(client1.selects).toEqual([["campaigns", "id"]]);
  });

  it("fails with the exposure message when anon gets rows back", async () => {
    supabase.anonProbe = { data: [{ id: "c1" }], error: null };

    await expect(runSmoke()).resolves.toBe(1);
    expect(errors).toEqual([
      "FAIL: anon can read campaigns: public exposure (1 row(s))",
    ]);
    expect(logs.join("\n")).not.toMatch(/anon is denied/);
  });

  it("fails on any other error", async () => {
    supabase.anonProbe = {
      data: null,
      error: { message: "JWT expired", code: "PGRST301" },
    };

    await expect(runSmoke()).resolves.toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(
      /^FAIL: PostgREST anon query failed: JWT expired/,
    );
  });

  it("fails when anon can still query campaigns and gets an empty set", async () => {
    supabase.anonProbe = { data: [], error: null };

    await expect(runSmoke()).resolves.toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^FAIL: anon can query campaigns \(0 rows\)/);
  });

  it("keeps the service-role branch unchanged: head count, no anon probe", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
    supabase.anonProbe = { data: [{ id: "c1" }], error: null };

    await expect(runSmoke()).resolves.toBeUndefined();
    expect(errors).toEqual([]);
    expect(logs).toContain("OK: database (PostgREST) — campaigns head count=3");
    const admin = supabase.clients.find((c) => c.key === SERVICE_KEY);
    expect(admin?.selects).toEqual([
      ["campaigns", "id", { count: "exact", head: true }],
    ]);
    const anon = supabase.clients.find((c) => c.key === ANON_KEY);
    expect(anon?.selects).toEqual([]);
  });
});
