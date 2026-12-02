import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { expect, it, vi } from "vitest";

import {
  discoverSuites,
  runSuites,
} from "../../../scripts/github/run-local-stack-suites.mjs";
import { suiteEnvironment } from "../../fixtures/local-stack-suite-environment.mjs";
import { SETUP_READY } from "../helpers/local-supabase-steps";
import { loadWorkflowJobs } from "../helpers/workflow-yaml";

it("runs the discovered suites in one blocking step on the fingerprinted stack", () => {
  const steps = loadWorkflowJobs(".github/workflows/local-supabase.yml")[
    "local-supabase"
  ]!.steps!;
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
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "ANON_KEY",
  SUPABASE_SERVICE_ROLE_KEY: "SERVICE_ROLE_KEY",
  E2E_AUTH_MAIL_URL: "MAILPIT_URL",
  E2E_AUTH_MAIL_DB_URL: "DB_URL",
};
const expected = {
  missionary: {
    MISSIONARY_IT_SUPABASE_URL: "API_URL",
    MISSIONARY_IT_ADMIN_DATABASE_URL: "DB_URL",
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
it.each(Object.entries(expected))(
  "%s supplies exactly the legacy fixture inputs",
  (profile, env) => {
    expect(suiteEnvironment(profile, stack)).toEqual(env);
  },
);
it("discovers a new file by its suffix and fails if its fixture is unknown", () => {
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

it("runs each discovered suite once and continues past a failed child with a failing result", () => {
  const suites = discoverSuites();
  const seen: string[] = [];
  const result = runSuites(
    suites,
    (
      _exe: string,
      args: string[],
      options: { timeout?: number; env: Record<string, string> },
    ) => {
      expect(args.slice(0, 5)).toEqual([
        "--import",
        "./tests/fixtures/load-local-stack-suite.mjs",
        "node_modules/vitest/vitest.mjs",
        "run",
        "--maxWorkers=1",
      ]);
      const files = args.slice(5);
      const profile = suites.get(files[0]!);
      expect(options.env.ASYM_LOCAL_STACK_SUITE_PROFILE).toBe(profile);
      expect(options.timeout).toBe(
        ["operator", "signIn"].includes(profile) ? 600_000 : undefined,
      );
      seen.push(...files);
      return { status: seen.length === files.length ? 1 : 0 };
    },
  );
  expect(result).toBe(1);
  expect(seen.sort()).toEqual([...suites.keys()].sort());
});

it("fails a zero-exit batch for the individual file with no passing case and still runs later suites", () => {
  const first = "first.localstack.test.ts";
  const skipped = "skipped.localstack.test.ts";
  const later = "later.postgrest.acceptance.test.ts";
  const suites = new Map([
    [first, "signIn"],
    [skipped, "signIn"],
    [later, "identity"],
  ]);
  const calls: string[][] = [];
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const status = runSuites(suites, (_exe: string, args: string[]) => {
      const files = args.filter((arg) => suites.has(arg));
      calls.push(files);
      return { status: 0, output: [null, null, null, path.resolve(files[0]!)] };
    });
    expect(calls).toEqual([[first, skipped], [later]]);
    expect(status).toBe(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining(skipped));
  } finally {
    error.mockRestore();
  }
});

it("loads only the selected fixture’s values in the Vitest child and rejects a remote stack", () => {
  const root = mkdtempSync(path.join(tmpdir(), "local-stack-loader-"));
  try {
    mkdirSync(path.join(root, "scripts"));
    writeFileSync(
      path.join(root, "scripts/supabase-cli.mjs"),
      "process.stdout.write(process.env.FIXTURE_STATUS);",
    );
    const loader = pathToFileURL(
      path.resolve("tests/fixtures/load-local-stack-suite.mjs"),
    ).href;
    const probe =
      "if (process.env.FIELD_POLICY_IT_ANON_KEY !== 'fixture-anon' || process.env.APP_HEALTH_IT_ANON_KEY !== 'fixture-anon' || process.env.CRM_READ_IT_AUDIT_KEY) process.exit(3)";
    const check = (api: string) =>
      spawnSync(process.execPath, ["--import", loader, "--eval", probe], {
        cwd: root,
        encoding: "utf8",
        env: {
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
