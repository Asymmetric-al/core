import { spawnSync } from "node:child_process";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  loopbackDatabaseUrl,
  loopbackHttpUrl,
  strictLocalE2eUrls,
} from "../../../scripts/cms/lib/local-data.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

describe("loopbackHttpUrl", () => {
  it.each([
    "http://localhost:3105",
    "http://127.0.0.1:54421",
    "http://[::1]:3005",
  ])("takes the loopback URL %s", (value) => {
    expect(loopbackHttpUrl(value, "http://fallback.invalid")).toBe(value);
  });

  it.each([
    undefined,
    "",
    "   ",
    "https://abcdefghijklmnopqrst.supabase.co",
    "http://10.0.0.5:3000",
    "not a url",
    "ftp://localhost:21",
  ])("keeps the default for %j", (value) => {
    expect(loopbackHttpUrl(value, "http://127.0.0.1:54321")).toBe(
      "http://127.0.0.1:54321",
    );
  });
});

describe("loopbackDatabaseUrl", () => {
  const fallback = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

  it("takes a loopback database URL", () => {
    const local = "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
    expect(loopbackDatabaseUrl(local, fallback)).toBe(local);
  });

  it.each([
    undefined,
    "postgresql://postgres:secret@db.example.invalid:5432/postgres?sslmode=verify-full",
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres?host=db.abcdefghijklmnopqrst.supabase.co",
  ])("keeps the default for %j", (value) => {
    expect(loopbackDatabaseUrl(value, fallback)).toBe(fallback);
  });
});

describe("strictLocalE2eUrls", () => {
  it("keeps today's addresses without any setting", () => {
    expect(strictLocalE2eUrls({ NODE_ENV: "test" })).toEqual({
      admin: "http://localhost:3030",
      donor: "http://localhost:3005",
    });
  });

  it("follows the worktree's Playwright ports", () => {
    expect(
      strictLocalE2eUrls({
        NODE_ENV: "test",
        PLAYWRIGHT_ADMIN_PORT: "3130",
        PLAYWRIGHT_PORT: "3105",
      }),
    ).toEqual({
      admin: "http://localhost:3130",
      donor: "http://localhost:3105",
    });
  });

  it("prefers the configured base URLs, PLAYWRIGHT_BASE_URL first", () => {
    expect(
      strictLocalE2eUrls({
        NODE_ENV: "test",
        PLAYWRIGHT_ADMIN_BASE_URL: "http://localhost:3131",
        PLAYWRIGHT_BASE_URL: "http://localhost:3106",
        PLAYWRIGHT_DONOR_BASE_URL: "http://localhost:3107",
      }),
    ).toEqual({
      admin: "http://localhost:3131",
      donor: "http://localhost:3106",
    });
    expect(
      strictLocalE2eUrls({
        NODE_ENV: "test",
        PLAYWRIGHT_DONOR_BASE_URL: "http://localhost:3107",
      }).donor,
    ).toBe("http://localhost:3107");
  });

  it("never sends the strict local run to a remote address", () => {
    expect(
      strictLocalE2eUrls({
        NODE_ENV: "test",
        PLAYWRIGHT_ADMIN_BASE_URL: "https://admin.example.invalid",
        PLAYWRIGHT_BASE_URL: "https://preview.example.invalid",
        PLAYWRIGHT_PORT: "not-a-port",
      }),
    ).toEqual({
      admin: "http://localhost:3030",
      donor: "http://localhost:3005",
    });
  });
});

describe("the local constants", () => {
  const constants = z.object({
    LOCAL_SUPABASE_URL: z.string(),
    LOCAL_DATABASE_URL: z.string(),
    LOCAL_PLAYWRIGHT_DONOR_URL: z.string(),
    LOCAL_PLAYWRIGHT_ADMIN_URL: z.string(),
  });

  function constantsWith(env: Record<string, string>) {
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'const m = await import("./scripts/cms/lib/local-data.mjs"); console.log(JSON.stringify({ LOCAL_SUPABASE_URL: m.LOCAL_SUPABASE_URL, LOCAL_DATABASE_URL: m.LOCAL_DATABASE_URL, LOCAL_PLAYWRIGHT_DONOR_URL: m.LOCAL_PLAYWRIGHT_DONOR_URL, LOCAL_PLAYWRIGHT_ADMIN_URL: m.LOCAL_PLAYWRIGHT_ADMIN_URL }));',
      ],
      {
        cwd: repoRoot,
        encoding: "utf-8",
        timeout: 10_000,
        env: {
          NODE_ENV: "test",
          PATH: process.env.PATH ?? "",
          ...env,
        },
      },
    );

    expect(result.status, result.stderr).toBe(0);

    return constants.parse(JSON.parse(result.stdout));
  }

  it("keep today's values in an empty environment", () => {
    expect(constantsWith({})).toEqual({
      LOCAL_SUPABASE_URL: "http://127.0.0.1:54321",
      LOCAL_DATABASE_URL:
        "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
      LOCAL_PLAYWRIGHT_DONOR_URL: "http://127.0.0.1:3005",
      LOCAL_PLAYWRIGHT_ADMIN_URL: "http://127.0.0.1:3030",
    });
  });

  it("follow loopback settings and ignore hosted ones", () => {
    expect(
      constantsWith({
        NEXT_PUBLIC_SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co",
        SUPABASE_DB_URL:
          "postgresql://postgres:postgres@127.0.0.1:55322/postgres",
        PLAYWRIGHT_BASE_URL: "http://localhost:3105",
        PLAYWRIGHT_ADMIN_BASE_URL: "https://admin.example.invalid",
      }),
    ).toEqual({
      LOCAL_SUPABASE_URL: "http://127.0.0.1:54321",
      LOCAL_DATABASE_URL:
        "postgresql://postgres:postgres@127.0.0.1:55322/postgres",
      LOCAL_PLAYWRIGHT_DONOR_URL: "http://localhost:3105",
      LOCAL_PLAYWRIGHT_ADMIN_URL: "http://127.0.0.1:3030",
    });
  });
});
