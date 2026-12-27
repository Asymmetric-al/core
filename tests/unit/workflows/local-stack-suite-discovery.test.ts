import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { assert, expect, test, vi } from "vitest";
import { z } from "zod";

import {
  discoverSuites,
  runSuites,
} from "../../../scripts/github/run-local-stack-suites.mjs";
import { suiteEnvironment } from "../../fixtures/local-stack-suite-environment.mjs";
import { SETUP_READY } from "../helpers/local-supabase-steps";
import { loadWorkflowJobs } from "../helpers/workflow-yaml";

test("runs the discovered suites in one blocking step on the fingerprinted stack", () => {
  const localJob = loadWorkflowJobs(".github/workflows/local-supabase.yml")[
    "local-supabase"
  ];

  assert.isDefined(localJob);
  const steps = localJob.steps ?? [];

  const index = steps.findIndex(
    (s) => s.run === "node scripts/github/run-local-stack-suites.mjs",
  );

  expect(index).toBeGreaterThan(
    steps.findIndex(
      (s) => s.name === "The replay fingerprints exactly as the stack does",
    ),
  );
  expect(steps[index]?.if).toBe(SETUP_READY);
  expect(steps[index]?.["continue-on-error"]).toBeUndefined();
  expect(
    steps.some((s) => s.run?.includes(".postgrest.acceptance.test.ts")),
  ).toBe(false);
});

const stack = {
  NEXT_PUBLIC_SUPABASE_URL: "API_URL",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "PUBLISHABLE_KEY",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "ANON_KEY",
  SUPABASE_SERVICE_ROLE_KEY: "SERVICE_ROLE_KEY",
  E2E_AUTH_MAIL_URL: "MAILPIT_URL",
  E2E_AUTH_MAIL_DB_URL: "DB_URL",
  LOCAL_STACK_S3_URL: "STORAGE_S3_URL",
  LOCAL_STACK_S3_REGION: "S3_PROTOCOL_REGION",
  LOCAL_STACK_S3_KEY_ID: "S3_PROTOCOL_ACCESS_KEY_ID",
  LOCAL_STACK_S3_KEY: "S3_PROTOCOL_ACCESS_KEY_SECRET",
};

