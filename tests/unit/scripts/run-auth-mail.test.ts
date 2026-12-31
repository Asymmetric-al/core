import { describe, expect, it, test } from "vitest";
import { resolveCmsMigrationDatabaseUrl } from "../../../scripts/cms/lib/migration-connection.mjs";

import {
  authMailCmsEnv,
  authMailDeliveryEnv,
  authMailEnvFromStatus,
  authMailRunEnv,
  statusArguments,
} from "../../../scripts/e2e/run-auth-mail.mjs";
import { requireStrictSettings } from "../../../scripts/cms/lib/strict-scope.mjs";

/**
 * Council round 2, B4: `bun run test:e2e:auth-mail` runs the Supabase Auth
 * email journeys against the local stack it finds, and fails, rather than
 * skipping every journey, when it cannot read that stack.
 */
const STATUS = [
  "==> Global Supabase CLI does not match 2.121.0; using pinned fallback.",
  'ANON_KEY="anon.jwt.value"',
  'API_URL="http://127.0.0.1:25321"',
  'DB_URL="postgresql://postgres:postgres@127.0.0.1:25322/postgres"',
  'MAILPIT_URL="http://127.0.0.1:25324"',
  'SECRET_KEY="secret.key.value"',
  'SERVICE_ROLE_KEY="service.jwt.value"',
  "Stopped services: [supabase_studio_core]",
].join("\n");

