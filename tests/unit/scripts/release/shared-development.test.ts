import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { assert, describe, expect, it, onTestFinished, vi } from "vitest";

import { KNOWN_PROJECT_REFS } from "../../../../scripts/release/lib/database-target.mjs";
import {
  RELEASE_ENVIRONMENTS,
  releaseEnvironmentsFor,
} from "../../../../scripts/release/lib/release-environment.mjs";
import { sharedDevelopmentTarget } from "../../../../scripts/release/lib/shared-development.mjs";
import { listSourceMigrations } from "../../../../scripts/release/migration-heads.mjs";
import {
  readReleaseSettings,
  rebuild,
  runStep,
} from "../../../../scripts/release/release-database.mjs";
import {
  FINGERPRINT_SQL,
  buildFingerprint,
} from "../../../../scripts/release/schema-fingerprint.mjs";
import {
  SHARED_DEVELOPMENT_STEPS,
  runSharedDevelopmentStep,
} from "../../../../scripts/release/shared-development.mjs";

const development: string = KNOWN_PROJECT_REFS.development;
const candidate = "abcdefghijklmnopqrst";
const OWNER = "owner-password-owner-password-0001";
const RUNTIME = "runtime-password-runtime-pass-0002";

const CA = readFileSync(
  new URL("fixtures/ca/ca.crt", import.meta.url),
  "utf-8",
);

const address = (project = development, role = "postgres") =>
  `postgresql://${role}.${project}:login-secret@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=verify-full`;

const named = releaseEnvironmentsFor(candidate);

const separated = {
  ...named,
  production: {
    ...named.production,
    forbiddenRefs: [...named.production.forbiddenRefs, development],
  },
};

const surfaceHosts = {
  production: {
    donor_account: "donor.asymmetric.al",
    missionary: "missionary.asymmetric.al",
    staff: "admin.asymmetric.al",
  },
  "shared-development": {
    donor_account: "donor.dev.example.org",
    missionary: "missionary.dev.example.org",
    staff: "admin.dev.example.org",
  },
};

const listed = listSourceMigrations({ root: process.cwd() });

const source = {
  supabase: listed.supabase.map(String),
  payload: listed.payload.map(String),
};

const last = (names: string[]) => {
  const name = names.at(-1);
  assert.isDefined(name);

  return name;
};

const OBJECTS = [["relation public.donors", "fixture"]];

function replayFile(
  content: ReturnType<typeof buildFingerprint> = buildFingerprint(OBJECTS),
) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "shared-development-"));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "replay.json");
  writeFileSync(file, JSON.stringify(content));

  return file;
}

type Call = { sql: string; databaseUrl: string };

type Spawn = { env: Record<string, string>; input?: string };

type State = {
  marker: string | null;
  markerAfter: string | undefined;
  supabase: string[];
  payload: string[];
  heads: { supabase: string | null; payload: string | null };
  hosts: { surface: string; host: string }[];
  sweepRefusal: string;
  pushStatus: number;
  catalogOk: boolean;
};

