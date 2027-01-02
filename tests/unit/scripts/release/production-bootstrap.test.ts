import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  FIXTURE_ORGANIZATION,
  REFERENCE_TABLES,
  classifyCandidate,
  dataProblems,
} from "../../../../scripts/release/lib/bootstrap-data.mjs";
import {
  QUALIFICATION_CHECKS,
  assertRehearsal,
  readArtifacts,
} from "../../../../scripts/release/lib/bootstrap-evidence.mjs";
import { KNOWN_PROJECT_REFS } from "../../../../scripts/release/lib/database-target.mjs";
import {
  PRODUCTION_CANDIDATE_PROJECT_REF,
  RELEASE_ENVIRONMENTS,
  releaseEnvironmentsFor,
} from "../../../../scripts/release/lib/release-environment.mjs";
import {
  checkCandidate,
  prepareCandidate,
  readBootstrapSettings,
  runBootstrapStep,
} from "../../../../scripts/release/production-bootstrap.mjs";
import {
  assertTarget,
  readReleaseSettings,
  rebuild,
  runStep,
} from "../../../../scripts/release/release-database.mjs";

const ref = "abcdefghijklmnopqrst";
const commit = "a".repeat(40);
const digest = "b".repeat(64);

const CA = readFileSync(
  new URL("fixtures/ca/ca.crt", import.meta.url),
  "utf-8",
);

const url = (project = ref, role = "postgres") =>
  `postgresql://${role}.${project}:pw@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=verify-full`;

const env = (extra: Record<string, string> = {}) => ({
  RELEASE_BOOTSTRAP_DATABASE_URL: url(),
  RELEASE_BOOTSTRAP_DATABASE_SSL_CA: CA,
  RELEASE_BOOTSTRAP_CMS_OWNER_PASSWORD: "owner-password-owner-password-0001",
  RELEASE_BOOTSTRAP_CMS_RUNTIME_PASSWORD: "runtime-password-runtime-pass-0002",
  RELEASE_BOOTSTRAP_CONFIRMATION: `prepare ${ref}`,
  ...extra,
});

const artifacts = {
  commit,
  supabase: { head: "20270101000000", count: 2, sha256: digest },
  payload: { head: "20270101_000000_cms", count: 1, sha256: digest },
};

const evidence = "https://github.com/Asymmetric-al/core/actions/runs/1";

const record = () => ({
  version: 1,
  projectRef: KNOWN_PROJECT_REFS.preview,
  artifacts: structuredClone(artifacts),
  replayFingerprint: digest,
  qualification: Object.fromEntries(
    QUALIFICATION_CHECKS.map((name: string) => [
      name,
      { result: "passed", evidence },
    ]),
  ) as Record<string, { result: string; evidence: string }>,
});

const pristine = {
  marker: null as string | null,
  markerTable: false,
  heads: 0,
  ledger: false,
  relations: 0,
  routines: 0,
  buckets: 0,
  schemas: [] as string[],
  people: { "auth.users": 0 },
  seedFiles: null as number | null,
};

const partial = {
  ...pristine,
  marker: "disposable",
  markerTable: true,
  ledger: true,
  relations: 400,
  routines: 900,
  buckets: 8,
  schemas: ["platform", "private"],
};