describe("the auth email suite's environment", () => {
  it("names the local stack's values as the apps and the journeys read them", () => {
    expect(authMailEnvFromStatus(STATUS)).toEqual({
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:25321",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon.jwt.value",
      SUPABASE_SERVICE_ROLE_KEY: "service.jwt.value",
      E2E_AUTH_MAIL_URL: "http://127.0.0.1:25324",
      // AL-2675: the journeys give a person the membership an app needs,
      // which only the database holds (authz is not on the Data API).
      E2E_AUTH_MAIL_DB_URL:
        "postgresql://postgres:postgres@127.0.0.1:25322/postgres",
    });
  });

  it("refuses a stack that does not report every value, naming what is missing and no value", () => {
    const partial = STATUS.split("\n")
      .filter((line) => !line.startsWith("MAILPIT_URL"))
      .join("\n");

    expect(() => authMailEnvFromStatus(partial)).toThrow(/MAILPIT_URL/);
    expect(() => authMailEnvFromStatus(partial)).not.toThrow(/jwt\.value/);
    expect(() => authMailEnvFromStatus("")).toThrow(
      /bun run supabase -- start/,
    );
  });

  it("hands over the file store's address, region and keys only when asked, and only on this machine", () => {
    const status = [
      STATUS,
      'STORAGE_S3_URL="http://127.0.0.1:25321/storage/v1/s3"',
      'S3_PROTOCOL_REGION="local"',
      'S3_PROTOCOL_ACCESS_KEY_ID="s3.key.id"',
      'S3_PROTOCOL_ACCESS_KEY_SECRET="s3.key.secret"',
    ].join("\n");

    const remote = status.replace(
      "http://127.0.0.1:25321/storage",
      "https://abc.supabase.co/storage",
    );

    const storageKeys = { storageKeys: true };
    expect(authMailEnvFromStatus(status, storageKeys)).toMatchObject({
      LOCAL_STACK_S3_URL: "http://127.0.0.1:25321/storage/v1/s3",
      LOCAL_STACK_S3_REGION: "local",
      LOCAL_STACK_S3_KEY_ID: "s3.key.id",
      LOCAL_STACK_S3_KEY: "s3.key.secret",
    });
    expect(authMailEnvFromStatus(remote)).not.toHaveProperty(
      "LOCAL_STACK_S3_URL",
    );
    expect(() => authMailEnvFromStatus(remote, storageKeys)).toThrow(
      /STORAGE_S3_URL is not on this machine/,
    );
    expect(() => authMailEnvFromStatus(STATUS, storageKeys)).toThrow(
      /did not report STORAGE_S3_URL/,
    );
  });

  it("refuses a stack that is not on this machine", () => {
    expect(() =>
      authMailEnvFromStatus(
        STATUS.replace("http://127.0.0.1:25321", "https://abc.supabase.co"),
      ),
    ).toThrow(/local Supabase stack/);
    expect(() =>
      authMailEnvFromStatus(
        STATUS.replace("@127.0.0.1:25322", "@db.abc.supabase.co:5432"),
      ),
    ).toThrow(/DB_URL is not on this machine/);
  });

  // Council round 1 on slice A, A18, kept through the merge of develop
  // (d2402280c): each routing key the query may carry is refused, by the
  // runner and by the journeys, now through isLoopbackDatabaseUrl.
  it.each(["host", "hostaddr", "port", "dbname", "user", "service"])(
    "refuses a database URL whose query routes it elsewhere (%s)",
    async (key) => {
      const routed = `postgresql://postgres:postgres@127.0.0.1:25322/postgres?${key}=db.example.com`;
      expect(() =>
        authMailEnvFromStatus(
          STATUS.replace(
            "postgresql://postgres:postgres@127.0.0.1:25322/postgres",
            routed,
          ),
        ),
      ).toThrow(/DB_URL is not on this machine/);

      const { readAuthMailEnv } = await import("../../e2e/helpers/auth-mail");
      expect(() =>
        readAuthMailEnv({
          NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:25321",
          NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
          SUPABASE_SERVICE_ROLE_KEY: "service",
          E2E_AUTH_MAIL_URL: "http://127.0.0.1:25324",
          E2E_AUTH_MAIL_DB_URL: routed,
        }),
      ).toThrow(/does not name a database on this machine/);
    },
  );

  // AL-2674, phase 15: node-postgres, which the journeys write memberships
  // through, follows a host in the query over the one the URL shows. So the
  // database is judged by isLoopbackDatabaseUrl, never by its host name.
  it.each([
    ["a query host", "/postgres?host=db.abc.supabase.co"],
    ["a query host address", "/postgres?hostaddr=203.0.113.9"],
    ["a socket directory as the query host", "/postgres?host=%2Fvar%2Frun"],
  ])(
    "refuses a database on this machine's host name with %s",
    (_case, rest) => {
      expect(() =>
        authMailEnvFromStatus(
          STATUS.replace(
            "@127.0.0.1:25322/postgres",
            `@127.0.0.1:25322${rest}`,
          ),
        ),
      ).toThrow(/DB_URL is not on this machine/);
    },
  );

  it("reads the default stack, or the one AUTH_MAIL_SUPABASE_WORKDIR names", () => {
    expect(statusArguments({})).toEqual(["status", "-o", "env"]);
    expect(
      statusArguments({ AUTH_MAIL_SUPABASE_WORKDIR: "/tmp/stack-a" }),
    ).toEqual(["status", "-o", "env", "--workdir", "/tmp/stack-a"]);
  });
});