function harness(change: Partial<State> = {}) {
  const state: State = {
    marker: "shared",
    markerAfter: undefined,
    supabase: source.supabase.slice(0, -1),
    payload: source.payload.slice(0, -1),
    heads: {
      supabase: source.supabase.at(-2) ?? null,
      payload: source.payload.at(-2) ?? null,
    },
    hosts: [],
    sweepRefusal: "",
    pushStatus: 0,
    catalogOk: true,
    ...change,
  };

  const events: string[] = [];
  const lines: string[] = [];
  const spawned: { command: string; args: string[]; options: Spawn }[] = [];

  const query = vi.fn(({ sql, databaseUrl }: Call) => {
    if (sql.includes("to_regprocedure")) {
      return { exists: true };
    }

    if (sql.includes("public.platform_health()::text")) {
      return { environment: state.marker, expected_heads: state.heads };
    }

    if (sql.includes("'open'")) {
      return { open: false };
    }

    if (sql.includes("'published_logins'")) {
      return { published_logins: 0 };
    }

    if (sql.includes("'supabase', to_regclass")) {
      return { supabase: true, payload: true };
    }

    if (sql.includes("to_regclass('supabase_migrations.schema_migrations')")) {
      return true;
    }

    if (sql.includes("FROM supabase_migrations.schema_migrations")) {
      return state.supabase;
    }

    if (sql.includes("FROM cms.payload_migrations")) {
      return { names: state.payload, devMarker: false };
    }

    if (sql.includes("FROM pg_roles") && sql.includes("rolcanlogin;")) {
      return ["cms_owner", "cms_runtime"];
    }

    if (sql.includes("current_user")) {
      return {
        user: decodeURIComponent(new URL(databaseUrl).username).split(".")[0],
      };
    }

    if (sql.includes("'presentations', to_regclass")) {
      return { presentations: true, sites: true };
    }

    if (
      sql.includes("FROM cms.site_presentations") ||
      sql.includes("FROM public.sites")
    ) {
      return [];
    }

    if (sql.includes("private.core_surface_hosts")) {
      return { exists: true, rows: state.hosts };
    }

    if (sql.includes("withdrawn_on_rescreen")) {
      return { withdrawn: 0 };
    }

    if (sql === FINGERPRINT_SQL) {
      return OBJECTS;
    }

    throw new Error(`unexpected query: ${sql.slice(0, 80)}`);
  });

  const run = vi.fn(
    ({
      label = "",
      variables = {},
    }: {
      label?: string;
      variables?: Record<string, string>;
    }) => {
      events.push(label);

      for (const [name, host] of Object.entries(variables)) {
        if (name.startsWith("RELEASE_CORE_HOST_")) {
          state.hosts.push({
            surface: name.slice("RELEASE_CORE_HOST_".length).toLowerCase(),
            host,
          });
        }
      }

      if (variables.RELEASE_LEDGER && variables.RELEASE_HEAD) {
        state.heads = {
          ...state.heads,
          [variables.RELEASE_LEDGER]: variables.RELEASE_HEAD,
        };
        state.marker = state.markerAfter ?? state.marker;
      }

      return "";
    },
  );

  const runCommand = vi.fn(
    (command: string, args: string[], options: Spawn) => {
      spawned.push({ command, args, options });

      if (args[0]?.includes("sweep-site-presentations")) {
        events.push("sweep admission");

        return state.sweepRefusal
          ? { status: 1, stdout: "", stderr: state.sweepRefusal }
          : { status: 0, stdout: "", stderr: "" };
      }

      if (args[0] === "scripts/supabase-cli.mjs") {
        events.push("supabase push");
        state.supabase = source.supabase;

        return { status: state.pushStatus };
      }

      events.push("payload migrate");
      state.payload = source.payload;

      return { status: 0 };
    },
  );

  const catalogGates = vi.fn(() => {
    events.push("catalog gates");

    return { ok: state.catalogOk, report: "catalog" };
  });

  return {
    state,
    events,
    lines,
    spawned,
    query,
    run,
    runCommand,
    options: {
      candidateRef: candidate,
      environments: separated,
      surfaceHosts,
      query,
      run,
      runCommand,
      catalogGates,
      requirePsql: vi.fn(),
      log: (line: string) => {
        lines.push(line);
      },
    },
  };
}

const env = (extra: Record<string, string> = {}) => ({
  RELEASE_DEVELOPMENT_DATABASE_URL: address(),
  RELEASE_DEVELOPMENT_DATABASE_SSL_CA: CA,
  RELEASE_DEVELOPMENT_CMS_OWNER_PASSWORD: OWNER,
  RELEASE_DEVELOPMENT_CMS_RUNTIME_PASSWORD: RUNTIME,
  RELEASE_DEVELOPMENT_CONFIRMATION: `migrate ${development}`,
  ...extra,
});

const migrateEnv = (extra: Record<string, string> = {}) =>
  env({ RELEASE_DEVELOPMENT_REPLAY_FINGERPRINT: replayFile(), ...extra });

function expectUntouched(fake: ReturnType<typeof harness>) {
  expect(fake.run).not.toHaveBeenCalled();
  expect(fake.events).not.toContain("supabase push");
  expect(fake.events).not.toContain("payload migrate");
}