const expected = {
  missionary: {
    MISSIONARY_IT_SUPABASE_URL: "API_URL",
    MISSIONARY_IT_ADMIN_DATABASE_URL: "DB_URL",
    MISSIONARY_IT_ANON_KEY: "ANON_KEY",
    MISSIONARY_IT_SERVICE_ROLE_KEY: "SERVICE_ROLE_KEY",
  },
  tenant: {
    WP3_TENANT_IT_URL: "API_URL",
    WP3_TENANT_IT_DATABASE_URL: "DB_URL",
    WP3_TENANT_IT_ANON_KEY: "ANON_KEY",
    WP3_TENANT_IT_SERVICE_KEY: "SERVICE_ROLE_KEY",
  },
  identity: {
    WP5_IDENTITY_IT_URL: "API_URL",
    WP5_IDENTITY_IT_DATABASE_URL: "DB_URL",
    WP5_IDENTITY_IT_PUBLISHABLE_KEY: "PUBLISHABLE_KEY",
    WP5_IDENTITY_IT_ANON_KEY: "ANON_KEY",
    WP5_IDENTITY_IT_SERVICE_KEY: "SERVICE_ROLE_KEY",
  },
  workerGift: {
    WP5_IDENTITY_IT_URL: "API_URL",
    WP5_IDENTITY_IT_DATABASE_URL: "DB_URL",
    WP5_IDENTITY_IT_SERVICE_KEY: "SERVICE_ROLE_KEY",
  },
  field: {
    FIELD_POLICY_IT_REQUIRED: "1",
    FIELD_POLICY_IT_SUPABASE_URL: "API_URL",
    APP_HEALTH_IT_SUPABASE_URL: "API_URL",
    FIELD_POLICY_IT_ANON_KEY: "ANON_KEY",
    APP_HEALTH_IT_ANON_KEY: "ANON_KEY",
  },
  crm: {
    CRM_READ_IT_REQUIRED: "1",
    CRM_READ_IT_SUPABASE_URL: "API_URL",
    CRM_READ_IT_ADMIN_DATABASE_URL: "DB_URL",
    CRM_READ_IT_AUDIT_KEY: "SERVICE_ROLE_KEY",
    CRM_READ_IT_ANON_KEY: "ANON_KEY",
  },
  care: {
    MEMBER_CARE_IT_REQUIRED: "1",
    MEMBER_CARE_IT_SUPABASE_URL: "API_URL",
    MEMBER_CARE_IT_ADMIN_DATABASE_URL: "DB_URL",
    MEMBER_CARE_IT_ANON_KEY: "ANON_KEY",
    MEMBER_CARE_IT_SERVICE_ROLE_KEY: "SERVICE_ROLE_KEY",
  },
  demoCare: {
    DEMO_CARE_IT_REQUIRED: "1",
    DEMO_CARE_IT_SUPABASE_URL: "API_URL",
    DEMO_CARE_IT_ADMIN_DATABASE_URL: "DB_URL",
    DEMO_CARE_IT_ANON_KEY: "ANON_KEY",
    DEMO_CARE_IT_SERVICE_ROLE_KEY: "SERVICE_ROLE_KEY",
  },
  database: {
    TENANT_GUARD_IT_ADMIN_DATABASE_URL: "DB_URL",
  },
  media: {
    WP6_MEDIA_IT_URL: "API_URL",
    WP6_MEDIA_IT_DATABASE_URL: "DB_URL",
    WP6_MEDIA_IT_ANON_KEY: "ANON_KEY",
    WP6_MEDIA_IT_SERVICE_KEY: "SERVICE_ROLE_KEY",
  },
  storedFiles: {
    STORED_FILES_IT_URL: "API_URL",
    STORED_FILES_IT_DATABASE_URL: "DB_URL",
    STORED_FILES_IT_SERVICE_KEY: "SERVICE_ROLE_KEY",
    STORED_FILES_IT_S3_URL: "STORAGE_S3_URL",
    STORED_FILES_IT_S3_REGION: "S3_PROTOCOL_REGION",
    STORED_FILES_IT_S3_KEY_ID: "S3_PROTOCOL_ACCESS_KEY_ID",
    STORED_FILES_IT_S3_KEY: "S3_PROTOCOL_ACCESS_KEY_SECRET",
  },
  contributions: {
    WP8A_REST_IT_URL: "API_URL",
    WP8A_REST_IT_DATABASE_URL: "DB_URL",
    WP8A_REST_IT_SERVICE_KEY: "SERVICE_ROLE_KEY",
    WP8A_REST_IT_ANON_KEY: "ANON_KEY",
  },
  authority: {
    WP2C_REST_IT_URL: "API_URL",
    WP2C_REST_IT_DATABASE_URL: "DB_URL",
    WP2C_REST_IT_SERVICE_KEY: "SERVICE_ROLE_KEY",
    WP2C_REST_IT_ANON_KEY: "ANON_KEY",
  },
  operator: {
    OPERATOR_MFA_REQUIRED: "1",
    OPERATOR_MFA_API_URL: "API_URL",
    OPERATOR_MFA_DB_URL: "DB_URL",
    OPERATOR_MFA_MAIL_URL: "MAILPIT_URL",
    OPERATOR_MFA_ANON_KEY: "ANON_KEY",
    OPERATOR_MFA_SERVICE_KEY: "SERVICE_ROLE_KEY",
  },
  signIn: {
    N4_SIGN_IN_IT_REQUIRED: "1",
    N4_SIGN_IN_IT_URL: "API_URL",
    N4_SIGN_IN_IT_DATABASE_URL: "DB_URL",
    N4_SIGN_IN_IT_MAIL_URL: "MAILPIT_URL",
    N4_SIGN_IN_IT_ANON_KEY: "ANON_KEY",
    N4_SIGN_IN_IT_SERVICE_KEY: "SERVICE_ROLE_KEY",
  },
};

test.each(Object.entries(expected))(
  "%s supplies exactly the legacy fixture inputs",
  (profile, env) => {
    expect(suiteEnvironment(profile, stack)).toEqual(env);
  },
);