describe("the production candidate's target", () => {
  it("names no candidate today, so no database step starts and nothing is read", async () => {
    expect(PRODUCTION_CANDIDATE_PROJECT_REF).toBeNull();

    for (const step of ["check", "prepare", "resume"]) {
      const readEnv = new Proxy(
        {},
        {
          get() {
            throw new Error("the environment was read");
          },
        },
      );

      await expect(runBootstrapStep(step, readEnv)).rejects.toThrow(
        "no production candidate",
      );
    }
  });

  it("is not a step or an environment of the release job", async () => {
    for (const step of ["bootstrap", "prepare", "resume", "check"]) {
      await expect(runStep(step, {})).rejects.toThrow("Unknown step");
    }

    expect(Object.keys(RELEASE_ENVIRONMENTS)).toEqual([
      "production",
      "preview",
    ]);
    expect(
      readFileSync(".github/workflows/release.yml", "utf-8"),
    ).not.toContain("production-bootstrap");
  });

  it("refuses both known projects, a malformed ref and another project's address", () => {
    for (const known of Object.values(KNOWN_PROJECT_REFS)) {
      expect(() =>
        readBootstrapSettings(
          env({ RELEASE_BOOTSTRAP_DATABASE_URL: url(known) }),
          known,
        ),
      ).toThrow("must not touch");
    }

    expect(() => readBootstrapSettings(env(), "short")).toThrow("project ref");
    expect(() =>
      readBootstrapSettings(
        env({ RELEASE_BOOTSTRAP_DATABASE_URL: url("z".repeat(20)) }),
        ref,
      ),
    ).toThrow("does not address project");
  });

  it("refuses another role, a loopback address and an unverified connection", () => {
    for (const [address, reason] of [
      [url(ref, "supabase_admin"), "as postgres"],
      [url(ref, "cms_owner"), "as postgres"],
      ["postgresql://postgres:pw@127.0.0.1:5432/postgres", "loopback"],
      [url().replace("verify-full", "require"), "verify-full"],
    ] as const) {
      expect(() =>
        readBootstrapSettings(
          env({ RELEASE_BOOTSTRAP_DATABASE_URL: address }),
          ref,
        ),
      ).toThrow(reason);
    }
  });

  it("refuses each missing input and equal CMS passwords", () => {
    for (const name of [
      "RELEASE_BOOTSTRAP_DATABASE_URL",
      "RELEASE_BOOTSTRAP_DATABASE_SSL_CA",
      "RELEASE_BOOTSTRAP_CMS_OWNER_PASSWORD",
      "RELEASE_BOOTSTRAP_CMS_RUNTIME_PASSWORD",
    ]) {
      expect(() => readBootstrapSettings(env({ [name]: "" }), ref)).toThrow(
        name,
      );
    }

    expect(() =>
      readBootstrapSettings(
        env({
          RELEASE_BOOTSTRAP_CMS_RUNTIME_PASSWORD:
            env().RELEASE_BOOTSTRAP_CMS_OWNER_PASSWORD,
        }),
        ref,
      ),
    ).toThrow("different passwords");
  });

  it("refuses to run beside the release job's own inputs, the seed password included", () => {
    for (const name of [
      "RELEASE_DATABASE_URL",
      "RELEASE_ENVIRONMENT",
      "RELEASE_SEED_LOGIN_PASSWORD",
      "RELEASE_ALLOW_LOOPBACK_DATABASE",
    ]) {
      expect(() => readBootstrapSettings(env({ [name]: "x" }), ref)).toThrow(
        name,
      );
    }
  });

  it("keeps both release environments off a named candidate and changes nothing while none is named", () => {
    expect(releaseEnvironmentsFor(null)).toEqual(RELEASE_ENVIRONMENTS);
    expect(RELEASE_ENVIRONMENTS.preview.forbiddenRefs).toEqual([
      KNOWN_PROJECT_REFS.development,
    ]);
    expect(RELEASE_ENVIRONMENTS.production.forbiddenRefs).toEqual([
      KNOWN_PROJECT_REFS.preview,
    ]);
    const named = releaseEnvironmentsFor(ref);
    expect(named.preview.forbiddenRefs).toEqual([
      KNOWN_PROJECT_REFS.development,
      ref,
    ]);
    expect(named.production).toEqual({
      ...RELEASE_ENVIRONMENTS.production,
      forbiddenRefs: [KNOWN_PROJECT_REFS.preview, ref],
    });
  });

  it.each(["production", "preview"] as const)(
    "refuses a named candidate as a regular %s release target",
    (environment) => {
      const settings = readReleaseSettings({
        RELEASE_ENVIRONMENT: environment,
        RELEASE_SUPABASE_PROJECT_REF: ref,
        RELEASE_DATABASE_URL: url(),
      });

      const target = (candidateRef: string | null) => () =>
        assertTarget({
          ...settings,
          policy: releaseEnvironmentsFor(candidateRef)[environment],
        });

      expect(target(null)).not.toThrow();
      expect(target(ref)).toThrow(`must not touch Supabase project ${ref}`);
    },
  );

  it.each(["first", "disposable"])(
    "never rebuilds, and so never seeds, the candidate (%s)",
    async (mode) => {
      const query = vi.fn();
      const runCommand = vi.fn();
      await expect(
        rebuild({
          settings: readReleaseSettings({
            RELEASE_ENVIRONMENT: mode === "first" ? "production" : "preview",
            RELEASE_SUPABASE_PROJECT_REF: ref,
            RELEASE_DATABASE_URL: url(),
          }),
          mode,
          signoff: "empty-project",
          confirmation: `rebuild ${ref}`,
          productionCandidateRef: ref,
          now: undefined,
          sleep: undefined,
          query,
          runCommand,
        }),
      ).rejects.toThrow("production candidate");
      expect(query).not.toHaveBeenCalled();
      expect(runCommand).not.toHaveBeenCalled();
    },
  );
});