describe("who may migrate shared development", () => {
  it("stays closed, before it reads any input, while the release job owns the project", async () => {
    const unread = new Proxy(
      {},
      {
        get() {
          throw new Error("the environment was read");
        },
        ownKeys() {
          throw new Error("the environment was read");
        },
      },
    );

    await expect(
      runSharedDevelopmentStep("check", unread, {
        candidateRef: null,
        environments: releaseEnvironmentsFor(null),
      }),
    ).rejects.toThrow("no production database of its own");

    await expect(
      runSharedDevelopmentStep("migrate", unread, {
        candidateRef: candidate,
        environments: named,
      }),
    ).rejects.toThrow("production release may still migrate");
  });

  it("pins the development project and never a production or preview one", () => {
    const target = sharedDevelopmentTarget({
      candidateRef: candidate,
      environments: separated,
    });

    expect(target.projectRef).toBe(development);
    expect(target.policy).toEqual({
      markers: ["shared"],
      forbiddenRefs: [KNOWN_PROJECT_REFS.preview, candidate],
      rebuild: "never",
    });

    for (const wrong of [development, KNOWN_PROJECT_REFS.preview, "short"]) {
      expect(() =>
        sharedDevelopmentTarget({
          candidateRef: wrong,
          environments: separated,
        }),
      ).toThrow("production candidate");
    }
  });

  it("adds no environment or step to the release job, and offers no reset, seed, marker or deploy step", async () => {
    expect(SHARED_DEVELOPMENT_STEPS).toEqual(["check", "migrate"]);
    expect(Object.keys(RELEASE_ENVIRONMENTS)).not.toContain(
      "shared-development",
    );

    for (const step of ["set-marker", "first-rebuild", "seed", "deploy"]) {
      await expect(runSharedDevelopmentStep(step, {})).rejects.toThrow(
        "Unknown step",
      );
    }

    await expect(runStep("check", {})).rejects.toThrow("Unknown step");
  });

  it("carries a policy the release job's disposable rebuild refuses", async () => {
    const { policy } = sharedDevelopmentTarget({
      candidateRef: candidate,
      environments: separated,
    });

    const query = vi.fn();
    const run = vi.fn();
    const runCommand = vi.fn();

    await expect(
      rebuild({
        settings: {
          ...readReleaseSettings({
            RELEASE_ENVIRONMENT: "production",
            RELEASE_SUPABASE_PROJECT_REF: development,
            RELEASE_DATABASE_URL: address(),
          }),
          environment: "shared-development",
          policy,
        },
        mode: "disposable",
        signoff: undefined,
        confirmation: `rebuild ${development}`,
        query,
        run,
        runCommand,
        now: undefined,
        sleep: undefined,
      }),
    ).rejects.toThrow("never resets its database");
    expect(run).not.toHaveBeenCalled();
    expect(runCommand).not.toHaveBeenCalled();
  });
});