describe("AL-2671: the organization's mail in the auth email journeys", () => {
  it("hands the stack's secret key to the journeys' servers, which Core's link issuers read, and refuses a stack that does not report it; the other suites sharing the reader get no secret key", () => {
    const linkIssuers = { linkIssuers: true };
    expect(authMailEnvFromStatus(STATUS, linkIssuers).SUPABASE_SECRET_KEY).toBe(
      "secret.key.value",
    );
    expect(authMailEnvFromStatus(STATUS)).not.toHaveProperty(
      "SUPABASE_SECRET_KEY",
    );
    expect(() =>
      authMailEnvFromStatus(
        STATUS.split("\n")
          .filter((line) => !line.startsWith("SECRET_KEY"))
          .join("\n"),
        linkIssuers,
      ),
    ).toThrow(/did not report SECRET_KEY/);
  });

  it("gives each run its own sender-sealing key and webhook secret, and the mail catcher's port", () => {
    const first = authMailDeliveryEnv({});
    const second = authMailDeliveryEnv({});
    expect(first.AUTH_MAIL_RESEND_ENCRYPTION_KEY).toMatch(/^[0-9a-f]{64}$/);
    expect(second.AUTH_MAIL_RESEND_ENCRYPTION_KEY).not.toBe(
      first.AUTH_MAIL_RESEND_ENCRYPTION_KEY,
    );
    expect(first.AUTH_MAIL_RESEND_WEBHOOK_SECRET).toMatch(
      /^whsec_[A-Za-z0-9+/]{32}$/,
    );
    expect(second.AUTH_MAIL_RESEND_WEBHOOK_SECRET).not.toBe(
      first.AUTH_MAIL_RESEND_WEBHOOK_SECRET,
    );
    expect(first.AUTH_MAIL_MAIL_PORT).toBe("3199");
  });

  it("keeps a key, a webhook secret and a port the shell sets", () => {
    const key = "k".repeat(40);
    const secret = `whsec_${"c".repeat(32)}`;
    expect(
      authMailDeliveryEnv({
        AUTH_MAIL_RESEND_ENCRYPTION_KEY: key,
        AUTH_MAIL_RESEND_WEBHOOK_SECRET: secret,
        AUTH_MAIL_MAIL_PORT: "34199",
      }),
    ).toEqual({
      AUTH_MAIL_RESEND_ENCRYPTION_KEY: key,
      AUTH_MAIL_RESEND_WEBHOOK_SECRET: secret,
      AUTH_MAIL_MAIL_PORT: "34199",
    });
  });
});

test("keeps migrations and browser requests on the stack selected for the CMS journey", () => {
  const inherited = {
    E2E_AUTH_MAIL_DB_URL: "postgresql://localhost:39900/selected",
    PAYLOAD_MIGRATION_DATABASE_URI: "postgresql://localhost:39800/other",
    PLAYWRIGHT_ADMIN_URL: "http://localhost:39901",
    PLAYWRIGHT_DONOR_URL: "http://localhost:39902",
    AUTH_MAIL_ADMIN_PORT: "39911",
    AUTH_MAIL_DONOR_PORT: "39912",
  };

  const env = { ...inherited, ...authMailCmsEnv(inherited) };
  expect(resolveCmsMigrationDatabaseUrl(env).markerUrl).toBe(
    inherited.E2E_AUTH_MAIL_DB_URL,
  );
  expect(env.PLAYWRIGHT_ADMIN_URL).toBe("http://localhost:39911");
  expect(env.PLAYWRIGHT_DONOR_URL).toBe("http://localhost:39912");
});

test("leaves missing strict CMS credentials missing and preserves an explicit test login", () => {
  const seeded = authMailCmsEnv({});
  expect(seeded.DEMO_ADMIN_EMAIL).toBeUndefined();
  expect(seeded.DEMO_PASSWORD).toBeUndefined();

  const explicit = {
    DEMO_ADMIN_EMAIL: "staff@example.test",
    DEMO_PASSWORD: "fixture-only",
  };

  expect(authMailCmsEnv(explicit)).toMatchObject(explicit);
});

test("strict auth-mail refuses a caller E2E_AUTH_BYPASS instead of overwriting it", () => {
  const suiteEnv = authMailEnvFromStatus(STATUS, { linkIssuers: true });

  const env = authMailRunEnv(suiteEnv, {
    CMS_LOCAL_STRICT: "1",
    E2E_AUTH_BYPASS: "true",
    DEMO_ADMIN_EMAIL: "demo-owner@givehope.test",
    DEMO_PASSWORD: "demo-password",
  });

  expect(env.E2E_AUTH_BYPASS).toBe("true");
  expect(() => requireStrictSettings(env)).toThrow("E2E_AUTH_BYPASS");
});