describe("the candidate's state", () => {
  it("tells a pristine project, a partly prepared one and a closed one apart", () => {
    expect(classifyCandidate(pristine)).toBe("pristine");
    expect(classifyCandidate(partial)).toBe("partial");
    expect(classifyCandidate({ ...pristine, ledger: true })).toBe("partial");
    expect(classifyCandidate({ ...partial, heads: 2 })).toBe("closed");
  });

  it.each([
    ["a public relation", { relations: 1 }, "not pristine"],
    ["a public routine", { routines: 1 }, "not pristine"],
    ["an application schema", { schemas: ["cms"] }, "not pristine"],
    ["a storage bucket", { buckets: 1 }, "not pristine"],
    ["a login", { people: { "auth.users": 1 } }, "auth.users"],
    ["a seed record", { ledger: true, seedFiles: 1 }, "seed run"],
    ["a shared marker", { marker: "shared", markerTable: true }, "marked"],
    [
      "a production marker",
      { marker: "production", markerTable: true },
      "marked",
    ],
    [
      "an emptied marker",
      { ledger: true, markerTable: true },
      "without a marker",
    ],
  ])("refuses %s", (_, change, reason) => {
    expect(() => classifyCandidate({ ...pristine, ...change })).toThrow(reason);
  });

  it("refuses a shared or production marker and people however far it got", () => {
    for (const [change, reason] of [
      [{ marker: "shared" }, "marked shared"],
      [{ marker: "production", heads: 2 }, "marked production"],
      [{ people: { "public.donations": 1 } }, "public.donations"],
    ] as const) {
      expect(() => classifyCandidate({ ...partial, ...change })).toThrow(
        reason,
      );
    }
  });
});

describe("zero data", () => {
  const clean = {
    missing: [] as string[],
    people: {},
    seedFiles: null as number | null,
    tables: [
      { name: "public.currency_metadata", rows: 165, tenantRows: 0 },
    ] as { name: string; rows: number | null; tenantRows: number | null }[],
  };

  it("accepts reference rows only, and accepts two recorded migration heads only when explicitly allowed", () => {
    expect(dataProblems(clean)).toEqual([]);

    const twoHeads = {
      ...clean,
      tables: [
        ...clean.tables,
        { name: "platform.migration_heads", rows: 2, tenantRows: 0 },
      ],
    };

    expect(dataProblems(twoHeads)).toEqual([
      "platform.migration_heads holds 2 row(s)",
    ]);
    expect(dataProblems(twoHeads, { allowRecordedHeads: true })).toEqual([]);

    for (const rows of [1, 3]) {
      expect(
        dataProblems(
          {
            ...clean,
            tables: [
              ...clean.tables,
              { name: "platform.migration_heads", rows, tenantRows: 0 },
            ],
          },
          { allowRecordedHeads: true },
        ),
      ).toEqual([`platform.migration_heads holds ${rows} row(s)`]);
    }
  });

  it("names an unlisted table, an unreadable one, tenant rows, a missing table and a seed", () => {
    const problems = dataProblems({
      missing: ["public.donations"],
      people: {},
      seedFiles: 1,
      tables: [
        { name: "public.brand_new", rows: 1, tenantRows: 0 },
        { name: "private.sealed", rows: null, tenantRows: null },
        { name: "public.field_policies", rows: 9, tenantRows: 1 },
      ],
    }).join("\n");

    for (const named of [
      "public.brand_new",
      "private.sealed",
      "public.field_policies",
      "public.donations",
      "seed",
    ]) {
      expect(problems).toContain(named);
    }
  });

  it("lists no table the demo seed writes as reference data", () => {
    const seed = readFileSync("supabase/seed.sql", "utf-8");

    const seeded = new Set(
      [...seed.matchAll(/insert\s+into\s+([a-z_]+\.[a-z_]+)/gi)].map((match) =>
        match[1]?.toLowerCase(),
      ),
    );

    expect(seeded.size).toBeGreaterThan(30);
    expect(REFERENCE_TABLES.filter((name) => seeded.has(name))).toEqual([]);
  });

  it("names the organization exactly as the init migration inserts it", () => {
    const init = readFileSync(
      "supabase/migrations/20250101000000_init_schema.sql",
      "utf-8",
    );

    expect(init).toContain(
      `VALUES ('${FIXTURE_ORGANIZATION.id}', '${FIXTURE_ORGANIZATION.name}', '${FIXTURE_ORGANIZATION.slug}')`,
    );
  });
});