describe("the inputs", () => {
  it.each([
    ["the candidate", address(candidate), "does not address project"],
    [
      "the preview project",
      address(KNOWN_PROJECT_REFS.preview),
      "does not address project",
    ],
    ["another role", address(development, "cms_owner"), "as postgres"],
    [
      "a loopback address",
      "postgresql://postgres:pw@127.0.0.1:5432/postgres",
      "loopback",
    ],
    [
      "an unverified connection",
      address().replace("verify-full", "require"),
      "verify-full",
    ],
  ])("refuses %s before it connects", async (_, databaseUrl, reason) => {
    const fake = harness();

    await expect(
      runSharedDevelopmentStep(
        "migrate",
        migrateEnv({ RELEASE_DEVELOPMENT_DATABASE_URL: databaseUrl }),
        fake.options,
      ),
    ).rejects.toThrow(reason);
    expect(fake.query).not.toHaveBeenCalled();
    expectUntouched(fake);
  });

  it.each([
    "RELEASE_DEVELOPMENT_DATABASE_URL",
    "RELEASE_DEVELOPMENT_DATABASE_SSL_CA",
    "RELEASE_DEVELOPMENT_CMS_OWNER_PASSWORD",
    "RELEASE_DEVELOPMENT_CMS_RUNTIME_PASSWORD",
    "RELEASE_DEVELOPMENT_REPLAY_FINGERPRINT",
  ])("needs %s", async (name) => {
    const fake = harness();

    await expect(
      runSharedDevelopmentStep(
        "migrate",
        migrateEnv({ [name]: "" }),
        fake.options,
      ),
    ).rejects.toThrow(name);
    expect(fake.query).not.toHaveBeenCalled();
  });

  it("refuses a CA that is not one, another path's inputs and a wrong confirmation", async () => {
    for (const [extra, reason] of [
      [
        {
          RELEASE_DEVELOPMENT_DATABASE_SSL_CA: readFileSync(
            new URL("fixtures/ca/leaf.crt", import.meta.url),
            "utf-8",
          ),
        },
        "not a CA",
      ],
      [{ RELEASE_DATABASE_URL: "x" }, "RELEASE_DATABASE_URL"],
      [{ RELEASE_BOOTSTRAP_DATABASE_URL: "x" }, "RELEASE_BOOTSTRAP_"],
      [{ RELEASE_SEED_LOGIN_PASSWORD: "x" }, "RELEASE_SEED_LOGIN_PASSWORD"],
      [
        { RELEASE_DEVELOPMENT_CONFIRMATION: `migrate ${candidate}` },
        "to confirm",
      ],
      [{ RELEASE_DEVELOPMENT_REPLAY_FINGERPRINT: "/nonexistent" }, "replay"],
    ] as [Record<string, string>, string][]) {
      const fake = harness();

      await expect(
        runSharedDevelopmentStep("migrate", migrateEnv(extra), fake.options),
      ).rejects.toThrow(reason);
      expect(fake.query).not.toHaveBeenCalled();
    }
  });

  it("refuses a replay the gate could not compare, before it migrates", async () => {
    for (const [replay, reason] of [
      [buildFingerprint([]), "holds no objects"],
      [{ ...buildFingerprint(OBJECTS), version: 1 }, "version 1"],
    ] as const) {
      const fake = harness();

      await expect(
        runSharedDevelopmentStep(
          "migrate",
          migrateEnv({
            RELEASE_DEVELOPMENT_REPLAY_FINGERPRINT: replayFile(replay),
          }),
          fake.options,
        ),
      ).rejects.toThrow(reason);
      expect(fake.query).not.toHaveBeenCalled();
      expectUntouched(fake);
    }
  });

  it("needs its own reviewed host entry, apart from production's names", async () => {
    for (const [file, reason] of [
      [{ production: surfaceHosts.production }, "names no Core surface hosts"],
      [
        {
          ...surfaceHosts,
          "shared-development": {
            ...surfaceHosts["shared-development"],
            staff: surfaceHosts.production.staff,
          },
        },
        "production's own",
      ],
    ] as const) {
      const fake = harness();

      await expect(
        runSharedDevelopmentStep("migrate", migrateEnv(), {
          ...fake.options,
          surfaceHosts: file,
        }),
      ).rejects.toThrow(reason);
      expect(fake.query).not.toHaveBeenCalled();
    }
  });
});

describe("the database's state", () => {
  it.each([
    ["disposable", "marked disposable"],
    ["production", "marked production"],
    [null, "no marker"],
  ])("refuses a marker of %s", async (marker, reason) => {
    const fake = harness({ marker });

    await expect(
      runSharedDevelopmentStep("migrate", migrateEnv(), fake.options),
    ).rejects.toThrow(reason);
    expectUntouched(fake);
  });

  it("refuses a missing head and a ledger ahead of this commit", async () => {
    for (const [change, reason] of [
      [
        { heads: { supabase: last(source.supabase), payload: null } },
        "no recorded payload head",
      ],
      [
        { supabase: [...source.supabase, "29991231000000"] },
        "migrations this commit lacks: 29991231000000",
      ],
    ] as [Partial<State>, string][]) {
      const fake = harness(change);

      await expect(
        runSharedDevelopmentStep("migrate", migrateEnv(), fake.options),
      ).rejects.toThrow(reason);
      expectUntouched(fake);
    }
  });

  it("stops before it migrates when the Site presentation sweep refuses this environment", async () => {
    const fake = harness({
      sweepRefusal: `CMS_SWEEP_ENVIRONMENT must be production, preview or shared-development. ${RUNTIME}`,
    });

    const attempt = runSharedDevelopmentStep(
      "migrate",
      migrateEnv(),
      fake.options,
    );

    await expect(attempt).rejects.toThrow(
      "must be production, preview or shared-development",
    );
    await expect(attempt).rejects.not.toThrow(RUNTIME);
    expectUntouched(fake);
  });
});

