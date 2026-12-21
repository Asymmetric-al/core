import { spawnSync } from "node:child_process";
import { Client } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { BasePayload } from "../../../apps/admin/node_modules/payload/dist/index.js";
import { getLogger } from "../../../apps/admin/node_modules/payload/dist/utilities/logger.js";

import { assert, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { LOOPBACK_DATABASE_HOSTS } from "@asym/env/database-url";
import { isProtectedDeployment } from "@asym/env/target-env";
import {
  assertPayloadDatabaseConfiguration,
  DEFAULT_LOCAL_PAYLOAD_DATABASE_URL,
  PAYLOAD_SESSION_ROLE_CHECK_TIMEOUT_MS,
  PayloadDatabaseConfigurationError,
  requirePayloadRuntimeSession,
  resolvePayloadDatabaseConfig,
} from "../../../apps/admin/src/cms/payload-database-config";

import type { PayloadDatabaseSessionRoleRow } from "../../../apps/admin/src/cms/payload-database-config";

const DIRECT_SUPABASE_URL =
  "postgresql://cms_runtime:super-secret@db.btewedpsxwsjczvmegby.supabase.co:5432/postgres";

const SUPAVISOR_POOLER_URL =
  "postgresql://cms_runtime.btewedpsxwsjczvmegby:super-secret@aws-0-us-west-2.pooler.supabase.com:5432/postgres?sslmode=no-verify";

const SUPAVISOR_VERIFY_FULL_URL =
  "postgresql://cms_runtime.btewedpsxwsjczvmegby:super-secret@aws-0-us-west-2.pooler.supabase.com:5432/postgres?sslmode=verify-full";

const SUPAVISOR_REQUIRE_SSL_URL =
  "postgresql://cms_runtime.btewedpsxwsjczvmegby:super-secret@aws-0-us-west-2.pooler.supabase.com:5432/postgres?sslmode=require";

const FIXTURE_SSL_CA = "fixture-public-ca";

const POSTGRES_POOLER_URL = SUPAVISOR_POOLER_URL.replace(
  "cms_runtime.",
  "postgres.",
);

/** The Core migration string, which Payload must never read (NA-04). */
const withMigrationString = { SUPABASE_DB_URL: POSTGRES_POOLER_URL };

describe("resolvePayloadDatabaseConfig", () => {
  it("reads PAYLOAD_DATABASE_URI and never the migration string", () => {
    const config = resolvePayloadDatabaseConfig({
      ...withMigrationString,
      PAYLOAD_DATABASE_URI: SUPAVISOR_POOLER_URL,
    });

    expect(config.connectionString).toBe(SUPAVISOR_POOLER_URL);
    expect(config.source).toBe("PAYLOAD_DATABASE_URI");
    expect(config.loginRole).toBe("cms_runtime");
    expect(config.host).toBe("aws-0-us-west-2.pooler.supabase.com");
    expect(config.sslMode).toBe("no-verify");
    expect(config.isSupavisorPoolerHost).toBe(true);
    expect(config.pool).toEqual({
      connectionString: SUPAVISOR_POOLER_URL,
    });
    expect(config.issue).toBeNull();
  });

  it("does not fall back to SUPABASE_DB_URL (NA-04)", () => {
    const config = resolvePayloadDatabaseConfig({
      ...withMigrationString,
      NODE_ENV: "development",
      PAYLOAD_DATABASE_URI: "   ",
    });

    expect(config.connectionString).toBe(DEFAULT_LOCAL_PAYLOAD_DATABASE_URL);
    expect(config.source).toBe("default-local");
    expect(config.warning).not.toContain("SUPABASE_DB_URL");
  });

  it("blocks a protected deployment that offers only the migration string", () => {
    const config = resolvePayloadDatabaseConfig({
      ...withMigrationString,
      VERCEL_ENV: "production",
    });

    expect(config.issue?.code).toBe("missing-protected-database-url");
  });

  it("falls back to the local Payload database outside protected deployments", () => {
    const config = resolvePayloadDatabaseConfig({
      NODE_ENV: "development",
    });

    expect(config.connectionString).toBe(DEFAULT_LOCAL_PAYLOAD_DATABASE_URL);
    expect(config.isDefaultLocal).toBe(true);
    expect(config.isVercelRuntime).toBe(false);
    expect(config.pool).toEqual({
      connectionString: DEFAULT_LOCAL_PAYLOAD_DATABASE_URL,
    });
    expect(config.issue).toBeNull();
    expect(config.warning).toContain("default local Postgres");
  });

  it("blocks protected deployments without a configured Payload database URL", () => {
    const config = resolvePayloadDatabaseConfig({
      VERCEL_ENV: "production",
    });

    expect(config.issue?.code).toBe("missing-protected-database-url");
    expect(() => assertPayloadDatabaseConfiguration(config)).toThrow(
      PayloadDatabaseConfigurationError,
    );
  });

  it("blocks protected deployments using Supabase direct database hosts", () => {
    const config = resolvePayloadDatabaseConfig({
      PAYLOAD_DATABASE_URI: DIRECT_SUPABASE_URL,
      VERCEL_ENV: "production",
    });

    expect(config.isDirectSupabaseHost).toBe(true);
    expect(config.issue?.code).toBe("direct-supabase-host");
    expect(config.issue?.message).toContain("Supavisor session pooler");
    expect(config.issue?.message).not.toContain("super-secret");
  });

  it("accepts Supavisor pooler hosts with verify-full and CA in protected deployments after WP6 part 2a retires no-verify", () => {
    const config = resolvePayloadDatabaseConfig({
      PAYLOAD_DATABASE_URI: SUPAVISOR_VERIFY_FULL_URL,
      PAYLOAD_DATABASE_SSL_CA: FIXTURE_SSL_CA,
      VERCEL_ENV: "production",
    });

    expect(config.isProtectedDeployment).toBe(true);
    expect(config.isVercelRuntime).toBe(true);
    expect(config.isSupavisorPoolerHost).toBe(true);
    expect(config.pool).toEqual({
      connectionString: SUPAVISOR_VERIFY_FULL_URL.replace(
        "?sslmode=verify-full",
        "",
      ),
      ssl: { ca: FIXTURE_SSL_CA, rejectUnauthorized: true },
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 5000,
      max: 2,
      onConnect: requirePayloadRuntimeSession,
    });
    expect(config.issue).toBeNull();
    expect(assertPayloadDatabaseConfiguration(config)).toBe(config);
  });

  it("bounds the Payload Postgres pool on Vercel preview deployments", () => {
    const config = resolvePayloadDatabaseConfig({
      PAYLOAD_DATABASE_URI: SUPAVISOR_POOLER_URL,
      VERCEL: "1",
      VERCEL_ENV: "preview",
    });

    expect(config.isProtectedDeployment).toBe(false);
    expect(config.isVercelRuntime).toBe(true);
    expect(config.pool.max).toBe(2);
    expect(config.pool.connectionTimeoutMillis).toBe(5000);
    expect(config.pool.idleTimeoutMillis).toBe(5000);
  });

  it("allows hosted Payload pool max to be raised explicitly with verify-full and CA after WP6 part 2a retires no-verify", () => {
    const config = resolvePayloadDatabaseConfig({
      PAYLOAD_DATABASE_POOL_MAX: "4",
      PAYLOAD_DATABASE_URI: SUPAVISOR_VERIFY_FULL_URL,
      PAYLOAD_DATABASE_SSL_CA: FIXTURE_SSL_CA,
      VERCEL_ENV: "production",
    });

    expect(config.pool.max).toBe(4);
    expect(config.warning).toBeNull();
  });

  it("raises a pool max below 2 to 2 and says why: an update or delete runs its document-lock check on a second connection", () => {
    const config = resolvePayloadDatabaseConfig({
      PAYLOAD_DATABASE_POOL_MAX: "1",
      PAYLOAD_DATABASE_URI: SUPAVISOR_POOLER_URL,
      VERCEL_ENV: "production",
    });

    expect(config.pool.max).toBe(2);
    expect(config.warning).toContain(
      "[payload] PAYLOAD_DATABASE_POOL_MAX must be at least 2: a Payload update or delete holds one connection for its transaction and runs its document-lock check on a second. Using 2.",
    );
  });

  it("uses the hosted Payload pool default when pool max is not an integer", () => {
    const config = resolvePayloadDatabaseConfig({
      PAYLOAD_DATABASE_POOL_MAX: "many",
      PAYLOAD_DATABASE_URI: SUPAVISOR_POOLER_URL,
      VERCEL_ENV: "production",
    });

    expect(config.pool.max).toBe(2);
    expect(config.warning).toContain("not an integer");
  });

  it("blocks Supavisor pooler URLs without verify-full and CA after WP6 part 2a retires no-verify", () => {
    const config = resolvePayloadDatabaseConfig({
      PAYLOAD_DATABASE_URI: SUPAVISOR_REQUIRE_SSL_URL,
      VERCEL_ENV: "production",
    });

    expect(config.issue?.code).toBe("supavisor-ssl-mode");
    expect(config.issue?.message).toContain("sslmode=verify-full");
    expect(config.issue?.message).toContain("PAYLOAD_DATABASE_SSL_CA");
    expect(config.issue?.message).not.toContain("no-verify");
    expect(config.issue?.message).not.toContain("legacy transition path");
    expect(config.issue?.message).not.toContain("super-secret");
  });

  it.each([
    ["production", { VERCEL_ENV: "production" }],
    [
      "core-development",
      { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "core-development" },
    ],
  ])(
    "refuses no-verify and duplicate sslmode on %s without a CA after WP6 part 2a retires no-verify",
    (_target, targetEnv) => {
      for (const uri of [
        SUPAVISOR_POOLER_URL,
        `${SUPAVISOR_POOLER_URL}&sslmode=verify-full`,
        SUPAVISOR_REQUIRE_SSL_URL,
        SUPAVISOR_VERIFY_FULL_URL.replace("?sslmode=verify-full", ""),
        `${SUPAVISOR_VERIFY_FULL_URL}&sslmode=no-verify`,
      ]) {
        const config = resolvePayloadDatabaseConfig({
          PAYLOAD_DATABASE_URI: uri,
          ...targetEnv,
        });

        expect(config.issue?.code, uri).toBe("supavisor-ssl-mode");
        expect(config.issue?.message, uri).not.toContain("no-verify");
        expect(config.issue?.message, uri).not.toContain(
          "legacy transition path",
        );
      }

      const emptyCa = resolvePayloadDatabaseConfig({
        PAYLOAD_DATABASE_URI: SUPAVISOR_VERIFY_FULL_URL,
        PAYLOAD_DATABASE_SSL_CA: "",
        ...targetEnv,
      });

      expect(emptyCa.issue?.code).toBe("supavisor-ssl-mode");
    },
  );

  it("treats Vercel's built-in development target as local-only", () => {
    const env = {
      PAYLOAD_DATABASE_URI: DIRECT_SUPABASE_URL,
      VERCEL_ENV: "development",
      VERCEL_TARGET_ENV: "development",
    };

    const config = resolvePayloadDatabaseConfig(env);

    expect(isProtectedDeployment(env)).toBe(false);
    expect(config.isProtectedDeployment).toBe(false);
    expect(config.issue).toBeNull();
  });

  it("treats the retained legacy staging target as a protected deployment", () => {
    const env = {
      PAYLOAD_DATABASE_URI: DIRECT_SUPABASE_URL,
      VERCEL_ENV: "preview",
      VERCEL_TARGET_ENV: "staging",
    };

    const config = resolvePayloadDatabaseConfig(env);

    expect(config.isProtectedDeployment).toBe(isProtectedDeployment(env));
    expect(config.isProtectedDeployment).toBe(true);
    expect(config.issue?.code).toBe("direct-supabase-host");
  });

  it("treats the core-development custom target as a protected deployment", () => {
    const env = {
      PAYLOAD_DATABASE_URI: DIRECT_SUPABASE_URL,
      VERCEL_ENV: "preview",
      VERCEL_TARGET_ENV: "core-development",
    };

    const config = resolvePayloadDatabaseConfig(env);

    expect(config.isProtectedDeployment).toBe(isProtectedDeployment(env));
    expect(config.isProtectedDeployment).toBe(true);
    expect(config.issue?.code).toBe("direct-supabase-host");
  });

  it.each([
    ["production", { VERCEL_ENV: "production" }],
    [
      "core-development",
      { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "core-development" },
    ],
  ])(
    "requires one sslmode=verify-full and a non-blank CA on %s for a non-pooler, non-direct host",
    (_target, targetEnv) => {
      const otherHostBase =
        "postgresql://cms_runtime:super-secret@db.internal.example:5432/postgres";

      for (const uri of [
        `${otherHostBase}?sslmode=no-verify`,
        `${otherHostBase}?sslmode=require`,
        otherHostBase,
      ]) {
        const config = resolvePayloadDatabaseConfig({
          PAYLOAD_DATABASE_URI: uri,
          ...targetEnv,
        });

        expect(config.isSupavisorPoolerHost, uri).toBe(false);
        expect(config.isDirectSupabaseHost, uri).toBe(false);
        expect(config.issue?.code, uri).toBe("supavisor-ssl-mode");
        expect(config.issue?.message, uri).toContain("non-loopback");
        expect(config.issue?.message, uri).toContain("a protected deployment");
        expect(config.issue?.message, uri).not.toContain("super-secret");
      }

      const missingCa = resolvePayloadDatabaseConfig({
        PAYLOAD_DATABASE_URI: `${otherHostBase}?sslmode=verify-full`,
        ...targetEnv,
      });

      expect(missingCa.issue?.code).toBe("supavisor-ssl-mode");
      expect(missingCa.issue?.message).toContain("non-loopback");
      expect(missingCa.issue?.message).toContain("a protected deployment");

      const valid = resolvePayloadDatabaseConfig({
        PAYLOAD_DATABASE_URI: `${otherHostBase}?sslmode=verify-full`,
        PAYLOAD_DATABASE_SSL_CA: FIXTURE_SSL_CA,
        ...targetEnv,
      });

      expect(valid.issue).toBeNull();
      expect(assertPayloadDatabaseConfiguration(valid)).toBe(valid);
    },
  );

  it.each([
    ["production", { VERCEL_ENV: "production" }],
    [
      "core-development",
      { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "core-development" },
    ],
  ])(
    "exempts loopback hosts from protected TLS on %s while still enforcing cms_runtime and routing overrides",
    (_target, targetEnv) => {
      for (const host of LOOPBACK_DATABASE_HOSTS) {
        const loopbackRuntime = resolvePayloadDatabaseConfig({
          PAYLOAD_DATABASE_URI: `postgresql://cms_runtime:super-secret@${host}:5432/postgres`,
          ...targetEnv,
        });

        expect(loopbackRuntime.issue, host).toBeNull();
        expect(assertPayloadDatabaseConfiguration(loopbackRuntime)).toBe(
          loopbackRuntime,
        );

        const loopbackNonRuntime = resolvePayloadDatabaseConfig({
          PAYLOAD_DATABASE_URI: `postgresql://postgres:super-secret@${host}:5432/postgres`,
          ...targetEnv,
        });

        expect(loopbackNonRuntime.issue?.code, host).toBe(
          "non-runtime-database-role",
        );

        const loopbackOverride = resolvePayloadDatabaseConfig({
          PAYLOAD_DATABASE_URI: `postgresql://cms_runtime:super-secret@${host}:5432/postgres?host=evil.example`,
          ...targetEnv,
        });

        expect(loopbackOverride.issue?.code, host).toBe(
          "database-url-routing-override",
        );
      }
    },
  );

  it("rejects invalid database URLs in protected deployments without echoing raw values", () => {
    const config = resolvePayloadDatabaseConfig({
      PAYLOAD_DATABASE_URI: "postgresql://postgres:super-secret@",
      VERCEL_ENV: "production",
    });

    expect(config.issue?.code).toBe("invalid-protected-database-url");
    expect(config.issue?.message).toContain("PAYLOAD_DATABASE_URI");
    expect(config.issue?.message).not.toContain("super-secret");
  });
});

describe("verified Payload database CA configuration", () => {
  const certificate = "fixture-public-ca";

  const verifiedUrl = SUPAVISOR_POOLER_URL.replace(
    "sslmode=no-verify",
    "sslmode=verify-full",
  );

  it("verifies the server with the supplied CA and preserves hosted pool bounds", () => {
    const config = resolvePayloadDatabaseConfig({
      PAYLOAD_DATABASE_URI: `${verifiedUrl}&application_name=ca-fixture`,
      PAYLOAD_DATABASE_SSL_CA: certificate,
      VERCEL_ENV: "production",
    });

    expect(config.issue).toBeNull();
    expect(config.sslMode).toBe("verify-full");
    expect(config.pool).toEqual({
      connectionString: verifiedUrl.replace(
        "?sslmode=verify-full",
        "?application_name=ca-fixture",
      ),
      ssl: { ca: certificate, rejectUnauthorized: true },
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 5000,
      max: 2,
      onConnect: requirePayloadRuntimeSession,
    });
    expect(assertPayloadDatabaseConfiguration(config)).toBe(config);
  });

  it.each([
    "no-verify",
    "disable",
    "require",
    "verify-ca",
    "verify-full&sslmode=disable",
  ])("fails closed when CA verification conflicts with URI mode %s", (mode) => {
    expect(() =>
      resolvePayloadDatabaseConfig({
        PAYLOAD_DATABASE_URI: SUPAVISOR_POOLER_URL.replace("no-verify", mode),
        PAYLOAD_DATABASE_SSL_CA: certificate,
      }),
    ).toThrow(PayloadDatabaseConfigurationError);
  });

  it.each([
    "ssl=false",
    "sslrootcert=other.crt",
    "sslcert=client.crt",
    "sslkey=client.key",
    "uselibpqcompat=true",
  ])(
    "rejects a driver option that could replace the verified CA options: %s",
    (option) => {
      expect(() =>
        resolvePayloadDatabaseConfig({
          PAYLOAD_DATABASE_URI: `${verifiedUrl}&${option}`,
          PAYLOAD_DATABASE_SSL_CA: certificate,
        }),
      ).toThrow("cannot be combined");
    },
  );

  it("rejects whitespace-only CA configuration", () => {
    expect(() =>
      resolvePayloadDatabaseConfig({
        PAYLOAD_DATABASE_URI: verifiedUrl,
        PAYLOAD_DATABASE_SSL_CA: "   ",
      }),
    ).toThrow("non-empty");
  });

  it("reports an invalid CA connection without echoing the URI or credential", () => {
    expect(() =>
      resolvePayloadDatabaseConfig({
        PAYLOAD_DATABASE_URI: "postgresql://postgres:super-secret@",
        PAYLOAD_DATABASE_SSL_CA: certificate,
      }),
    ).toThrow("valid Postgres URL");

    let message: string;

    try {
      resolvePayloadDatabaseConfig({
        PAYLOAD_DATABASE_URI: "postgresql://postgres:super-secret@",
        PAYLOAD_DATABASE_SSL_CA: certificate,
      });
      message = "";
    } catch (error) {
      message = String(error);
    }

    expect(message).toContain("valid Postgres URL");
    expect(message).not.toContain("super-secret");
  });
});

describe("Payload runtime confinement to cms_runtime (plan 7.2)", () => {
  it.each([
    ["postgres pooler login", POSTGRES_POOLER_URL],
    [
      "cms_owner pooler login",
      SUPAVISOR_POOLER_URL.replace("cms_runtime.", "cms_owner."),
    ],
    [
      "look-alike role name",
      SUPAVISOR_POOLER_URL.replace("cms_runtime.", "cms_runtime_admin."),
    ],
    [
      "postgres direct login",
      "postgresql://postgres:super-secret@db.btewedpsxwsjczvmegby.supabase.co:5432/postgres",
    ],
  ])(
    "blocks a protected deployment whose connection is a %s",
    (_label, url) => {
      const config = resolvePayloadDatabaseConfig({
        PAYLOAD_DATABASE_URI: url,
        VERCEL_ENV: "production",
      });

      expect(config.issue?.code).toBe("non-runtime-database-role");
      expect(config.issue?.message).toContain("cms_runtime");
      expect(config.issue?.message).not.toContain("super-secret");
      expect(() => assertPayloadDatabaseConfiguration(config)).toThrow(
        PayloadDatabaseConfigurationError,
      );
    },
  );

  it("accepts the cms_runtime login, direct or through the pooler, when protected deployments supply verify-full and CA (WP6 part 2a, F5)", () => {
    const pooled = resolvePayloadDatabaseConfig({
      PAYLOAD_DATABASE_URI: SUPAVISOR_VERIFY_FULL_URL,
      PAYLOAD_DATABASE_SSL_CA: FIXTURE_SSL_CA,
      VERCEL_TARGET_ENV: "core-development",
      VERCEL_ENV: "preview",
    });

    expect(pooled.loginRole).toBe("cms_runtime");
    expect(pooled.issue).toBeNull();

    const direct = resolvePayloadDatabaseConfig({
      PAYLOAD_DATABASE_URI:
        "postgresql://cms_runtime:super-secret@10.0.0.5:5432/postgres?sslmode=verify-full",
      PAYLOAD_DATABASE_SSL_CA: FIXTURE_SSL_CA,
      VERCEL_ENV: "production",
    });

    expect(direct.loginRole).toBe("cms_runtime");
    expect(direct.issue).toBeNull();
  });

  it("blocks a protected deployment that holds the CMS migration connection", () => {
    const config = resolvePayloadDatabaseConfig({
      PAYLOAD_DATABASE_URI: SUPAVISOR_POOLER_URL,
      PAYLOAD_MIGRATION_DATABASE_URI: SUPAVISOR_POOLER_URL.replace(
        "cms_runtime.",
        "cms_owner.",
      ),
      VERCEL_ENV: "production",
    });

    expect(config.issue?.code).toBe("migration-credential-in-runtime");
    expect(config.issue?.message).toContain("PAYLOAD_MIGRATION_DATABASE_URI");
    expect(config.issue?.message).not.toContain("super-secret");
  });

  // Council round 2, A7b: node-postgres lets the query's `user` and `host`
  // override the URL's own, so a cms_runtime-looking URL could log in as
  // postgres, or reach another server.
  it.each([
    [
      "a user override",
      `${SUPAVISOR_POOLER_URL}&user=postgres.btewedpsxwsjczvmegby`,
    ],
    [
      "a host override",
      `${SUPAVISOR_POOLER_URL}&host=db.btewedpsxwsjczvmegby.supabase.co`,
    ],
    ["a hostaddr override", `${SUPAVISOR_POOLER_URL}&hostaddr=10.0.0.9`],
    ["a port override", `${SUPAVISOR_POOLER_URL}&port=6543`],
  ])(
    "blocks a protected deployment whose cms_runtime URL carries %s",
    (_label, url) => {
      const config = resolvePayloadDatabaseConfig({
        PAYLOAD_DATABASE_URI: url,
        VERCEL_ENV: "production",
      });

      expect(config.issue?.code).toBe("database-url-routing-override");
      expect(config.issue?.message).not.toContain("super-secret");
      expect(config.issue?.message).not.toContain("btewedpsxwsjczvmegby");
      expect(() => assertPayloadDatabaseConfiguration(config)).toThrow(
        PayloadDatabaseConfigurationError,
      );
    },
  );

  it("leaves local development free to use the local superuser", () => {
    const config = resolvePayloadDatabaseConfig({
      NODE_ENV: "development",
      PAYLOAD_DATABASE_URI:
        "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    });

    expect(config.loginRole).toBe("postgres");
    expect(config.issue).toBeNull();
  });
});

describe("Payload never creates a database (disableCreateDatabase)", () => {
  it.each([
    ["local development", { NODE_ENV: "development" }],
    [
      "a protected deployment",
      { PAYLOAD_DATABASE_URI: SUPAVISOR_POOLER_URL, VERCEL_ENV: "production" },
    ],
  ])("turns database creation off in %s", (_label, env) => {
    expect(resolvePayloadDatabaseConfig(env).disableCreateDatabase).toBe(true);
  });
});

describe("admin build step for protected Payload database TLS (WP6 part 2a, Q4)", () => {
  const adminDir = path.resolve("apps/admin");

  const checkScript = path.resolve(
    "scripts/cms/check-payload-database-config.mjs",
  );

  it("wires the database configuration check into apps/admin build before next build", () => {
    const manifest = z
      .object({ scripts: z.object({ build: z.string() }) })
      .parse(
        JSON.parse(readFileSync(path.join(adminDir, "package.json"), "utf-8")),
      );

    const buildScript = manifest.scripts.build;

    const checkIndex = buildScript.indexOf(
      "scripts/cms/check-payload-database-config.mjs",
    );

    const nextBuildIndex = buildScript.indexOf("next build");

    expect(checkIndex).toBeGreaterThan(-1);
    expect(nextBuildIndex).toBeGreaterThan(checkIndex);
  });

  it.each([
    ["production", { VERCEL_ENV: "production" }],
    [
      "core-development",
      { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "core-development" },
    ],
  ])(
    "fails a %s build with no-verify, printing the issue code and no URL, password, or CA",
    (_label, targetEnv) => {
      const result = spawnSync(process.execPath, [checkScript], {
        cwd: adminDir,
        encoding: "utf-8",
        env: {
          NODE_ENV: "production",
          PATH: process.env.PATH,
          PAYLOAD_DATABASE_URI: SUPAVISOR_POOLER_URL,
          ...targetEnv,
        },
      });

      const output = `${result.stdout}${result.stderr}`;

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("supavisor-ssl-mode");
      expect(output).not.toContain("super-secret");
      expect(output).not.toContain("pooler.supabase.com");
      expect(output).not.toContain("btewedpsxwsjczvmegby");
    },
  );

  it("fails a protected build with a whitespace-only CA, printing the code and no values", () => {
    const result = spawnSync(process.execPath, [checkScript], {
      cwd: adminDir,
      encoding: "utf-8",
      env: {
        NODE_ENV: "production",
        PATH: process.env.PATH,
        PAYLOAD_DATABASE_URI: SUPAVISOR_VERIFY_FULL_URL,
        PAYLOAD_DATABASE_SSL_CA: " \n\t ",
        VERCEL_ENV: "production",
      },
    });

    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("supavisor-ssl-mode");
    expect(output).not.toContain("super-secret");
    expect(output).not.toContain("pooler.supabase.com");
  });

  it("passes a protected build with verify-full and CA, and does nothing on unprotected targets", () => {
    const protectedPass = spawnSync(process.execPath, [checkScript], {
      cwd: adminDir,
      encoding: "utf-8",
      env: {
        NODE_ENV: "production",
        PATH: process.env.PATH,
        PAYLOAD_DATABASE_URI: SUPAVISOR_VERIFY_FULL_URL,
        PAYLOAD_DATABASE_SSL_CA: FIXTURE_SSL_CA,
        VERCEL_ENV: "production",
      },
    });

    expect(protectedPass.status).toBe(0);
    expect(`${protectedPass.stdout}${protectedPass.stderr}`).not.toContain(
      FIXTURE_SSL_CA,
    );

    const unprotectedPass = spawnSync(process.execPath, [checkScript], {
      cwd: adminDir,
      encoding: "utf-8",
      env: {
        NODE_ENV: "production",
        PATH: process.env.PATH,
        PAYLOAD_DATABASE_URI: SUPAVISOR_POOLER_URL,
        VERCEL_ENV: "preview",
      },
    });

    expect(unprotectedPass.status).toBe(0);
    expect(unprotectedPass.stdout).toBe("");
    expect(unprotectedPass.stderr).toBe("");

    const otherHostNoVerify = spawnSync(process.execPath, [checkScript], {
      cwd: adminDir,
      encoding: "utf-8",
      env: {
        NODE_ENV: "production",
        PATH: process.env.PATH,
        PAYLOAD_DATABASE_URI:
          "postgresql://cms_runtime:super-secret@db.internal.example:5432/postgres?sslmode=no-verify",
        VERCEL_ENV: "production",
      },
    });

    expect(otherHostNoVerify.status).not.toBe(0);
    expect(otherHostNoVerify.stderr).toContain("supavisor-ssl-mode");
    expect(
      `${otherHostNoVerify.stdout}${otherHostNoVerify.stderr}`,
    ).not.toContain("db.internal.example");

    const otherHostVerified = spawnSync(process.execPath, [checkScript], {
      cwd: adminDir,
      encoding: "utf-8",
      env: {
        NODE_ENV: "production",
        PATH: process.env.PATH,
        PAYLOAD_DATABASE_URI:
          "postgresql://cms_runtime:super-secret@db.internal.example:5432/postgres?sslmode=verify-full",
        PAYLOAD_DATABASE_SSL_CA: FIXTURE_SSL_CA,
        VERCEL_ENV: "production",
      },
    });

    expect(otherHostVerified.status).toBe(0);

    const loopbackRuntimeBuild = spawnSync(process.execPath, [checkScript], {
      cwd: adminDir,
      encoding: "utf-8",
      env: {
        NODE_ENV: "production",
        PATH: process.env.PATH,
        PAYLOAD_DATABASE_URI:
          "postgresql://cms_runtime:super-secret@localhost:5432/postgres",
        VERCEL_ENV: "production",
      },
    });

    expect(loopbackRuntimeBuild.status).toBe(0);
  });

  it("lists PAYLOAD_DATABASE_SSL_CA and PAYLOAD_MIGRATION_DATABASE_URI in turbo.json build env and the check script in apps/admin/turbo.json inputs so Turbo cache hits cannot skip the TLS check", () => {
    const rootTurbo = z
      .object({
        tasks: z.object({ build: z.object({ env: z.array(z.string()) }) }),
      })
      .parse(JSON.parse(readFileSync(path.resolve("turbo.json"), "utf-8")));

    expect(rootTurbo.tasks.build.env).toContain("PAYLOAD_DATABASE_URI");
    expect(rootTurbo.tasks.build.env).toContain("PAYLOAD_DATABASE_SSL_CA");
    expect(rootTurbo.tasks.build.env).toContain(
      "PAYLOAD_MIGRATION_DATABASE_URI",
    );

    const adminTurbo = z
      .object({
        tasks: z.object({ build: z.object({ inputs: z.array(z.string()) }) }),
      })
      .parse(
        JSON.parse(readFileSync(path.join(adminDir, "turbo.json"), "utf-8")),
      );

    expect(adminTurbo.tasks.build.inputs).toContain(
      "$TURBO_ROOT$/scripts/cms/check-payload-database-config.mjs",
    );
  });
});

async function failureOf(operation: Promise<void>) {
  try {
    await operation;

    return null;
  } catch (error) {
    assert.instanceOf(error, Error);

    return error;
  }
}

describe("the role a protected deployment's Payload session runs as (832, T-B6)", () => {
  const LOOPBACK_RUNTIME_URL =
    "postgresql://cms_runtime:super-secret@127.0.0.1:54322/postgres";

  function sessionAnswering(row: PayloadDatabaseSessionRoleRow | undefined) {
    const query = vi.fn(async (_text: string) => ({ rows: row ? [row] : [] }));

    return { query };
  }

  it("checks every new connection of a protected deployment's pool, and none of a local one", () => {
    const hosted = resolvePayloadDatabaseConfig({
      PAYLOAD_DATABASE_URI: SUPAVISOR_VERIFY_FULL_URL,
      PAYLOAD_DATABASE_SSL_CA: FIXTURE_SSL_CA,
      VERCEL_ENV: "production",
    });

    expect(hosted.pool.onConnect).toBeTypeOf("function");
    expect(hosted.pool.onConnect).toBe(requirePayloadRuntimeSession);

    const local = resolvePayloadDatabaseConfig({
      PAYLOAD_DATABASE_URI: LOOPBACK_RUNTIME_URL,
    });

    expect(local.pool.onConnect).toBeUndefined();
  });

  it("admits a session whose current_user and session_user are both cms_runtime", async () => {
    const client = sessionAnswering({
      current_user: "cms_runtime",
      session_user: "cms_runtime",
    });

    await expect(requirePayloadRuntimeSession(client)).resolves.toBeUndefined();
    expect(client.query).toHaveBeenCalledWith(
      "select current_user, session_user",
    );
  });

  it.each([
    [
      "a login as postgres",
      { current_user: "postgres", session_user: "postgres" },
    ],
    [
      "a login as cms_owner",
      { current_user: "cms_owner", session_user: "cms_owner" },
    ],
    [
      "cms_runtime switched to another role by a startup parameter",
      { current_user: "cms_owner", session_user: "cms_runtime" },
    ],
    [
      "another login switched to cms_runtime",
      { current_user: "cms_runtime", session_user: "postgres" },
    ],
    ["no row", undefined],
  ])("refuses %s, naming no address, host or password", async (_case, row) => {
    const refused = await failureOf(
      requirePayloadRuntimeSession(sessionAnswering(row)),
    );

    expect(refused).toBeInstanceOf(PayloadDatabaseConfigurationError);
    assert.instanceOf(refused, PayloadDatabaseConfigurationError);
    expect(refused.code).toBe("non-runtime-session-role");
    const message = refused.message;
    expect(message).toContain("cms_runtime");

    for (const secret of [
      "super-secret",
      "127.0.0.1",
      "pooler.supabase.com",
      "postgresql://",
    ]) {
      expect(message).not.toContain(secret);
    }
  });

  const DRIVER_TEXT = [
    "synthetic-db.internal.example",
    "hunter2",
    "ECONNRESET",
    "postgresql://",
  ];

  function driverFailure() {
    const error = new Error(
      "read ECONNRESET postgresql://cms_runtime:hunter2@synthetic-db.internal.example:6543/postgres",
    );

    error.stack = `${error.message}\n    at synthetic-db.internal.example`;

    return error;
  }

  function expectNoDriverText(text: string) {
    for (const leaked of DRIVER_TEXT) {
      expect(text).not.toContain(leaked);
    }
  }

  it("refuses with fixed words and its own code when the role query fails, carrying no driver message, cause or stack", async () => {
    const refused = await failureOf(
      requirePayloadRuntimeSession({
        query: vi.fn(async () => {
          throw driverFailure();
        }),
      }),
    );

    expect(refused).toBeInstanceOf(PayloadDatabaseConfigurationError);
    assert.instanceOf(refused, PayloadDatabaseConfigurationError);
    const error = refused;
    expect(error.code).toBe("session-role-query-failed");
    expect(error.message).toBe(
      "Payload could not read its database session's role, so Web Studio does not serve on it. Check that PAYLOAD_DATABASE_URI is the cms_runtime Supavisor session pooler URL and that its database answers.",
    );
    expect(error.cause).toBeUndefined();
    expectNoDriverText(String(error.stack));
  });

  it(`refuses with fixed words and its own code when the role query has not answered after ${PAYLOAD_SESSION_ROLE_CHECK_TIMEOUT_MS} ms`, async () => {
    vi.useFakeTimers();

    try {
      type RoleCheck = { settled: "pending" | Error | null };

      const state: RoleCheck = {
        settled: "pending",
      };

      const checkRole = async () => {
        state.settled = await failureOf(
          requirePayloadRuntimeSession({
            query: vi.fn(() => new Promise<never>(() => {})),
          }),
        );
      };

      const check = checkRole();
      await vi.advanceTimersByTimeAsync(
        PAYLOAD_SESSION_ROLE_CHECK_TIMEOUT_MS - 1,
      );
      expect(state.settled).toBe("pending");
      await vi.advanceTimersByTimeAsync(1);
      expect(state.settled).toBeInstanceOf(PayloadDatabaseConfigurationError);
      await check;
      assert.instanceOf(state.settled, PayloadDatabaseConfigurationError);
      const error = state.settled;
      expect(error.code).toBe("session-role-query-timeout");
      expect(error.message).toBe(
        "Payload's database session did not answer its role check within 5 seconds, so Web Studio does not serve on it. Check that PAYLOAD_DATABASE_URI is the cms_runtime Supavisor session pooler URL and that its database answers.",
      );
      expect(error.cause).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears its timer when the role query answers in time", async () => {
    vi.useFakeTimers();

    try {
      await requirePayloadRuntimeSession(
        sessionAnswering({
          current_user: "cms_runtime",
          session_user: "cms_runtime",
        }),
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [
      {
        current_user: "synthetic-db.internal.example",
        session_user: "hunter2",
      },
      "Payload's database session runs as another role (login another role), not cms_runtime",
    ],
    [
      { current_user: "cms_owner", session_user: "hunter2" },
      "Payload's database session runs as cms_owner (login another role), not cms_runtime",
    ],
    [
      { current_user: "tenant_guard", session_user: "postgres" },
      "Payload's database session runs as tenant_guard (login postgres), not cms_runtime",
    ],
    [
      undefined,
      "Payload's database session runs as another role (login another role), not cms_runtime",
    ],
  ])(
    "names a role only from this project's closed list of role names (%o)",
    async (row, opening) => {
      const refused = await failureOf(
        requirePayloadRuntimeSession(sessionAnswering(row)),
      );

      expect(refused?.message.startsWith(opening)).toBe(true);
      expectNoDriverText(String(refused?.message));
    },
  );
});

describe("what the installed Postgres adapter's logger receives when the role check refuses (832, T-B6)", () => {
  const LEAKS = [
    "synthetic-db.internal.example",
    "hunter2",
    "ECONNRESET",
    "super-secret",
    "pooler.supabase.com",
    "postgresql://",
  ];

  function fakeClient(
    query: () => Promise<{ rows: PayloadDatabaseSessionRoleRow[] }>,
  ) {
    function installRoleQuery(session: {
      connect: (ready: (error: null) => void) => void;
      query: (
        text: string,
      ) => Promise<{ rows: PayloadDatabaseSessionRoleRow[] }>;
      end: (closed: () => void) => void;
    }) {
      vi.spyOn(session, "connect").mockImplementation((ready) => {
        queueMicrotask(() => ready(null));
      });
      vi.spyOn(session, "query").mockImplementation(query);
      vi.spyOn(session, "end").mockImplementation((closed) => {
        closed();
      });
    }

    return class RoleCheckClient extends Client {
      constructor() {
        super();
        installRoleQuery(this);
      }
    };
  }

  let postgresAdapter: typeof import("../../../apps/admin/node_modules/@payloadcms/db-postgres/dist/index.js").postgresAdapter;

  beforeAll(async () => {
    ({ postgresAdapter } =
      await import("../../../apps/admin/node_modules/@payloadcms/db-postgres/dist/index.js"));
  }, 180_000);

  async function connectThroughAdapter(
    query: () => Promise<{ rows: PayloadDatabaseSessionRoleRow[] }>,
  ) {
    const payload = new BasePayload();
    payload.logger = getLogger();

    const logger = {
      error: vi.spyOn(payload.logger, "error").mockImplementation(() => {}),
    };

    vi.spyOn(payload.logger, "info").mockImplementation(() => {});
    vi.spyOn(payload.logger, "warn").mockImplementation(() => {});

    const { pool } = resolvePayloadDatabaseConfig({
      PAYLOAD_DATABASE_URI: SUPAVISOR_VERIFY_FULL_URL,
      PAYLOAD_DATABASE_SSL_CA: FIXTURE_SSL_CA,
      VERCEL_ENV: "production",
    });

    const options = { ...pool, Client: fakeClient(query) };

    const adapter = postgresAdapter({
      migrationDir: path.resolve("apps/admin/src/migrations"),
      pool: options,
    }).init({ payload });

    if (!adapter.connect) {
      throw new Error("No adapter connection");
    }

    adapter.initializing.catch(() => {});

    const thrown = await failureOf(adapter.connect());

    return { logger, thrown };
  }

  function expectNothingLeaked(text: string) {
    for (const leaked of LEAKS) {
      expect(text).not.toContain(leaked);
    }
  }

  it.each([
    [
      "a failed role query",
      () =>
        Promise.reject(
          new Error(
            "read ECONNRESET postgresql://x:hunter2@synthetic-db.internal.example/postgres",
          ),
        ),
      "session-role-query-failed",
    ],
    [
      "a role outside the closed list",
      () =>
        Promise.resolve({
          rows: [
            {
              current_user: "synthetic-db.internal.example",
              session_user: "hunter2",
            },
          ],
        }),
      "non-runtime-session-role",
    ],
  ])(
    "%s logs a fixed diagnostic and no driver text",
    async (_case, query, code) => {
      const { logger, thrown } = await connectThroughAdapter(query);
      expect(logger.error).toHaveBeenCalledOnce();

      const logged = logger.error.mock.calls[0];
      assert.isDefined(logged);

      const { err, msg } = z
        .object({ err: z.instanceof(Error), msg: z.string() })
        .parse(logged[0]);

      const { code: loggedCode } = z.object({ code: z.string() }).parse(err);

      expect(loggedCode).toBe(code);
      expect(err.cause).toBeUndefined();
      expectNothingLeaked(msg);
      expectNothingLeaked(err.message);
      expectNothingLeaked(String(err.stack));
      expect(thrown).toBeInstanceOf(Error);
      expectNothingLeaked(String(thrown?.message));
    },
  );

  it("an unanswered role query ends start-up with the fixed diagnostic instead of holding it", async () => {
    vi.useFakeTimers();

    try {
      const pending = connectThroughAdapter(() => new Promise<never>(() => {}));
      await vi.advanceTimersByTimeAsync(PAYLOAD_SESSION_ROLE_CHECK_TIMEOUT_MS);
      const { logger, thrown } = await pending;
      expect(thrown).toBeInstanceOf(Error);

      const logged = logger.error.mock.calls[0];
      assert.isDefined(logged);

      const { err, msg } = z
        .object({ err: z.instanceof(Error), msg: z.string() })
        .parse(logged[0]);

      const { code: loggedCode } = z.object({ code: z.string() }).parse(err);

      expect(loggedCode).toBe("session-role-query-timeout");
      expectNothingLeaked(msg);
    } finally {
      vi.useRealTimers();
    }
  });
});