describe("the rehearsal record", () => {
  it("accepts the same artifacts with every qualification passed", () => {
    expect(() =>
      assertRehearsal({ record: record(), artifacts, replayDigest: digest }),
    ).not.toThrow();
  });

  it("refuses another commit, other migrations, another replay, another project and an unknown key", () => {
    const base = record();
    const { supabase, payload } = base.artifacts;
    const other = "c".repeat(64);

    const withArtifacts = (change: Partial<typeof artifacts>) => ({
      ...base,
      artifacts: { ...base.artifacts, ...change },
    });

    for (const [changed, reason] of [
      [withArtifacts({ commit: "c".repeat(40) }), "another commit"],
      [
        withArtifacts({ supabase: { ...supabase, sha256: other } }),
        "other supabase migrations",
      ],
      [
        withArtifacts({ payload: { ...payload, head: "other" } }),
        "other payload migrations",
      ],
      [{ ...base, replayFingerprint: other }, "another replay"],
      [{ ...base, projectRef: ref }, "preview project"],
      [{ ...base, version: 2 }, "unknown version"],
      [{ ...base, override: true }, "top level"],
    ] as const) {
      expect(() =>
        assertRehearsal({ record: changed, artifacts, replayDigest: digest }),
      ).toThrow(reason);
    }

    for (const broken of [null, [], "x", {}]) {
      expect(() =>
        assertRehearsal({ record: broken, artifacts, replayDigest: digest }),
      ).toThrow("top level");
    }
  });

  it.each(QUALIFICATION_CHECKS)("needs %s passed, with evidence", (name) => {
    for (const value of [
      undefined,
      { result: "skipped", evidence },
      { result: "passed", evidence: "https://example.com/1" },
    ]) {
      const base = record();

      const changed = {
        ...base,
        qualification: { ...base.qualification, [name]: value },
      };

      expect(() =>
        assertRehearsal({ record: changed, artifacts, replayDigest: digest }),
      ).toThrow(name);
    }
  });

  it("reads the artifacts of a clean checkout, and follows a changed migration", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "bootstrap-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const sql = path.join(root, "supabase", "migrations");
    const cms = path.join(root, "apps", "admin", "src", "migrations");
    mkdirSync(sql, { recursive: true });
    mkdirSync(cms, { recursive: true });
    writeFileSync(path.join(sql, "20270101000000_a.sql"), "SELECT 1;");
    writeFileSync(path.join(cms, "20270101_000000_cms.ts"), "export {};");
    const git = (args: string[]) => (args[0] === "rev-parse" ? commit : "");
    const first = readArtifacts({ root, git });
    expect(first).toMatchObject({
      commit,
      supabase: { head: "20270101000000", count: 1 },
      payload: { head: "20270101_000000_cms", count: 1 },
    });
    writeFileSync(path.join(sql, "20270101000000_a.sql"), "SELECT 2;");
    expect(readArtifacts({ root, git }).supabase.sha256).not.toBe(
      first.supabase.sha256,
    );
    expect(() =>
      readArtifacts({
        root,
        git: (args: string[]) =>
          args[0] === "rev-parse" ? commit : " M supabase/config.toml",
      }),
    ).toThrow("uncommitted");
  });
});