describe("check", () => {
  it("reads only, and needs no confirmation or replay", async () => {
    const fake = harness();
    await runSharedDevelopmentStep(
      "check",
      env({ RELEASE_DEVELOPMENT_CONFIRMATION: "" }),
      fake.options,
    );
    expectUntouched(fake);
    expect(fake.events).toEqual(["sweep admission"]);
    expect(fake.lines.at(-1)).toContain("migrate may run");
  });
});

describe("migrate", () => {
  it("runs the release job's own steps in order and leaves the marker shared", async () => {
    const fake = harness();
    await runSharedDevelopmentStep("migrate", migrateEnv(), fake.options);

    expect(fake.events).toEqual([
      "sweep admission",
      "supabase push",
      "write the Core surface hosts",
      "payload migrate",
      "catalog gates",
      "record the supabase migration head",
      "record the payload migration head",
    ]);
    expect(fake.state.heads).toEqual({
      supabase: last(source.supabase),
      payload: last(source.payload),
    });
    expect(fake.state.marker).toBe("shared");
  });

  it("pushes without a seed or reset and hands no secret to an argument or a log line", async () => {
    vi.stubEnv("RELEASE_DEVELOPMENT_DATABASE_URL", address());
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const fake = harness();
    await runSharedDevelopmentStep("migrate", migrateEnv(), fake.options);

    const printed = JSON.stringify([
      fake.lines,
      fake.spawned.map(({ command, args }) => [command, args]),
    ]);

    for (const secret of [OWNER, RUNTIME, "login-secret"]) {
      expect(printed).not.toContain(secret);
    }

    expect(printed).not.toMatch(/reset|include-seed/);

    for (const { options } of fake.spawned) {
      expect(
        Object.keys(options.env).filter((name) => name.startsWith("RELEASE_")),
      ).toEqual([]);
    }

    const push = fake.spawned.find(({ args }) => args.includes("push"));
    expect(
      new URL(push?.args[push.args.indexOf("--db-url") + 1] ?? "").searchParams,
    ).toSatisfy((query: URLSearchParams) => query.has("sslrootcert"));
  });

  it("asks the sweep about its target with no Site, as cms_runtime", async () => {
    const fake = harness();
    await runSharedDevelopmentStep("migrate", migrateEnv(), fake.options);
    const sweep = fake.spawned[0]?.options;
    expect(sweep?.input).toBe("[]");
    expect(sweep?.env).toMatchObject({
      CMS_SWEEP_ENVIRONMENT: "shared-development",
      CMS_SWEEP_PROJECT_REF: development,
    });
    expect(new URL(sweep?.env.PAYLOAD_DATABASE_URI ?? "").username).toBe(
      `cms_runtime.${development}`,
    );
  });

  it.each([
    [
      "a failed push",
      { pushStatus: 1 },
      undefined,
      "Supabase migrations failed",
    ],
    [
      "failed catalog gates",
      { catalogOk: false },
      undefined,
      "Catalog gates failed",
    ],
    [
      "another schema than the replay's",
      {},
      buildFingerprint([["relation public.extra", "x"]]),
      "Catalog gates failed",
    ],
  ])(
    "records no head after %s and names this path's own next step",
    async (_, change, replay, reason) => {
      const fake = harness(change);

      const attempt = runSharedDevelopmentStep(
        "migrate",
        migrateEnv({
          RELEASE_DEVELOPMENT_REPLAY_FINGERPRINT: replayFile(replay),
        }),
        fake.options,
      );

      await expect(attempt).rejects.toThrow(reason);
      await expect(attempt).rejects.toThrow(
        "Do not dispatch the release workflow",
      );
      expect(fake.events.join(" ")).not.toContain("record the");
    },
  );

  it("stops if the marker no longer reads shared at the end", async () => {
    const fake = harness({ markerAfter: "production" });
    await expect(
      runSharedDevelopmentStep("migrate", migrateEnv(), fake.options),
    ).rejects.toThrow("marked production");
  });
});