test("discovers a new file by its suffix and fails if its fixture is unknown", () => {
  const root = mkdtempSync(path.join(tmpdir(), "local-stack-plan-"));

  try {
    const folder = path.join(root, "issue-new");
    mkdirSync(folder);
    const suite = path.join(folder, "new.postgrest.acceptance.test.ts");
    writeFileSync(suite, "");
    expect(() => discoverSuites(root)).toThrow(/new\.postgrest/);
    writeFileSync(
      path.join(folder, "local-stack.json"),
      JSON.stringify({ postgrest: "identity" }),
    );
    expect([...discoverSuites(root)]).toEqual([
      [suite.split(path.sep).join("/"), "identity"],
    ]);
    writeFileSync(
      path.join(folder, "local-stack.json"),
      JSON.stringify({ postgrest: "identity", flies: {} }),
    );
    expect(() => discoverSuites(root)).toThrow(/local-stack\.json/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

type SkippedCase = { file: string; title: string };

const batchReport = (files: string[], skipped: SkippedCase[] = []) =>
  JSON.stringify({
    passing: files.map((file) => path.resolve(file)),
    skipped: skipped.map(({ file, title }) => ({
      file: path.resolve(file),
      title,
    })),
  });

test("runs each discovered suite once and continues past a failed child with a failing result", () => {
  const suites = new Map<string, string>(
    z.array(z.tuple([z.string(), z.string()])).parse([...discoverSuites()]),
  );

  const seen: string[] = [];

  const result = runSuites(
    suites,
    (
      _exe: string,
      args: string[],
      options: { timeout?: number; env: Record<string, string> },
    ) => {
      expect(args.slice(0, 4)).toEqual([
        "--import",
        "./tests/fixtures/load-local-stack-suite.mjs",
        path.resolve("scripts/github/run-local-stack-suites.mjs"),
        "--vitest-batch",
      ]);
      const files = args.slice(4);
      const firstFile = files[0];
      assert.isDefined(firstFile);
      const profile = suites.get(firstFile);
      assert.isDefined(profile);
      expect(options.env.ASYM_LOCAL_STACK_SUITE_PROFILE).toBe(profile);
      expect(options.timeout).toBe(
        ["operator", "signIn"].includes(profile) ? 600_000 : undefined,
      );
      seen.push(...files);

      return {
        status: seen.length === files.length ? 1 : 0,
        output: [null, null, null, batchReport(files)],
      };
    },
  );

  expect(result).toBe(1);
  expect(seen.sort()).toEqual([...suites.keys()].sort());
});

test.each([
  { secondFilePasses: true, expectedStatus: 0 },
  { secondFilePasses: false, expectedStatus: 1 },
])(
  "checks each file in a zero-exit batch and runs later suites (second file passed: $secondFilePasses)",
  ({ secondFilePasses, expectedStatus }) => {
    const first = "first.localstack.test.ts";
    const second = "second.localstack.test.ts";
    const later = "later.postgrest.acceptance.test.ts";

    const suites = new Map([
      [first, "signIn"],
      [second, "signIn"],
      [later, "identity"],
    ]);

    const calls: string[][] = [];
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const status = runSuites(suites, (_exe: string, args: string[]) => {
        const files = args.filter((arg) => suites.has(arg));
        calls.push(files);
        const passing = files.filter((f) => f !== second || secondFilePasses);

        return {
          status: 0,
          output: [null, null, null, batchReport(passing)],
        };
      });

      expect(calls).toEqual([[first, second], [later]]);
      expect(status).toBe(expectedStatus);

      expect(error.mock.calls).toEqual(
        secondFilePasses ? [] : [[`No passing cases reported for ${second}`]],
      );
    } finally {
      error.mockRestore();
    }
  },
);

test.each([
  {
    label: "a case beside one that passes",
    file: "gifts.localstack.test.ts",
    title: "gifts > keeps the receipt",
    fails: 1,
  },
  {
    label: "no check that runs only when the stack's values are missing",
    file: "gifts.localstack.test.ts",
    title: "requires the local stack (fails, never skips)",
    fails: 0,
  },
  {
    label: "no case that is listed as run by hand",
    file: "gifts.postgrest.acceptance.test.ts",
    title: "@manual timing > is fast",
    fails: 0,
  },
  {
    label: "no case of a file that a database job runs too",
    file: "gifts.realstack.acceptance.test.ts",
    title: "gifts > keeps the receipt",
    fails: 0,
  },
])(
  "of the cases the stack skips, reports $label (AL-3618)",
  ({ file, title, fails }) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const status = runSuites(new Map([[file, "signIn"]]), () => ({
        status: 0,
        output: [null, null, null, batchReport([file], [{ file, title }])],
      }));

      expect(status).toBe(fails);
      expect(error.mock.calls).toEqual(
        fails === 0
          ? []
          : [
              [
                `${file}: the local stack run skipped "${title}". Let it run, put "(fails, never skips)" in the title of a check that runs only when its setup is missing, or put @manual in the title and say in tooling/quality/manual-tests.json how to run it`,
              ],
            ],
      );
    } finally {
      error.mockRestore();
    }
  },
);

test.each(['{"passing":["/a', '{"passing":[]}', "null"])(
  "fails a batch whose report was cut short and runs later suites: %s",
  (cutShort) => {
    const first = "first.postgrest.acceptance.test.ts";
    const later = "later.postgrest.acceptance.test.ts";

    const calls: string[] = [];
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const status = runSuites(
        new Map([
          [first, "identity"],
          [later, "identity"],
        ]),
        (_exe: string, args: string[]) => {
          const file = args.at(-1) ?? "";
          calls.push(file);

          return {
            status: 0,
            output: [
              null,
              null,
              null,
              file === first ? cutShort : batchReport([file]),
            ],
          };
        },
      );

      expect(status).toBe(1);
      expect(calls).toEqual([first, later]);
      expect(error.mock.calls).toEqual([
        [`No passing cases reported for ${first}`],
        [`Local stack verification failed: ${first}`],
      ]);
    } finally {
      error.mockRestore();
    }
  },
);