type Overrides = {
  confirmation?: string | undefined;
  record?: null;
  replayDigest?: string;
};

function candidate({
  state = pristine,
  tenants = [FIXTURE_ORGANIZATION],
  leftover = [],
  failing = "",
  markerAfter = "disposable",
}: {
  state?: typeof pristine;
  tenants?: object[];
  leftover?: object[];
  failing?: string;
  markerAfter?: string | null;
} = {}) {
  const events: string[] = [];
  const applied = { supabase: [] as string[], payload: [] as string[] };
  const heads: Record<string, string> = {};
  let rows = tenants;

  if (state.ledger && state.relations > 0) {
    applied.supabase.push("20260101000000");
  }

  const step = (name: string) => {
    events.push(name);

    if (name === failing) {
      throw new Error(`${name} broke`);
    }
  };

  const deps = {
    inspect: () => state,
    readTenants: () => rows,
    restoreDefaults: () => step("defaults"),
    push: () => {
      step("push");
      applied.supabase = ["20260101000000", "20270101000000"];
    },
    removeFixture: () => {
      step("remove-fixture");
      rows = [];
    },
    scan: () => {
      step("scan");

      return { missing: [], seedFiles: null, tables: leftover };
    },
    rolePasswords: () => step("passwords"),
    payload: () => {
      step("payload");
      applied.payload = ["20270101_000000_cms"];
    },
    ledgers: () => ({
      checks: (["supabase", "payload"] as const).map((ledger) => ({
        ledger,
        pending: applied[ledger].includes(artifacts[ledger].head)
          ? []
          : [artifacts[ledger].head],
        ahead: [] as string[],
      })),
    }),
    gates: () => step("gates"),
    recordHeads: () => {
      step("heads");
      heads.supabase = artifacts.supabase.head;
      heads.payload = artifacts.payload.head;
    },
    health: () => ({
      environment: markerAfter,
      heads: {
        supabase: heads.supabase ?? null,
        payload: heads.payload ?? null,
      },
    }),
  };

  const go = (mode: "prepare" | "resume", extra: Overrides = {}) =>
    prepareCandidate({
      mode,
      settings: readBootstrapSettings(env(), ref),
      confirmation: `${mode} ${ref}`,
      record: record(),
      artifacts,
      replayDigest: digest,
      deps,
      log: () => {},
      ...extra,
    });

  return { deps, events, go };
}

const ORDER = [
  "push",
  "remove-fixture",
  "scan",
  "passwords",
  "payload",
  "scan",
  "gates",
  "heads",
];

