import { spawnSync } from "node:child_process";
import path from "node:path";

import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const CLI_PATH = path.join(REPO_ROOT, "scripts/db/import-donor-avatars.mjs");
const TENANT_A = "11111111-1111-4111-8111-111111111111";

function runCli(args: string[], envOverrides: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.NEXT_PUBLIC_SUPABASE_URL;
  delete env.SUPABASE_URL;
  delete env.DONOR_AVATAR_IMPORT_API_KEY;
  Object.assign(env, envOverrides);

  return spawnSync("bun", [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    env,
    encoding: "utf-8",
    timeout: 30_000,
  });
}

describe("scripts/db/import-donor-avatars.mjs CLI contract (T3/T14/T15/T16)", () => {
  it("runs under plain bun without server-only errors and prints usage for --help", () => {
    const res = runCli(["--help"]);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stderr).not.toContain("server-only");
    expect(res.stdout).toMatch(/--apply/);
    expect(res.stdout).toMatch(/--tenant-id/);
    expect(res.stdout).toMatch(/--all-tenants/);
    expect(res.stdout).toMatch(/--expected-project-ref/);
  });

  it("rejects non-integer --limit values like 10.5 and 10abc via strict digit validation (T15)", () => {
    for (const bad of ["10.5", "10abc", "0", "501", "-1"]) {
      const res = runCli(["--limit", bad]);
      expect(res.status, bad).toBe(1);
      expect(res.stderr, bad).toMatch(/--limit/i);
    }
  });

  it("defaults to dry-run and requires --tenant-id or --all-tenants for --apply / --write (T14)", async () => {
    const cli = await import("../../../scripts/db/import-donor-avatars.mjs");
    expect(cli.parseImportArgs([]).dryRun).toBe(true);
    expect(cli.parseImportArgs(["--dry-run"]).dryRun).toBe(true);
    expect(
      cli.parseImportArgs(["--apply", "--tenant-id", TENANT_A]),
    ).toMatchObject({
      dryRun: false,
      tenantId: TENANT_A,
      allTenants: false,
    });
    expect(cli.parseImportArgs(["--write", "--all-tenants"])).toMatchObject({
      dryRun: false,
      allTenants: true,
    });
    expect(() => cli.parseImportArgs(["--apply"])).toThrow(
      /--tenant-id|--all-tenants/i,
    );
    expect(() =>
      cli.parseImportArgs([
        "--apply",
        "--tenant-id",
        TENANT_A,
        "--all-tenants",
      ]),
    ).toThrow(/--tenant-id|--all-tenants/i);

    const sub = runCli(["--apply"]);
    expect(sub.status).toBe(1);
    expect(sub.stderr).not.toContain("server-only");
    expect(sub.stderr).toMatch(/--tenant-id|--all-tenants/i);
  });

  it("validates hosted/local project-ref matching and rejects mismatched or mixed targets (T14)", async () => {
    const cli = await import("../../../scripts/db/import-donor-avatars.mjs");
    expect(() =>
      cli.assertMatchingDonorAvatarTarget({
        supabaseUrl: "http://127.0.0.1:54321",
        origin: "http://localhost:54321",
      }),
    ).not.toThrow();
    expect(() =>
      cli.assertMatchingDonorAvatarTarget({
        supabaseUrl: "https://proj-a.supabase.co",
        origin: "https://proj-a.supabase.co",
        expectedProjectRef: "proj-a",
      }),
    ).not.toThrow();
    expect(() =>
      cli.assertMatchingDonorAvatarTarget({
        supabaseUrl: "https://proj-a.supabase.co",
        origin: "http://127.0.0.1:54321",
      }),
    ).toThrow(/project|origin|target/i);
    expect(() =>
      cli.assertMatchingDonorAvatarTarget({
        supabaseUrl: "https://proj-a.supabase.co",
        origin: "https://proj-b.supabase.co",
      }),
    ).toThrow(/project|origin|target/i);
    expect(() =>
      cli.assertMatchingDonorAvatarTarget({
        supabaseUrl: "https://proj-a.supabase.co",
        origin: "https://proj-a.supabase.co",
        expectedProjectRef: "proj-b",
      }),
    ).toThrow(/project|origin|target/i);

    const sub = runCli(
      [
        "--dry-run",
        "--origin",
        "https://proj-b.supabase.co",
        "--expected-project-ref",
        "proj-a",
      ],
      {
        NEXT_PUBLIC_SUPABASE_URL: "https://proj-a.supabase.co",
        DONOR_AVATAR_IMPORT_API_KEY: "test-key",
      },
    );

    expect(sub.status).toBe(1);
    expect(sub.stderr).not.toContain("server-only");
    expect(sub.stderr).toMatch(/project|origin|target/i);
  });
});