test("reports passing files and skipped cases from Vitest and preserves the child failure status", () => {
  const root = mkdtempSync(path.join(tmpdir(), "local-stack-batch-"));

  try {
    writeFileSync(
      path.join(root, "vitest.config.mjs"),
      'export default {test:{globals:true,include:["*.test.mjs"]}}',
    );
    const first = path.join(root, "first.test.mjs");
    const second = path.join(root, "second.test.mjs");
    const failed = path.join(root, "failed.test.mjs");
    writeFileSync(
      first,
      'describe("nested", () => { it("passes", () => {}); });',
    );
    writeFileSync(
      second,
      'it("passes", () => {}); it.skip("skips", () => {}); it.todo("later");',
    );
    writeFileSync(
      failed,
      'it("passes", () => {}); it("fails", () => { throw Error("fixture failure"); });',
    );
    const runner = path.resolve("scripts/github/run-local-stack-suites.mjs");

    const batch = (...files: string[]) =>
      spawnSync(process.execPath, [runner, "--vitest-batch", ...files], {
        cwd: root,
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "pipe", "pipe"],
        env: { ...process.env, GITHUB_ACTIONS: "", GITHUB_STEP_SUMMARY: "" },
      });

    const reportOf = ({ output }: ReturnType<typeof batch>) => {
      const report = z
        .object({ passing: z.array(z.string()), skipped: z.array(z.unknown()) })
        .parse(JSON.parse(z.string().parse(output[3])));

      return { ...report, passing: report.passing.sort() };
    };

    const clean = batch(first, second);
    expect(clean.status, clean.stderr).toBe(0);
    expect(reportOf(clean)).toEqual({
      passing: [first, second].sort(),
      skipped: [{ file: second, title: "skips" }],
    });
    writeFileSync(
      second,
      'describe.skip("unconfigured", () => { it("skips", () => {}); });',
    );
    const skipped = batch(first, second);
    expect(skipped.status, skipped.stderr).toBe(0);
    expect(reportOf(skipped)).toEqual({
      passing: [first],
      skipped: [{ file: second, title: "unconfigured > skips" }],
    });
    const broken = batch(failed);
    expect(broken.status).toBe(1);
    expect(reportOf(broken)).toEqual({ passing: [failed], skipped: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test("loads only the selected fixture’s values in the Vitest child and rejects a remote stack", () => {
  const root = mkdtempSync(path.join(tmpdir(), "local-stack-loader-"));

  try {
    mkdirSync(path.join(root, "scripts"));
    writeFileSync(
      path.join(root, "scripts/supabase-cli.mjs"),
      `if (!process.argv.includes("--workdir") || process.argv.at(-1) !== process.env.AUTH_MAIL_SUPABASE_WORKDIR) process.exit(2);
       process.stdout.write(process.env.FIXTURE_STATUS);`,
    );

    const loader = pathToFileURL(
      path.resolve("tests/fixtures/load-local-stack-suite.mjs"),
    ).href;

    const probe =
      "if (process.env.FIELD_POLICY_IT_ANON_KEY !== 'fixture-anon' || process.env.APP_HEALTH_IT_ANON_KEY !== 'fixture-anon' || process.env.CRM_READ_IT_AUDIT_KEY) process.exit(3)";

    const check = (api: string) =>
      spawnSync(process.execPath, ["--import", loader, "--eval", probe], {
        cwd: root,
        encoding: "utf-8",
        env: {
          AUTH_MAIL_SUPABASE_WORKDIR: path.join(root, "selected-stack"),
          ASYM_LOCAL_STACK_SUITE_PROFILE: "field",
          FIXTURE_STATUS: [
            `API_URL="${api}"`,
            'DB_URL="postgresql://localhost/test"',
            'MAILPIT_URL="http://localhost:54324"',
            'ANON_KEY="fixture-anon"',
            'SERVICE_ROLE_KEY="fixture-service"',
          ].join("\n"),
        },
      });

    expect(check("http://127.0.0.1:54321").status).toBe(0);
    const refused = check("https://example.invalid");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("not on this machine");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