describe("preparing the candidate", () => {
  it("migrates, proves it empty twice, gates it, then records the heads last", () => {
    const { events, go } = candidate();
    go("prepare");
    expect(events).toEqual(["defaults", ...ORDER]);
  });

  it("resumes a partial run without reopening the default privileges", () => {
    const { events, go } = candidate({ state: partial });
    go("resume");
    expect(events).toEqual(ORDER);
  });

  it("touches nothing on the wrong mode, confirmation, record or a closed candidate", () => {
    const closed = { ...partial, heads: 2 };
    const half = { ...partial, heads: 1 };

    const attempts: [
      Parameters<typeof candidate>[0],
      "prepare" | "resume",
      Overrides,
      string,
    ][] = [
      [{ state: partial }, "prepare", {}, "only resume"],
      [{}, "resume", {}, "only prepare"],
      [{ state: closed }, "prepare", {}, "recorded head"],
      [{ state: half }, "resume", {}, "recorded head"],
      [{}, "prepare", { confirmation: `rebuild ${ref}` }, "to confirm"],
      [{}, "prepare", { confirmation: undefined }, "to confirm"],
      [{}, "prepare", { record: null }, "top level"],
      [{}, "prepare", { replayDigest: "c".repeat(64) }, "another replay"],
      [
        { state: partial, tenants: [{ id: "x" }] },
        "resume",
        {},
        "did not create",
      ],
      [
        { state: partial, tenants: [FIXTURE_ORGANIZATION, { id: "x" }] },
        "resume",
        {},
        "did not create",
      ],
    ];

    for (const [options, mode, extra, reason] of attempts) {
      const { events, go } = candidate(options);
      expect(() => go(mode, extra)).toThrow(reason);
      expect(events).toEqual([]);
    }
  });

  it("records no head when rows are left or any step fails, and says how to go on", () => {
    const rows = [{ name: "public.donations", rows: 1, tenantRows: 1 }];
    const stopped = candidate({ leftover: rows });
    expect(() => stopped.go("prepare")).toThrow(/public\.donations.*resume/s);
    expect(stopped.events).not.toContain("passwords");

    for (const failing of ["defaults", ...new Set(ORDER)]) {
      const { events, go } = candidate({ failing });
      expect(() => go("prepare")).toThrow(`${failing} broke`);
      expect(events.at(-1)).toBe(failing);
    }
  });

  it.each([null, "shared", "production"])(
    "stops after the migrations when the marker reads %s",
    (markerAfter) => {
      const { events, go } = candidate({ markerAfter });
      expect(() => go("prepare")).toThrow("disposable");
      expect(events).toEqual(["defaults", "push"]);
    },
  );

  it("check writes nothing, and calls a candidate prepared only with both heads and no data", () => {
    const heads = (supabase: string | null, payload: string | null) => () => ({
      environment: "disposable",
      heads: { supabase, payload },
    });

    const log = () => {};

    const closed = candidate({
      state: { ...partial, heads: 2 },
      leftover: [{ name: "platform.migration_heads", rows: 2, tenantRows: 0 }],
    });

    const ledgers = {
      applied: { supabase: ["1"], payload: ["2"] },
      checks: [{ ahead: [] as string[], pending: [] as string[] }],
    };

    const both = {
      ...closed.deps,
      health: heads("1", "2"),
      ledgers: () => ledgers,
    };

    for (const [ahead, pending] of [
      [["3"], []],
      [[], ["3"]],
    ]) {
      const drift = () => ({ ...ledgers, checks: [{ ahead, pending }] });

      expect(() =>
        checkCandidate({ deps: { ...both, ledgers: drift }, log }),
      ).toThrow(/migrations|pending/i);
    }

    expect(() =>
      checkCandidate({ deps: { ...both, health: heads("0", "2") }, log }),
    ).toThrow(/recorded heads/i);
    expect(checkCandidate({ deps: both, log })).toBe("closed");
    expect(closed.events).toEqual(["scan"]);
    expect(() =>
      checkCandidate({
        deps: {
          ...both,
          scan: () => ({
            missing: [],
            seedFiles: null,
            tables: [
              { name: "platform.migration_heads", rows: 3, tenantRows: 0 },
            ],
          }),
        },
        log,
      }),
    ).toThrow("platform.migration_heads holds 3 row(s)");
    expect(() =>
      candidate({
        leftover: [
          { name: "platform.migration_heads", rows: 2, tenantRows: 0 },
        ],
      }).go("prepare"),
    ).toThrow("platform.migration_heads holds 2 row(s)");
    expect(() =>
      checkCandidate({
        deps: { ...closed.deps, health: heads("1", null) },
        log,
      }),
    ).toThrow("Only one");
    expect(() =>
      checkCandidate({
        deps: {
          ...both,
          scan: () => ({
            missing: [],
            seedFiles: null,
            tables: [{ name: "public.donations", rows: 1, tenantRows: 1 }],
          }),
        },
        log,
      }),
    ).toThrow("public.donations");
    const fresh = candidate();
    expect(checkCandidate({ deps: fresh.deps, log })).toBe("pristine");
    expect(fresh.events).toEqual([]);
  });
});
