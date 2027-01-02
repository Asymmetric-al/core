// Qualifies the pinned Payload release against Core's database roles on a
// new, disposable, loopback database (plan 6.7 and 15.2; WP1, AL-2674):
//
//   1. Supabase migrations from empty, with the catalog and field-policy gates.
//   2. Payload migrations from empty, as the cms_owner login.
//   3. Ownership and grants: cms_owner owns all of cms; cms_runtime holds only
//      row privileges in it, and only reads Payload's migration ledger; the
//      Data API roles hold nothing in cms.
//   4. Confinement: as cms_runtime, reading public.donors, creating a table,
//      dropping a column and writing the migration ledger all fail.
//   5. Start-up as cms_runtime with schema push off, with every statement the
//      adapter sends recorded: no schema change, no ledger write, and the
//      catalog unchanged.
//   6. Local API access defaults and version-read access on the pin.
//   7. Start-up with schema push left on: it must fail and change nothing.
//   8. Start-up against a missing database: it must fail without trying to
//      create the database.
//   9. Payload's REST routes answer under `/web-studio/api` and not under
//      `/api` (plan 5.2; AL-2675, WP2b slice C): Payload's own router on the
//      pin, and the Next.js route files that hand requests to it.
//
// Usage:
//   PAYLOAD_QUALIFICATION_ADMIN_URL=postgresql://postgres:<pw>@127.0.0.1:<port>/postgres \
//     node scripts/cms/qualify-payload-pin.mjs --database=<new_name> [--keep] [--report=<file>]
//
// The admin URL must be a superuser on a server on this machine, as the
// repository's one local-database decision (isLoopbackDatabaseUrl) admits it:
// 127.0.0.1, localhost or [::1], with no routing override. The database must
// not exist yet; it is dropped afterwards unless --keep is given. Both CMS
// roles get a random password for the run and lose it afterwards.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { createRequire } from "node:module";

import { Client } from "pg";

import { HOSTED_LIKE_CREATE_DATABASE } from "../lib/database-locale.mjs";
import { isLoopbackDatabaseUrl } from "../lib/psql.mjs";
import { adminAppDir, cmsScriptsDir, repoRoot } from "./lib/paths.mjs";
import {
  cmsNameCollisions,
  judgeLedgerKey,
  judgePoolingProbe,
  judgeSuppliedMediaIds,
  poolingPlan,
  summarizeQualification,
} from "./lib/qualify-checks.mjs";
import { startTransactionPooler } from "./lib/transaction-pooler.mjs";
import { payloadReviewMessage } from "./payload-cohort.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const RESULT_PREFIX = "PAYLOAD_QUALIFICATION_RESULT ";
const DATABASE_NAME = /^[a-z][a-z0-9_]{0,62}$/;
const PUSH_PROBE_COLUMN = { table: "pages", column: "summary" };

function parseArgs(argv) {
  const options = {
    keep: false,
    database: null,
    report: null,
    transactionPooler: false,
  };

  for (const arg of argv) {
    if (arg === "--keep") {
      options.keep = true;
    } else if (arg === "--transaction-pooler") {
      options.transactionPooler = true;
    } else if (arg.startsWith("--database=")) {
      options.database = arg.slice(11);
    } else if (arg.startsWith("--report=")) {
      options.report = arg.slice(9);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!options.database || !DATABASE_NAME.test(options.database)) {
    throw new Error("--database=<name> must be a plain lower-case name.");
  }

  return options;
}

const NOT_LOCAL =
  "Payload qualification runs only against a database on this machine: a Postgres URL on 127.0.0.1, localhost or [::1] with no routing override (host, hostaddr, port, dbname, user or service) in its query.";

/**
 * The admin server URL, admitted by the repository's one local-database
 * decision before anything connects. The decision is made on the very string
 * the maintenance client connects with, so a query key that node-postgres
 * would follow instead of the host shown is refused here, not followed later.
 */
function adminServerUrl() {
  const raw = process.env.PAYLOAD_QUALIFICATION_ADMIN_URL?.trim();

  if (!raw) {
    throw new Error(
      "Set PAYLOAD_QUALIFICATION_ADMIN_URL to a loopback superuser URL.",
    );
  }

  let url;

  try {
    url = new URL(raw);
  } catch {
    throw new Error("PAYLOAD_QUALIFICATION_ADMIN_URL is not a valid URL.");
  }

  if (!isLoopbackDatabaseUrl(url.toString())) {
    throw new Error(NOT_LOCAL);
  }

  return url;
}

/** A URL for `database` on the admitted server, admitted again as built. */
function databaseUrl(server, database, login) {
  const url = new URL(server.toString());
  url.pathname = `/${database}`;

  if (login) {
    url.username = login.role;
    url.password = login.password;
  }

  url.search = "";
  const built = url.toString();

  if (!isLoopbackDatabaseUrl(built)) {
    throw new Error(NOT_LOCAL);
  }

  return built;
}

const results = [];

function record(name, pass, detail = {}) {
  const outcome = pass ? "PASS" : "FAIL";
  results.push({ name, pass: Boolean(pass), outcome, detail });
  const reason = !pass && detail.reason ? ` (${detail.reason})` : "";
  process.stdout.write(`${outcome}  ${name}${reason}\n`);
}

function skip(name, reason) {
  results.push({ name, pass: null, outcome: "SKIPPED", detail: { reason } });
  process.stdout.write(`SKIPPED  ${name} (${reason})\n`);
}

function childEnv(overrides) {
  const withheld = new Set([
    "SUPABASE_DB_URL",
    "DATABASE_URL",
    "PAYLOAD_DATABASE_URI",
    "PAYLOAD_MIGRATION_DATABASE_URI",
    "PAYLOAD_DISABLE_SCHEMA_PUSH",
    "PAYLOAD_DATABASE_POOL_MAX",
    "PAYLOAD_DATABASE_SSL_CA",
    "VERCEL",
    "VERCEL_ENV",
    "VERCEL_TARGET_ENV",
    "BLOB_READ_WRITE_TOKEN",
    "RESEND_API_KEY",
    "CMS_HOSTED_MIGRATION_REF",
    "CMS_HOSTED_MIGRATION_ROLE",
  ]);

  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !withheld.has(key)),
  );

  return {
    ...env,
    SKIP_ENV_VALIDATION: "1",
    NEXT_PUBLIC_SUPABASE_URL:
      process.env.NEXT_PUBLIC_SUPABASE_URL || "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY:
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "example-anon-key",
    PAYLOAD_SECRET: randomBytes(24).toString("hex"),
    ...overrides,
  };
}

function runSync(label, command, args, options) {
  const result = spawnSync(command, args, {
    encoding: "utf-8",
    shell: false,
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });

  return {
    label,
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
    error: result.error?.message ?? null,
  };
}

function runAsync(command, args, options, onTick) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      ...options,
    });

    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const timer = onTick ? setInterval(onTick, 100) : null;
    child.on("close", (status) => {
      if (timer) {
        clearInterval(timer);
      }

      resolve({ status, output });
    });
  });
}

function parseChildResult(output) {
  const line = output
    .split(/\r?\n/)
    .find((candidate) => candidate.startsWith(RESULT_PREFIX));

  return line ? JSON.parse(line.slice(RESULT_PREFIX.length)) : null;
}

function tail(text, lines = 25) {
  return text.split(/\r?\n/).slice(-lines).join("\n");
}

const FINGERPRINT_SQL = `
  SELECT md5(string_agg(item, '|' ORDER BY item)) AS fingerprint,
         count(*)::int AS items
  FROM (
    SELECT 'rel:' || c.relname || ':' || c.relkind::text || ':' || pg_get_userbyid(c.relowner)
           || ':' || coalesce(c.relacl::text, '') AS item
    FROM pg_class c WHERE c.relnamespace = 'cms'::regnamespace
    UNION ALL
    SELECT 'col:' || c.relname || '.' || a.attname || ':'
           || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    WHERE c.relnamespace = 'cms'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'con:' || conname || ':' || pg_get_constraintdef(oid)
    FROM pg_constraint WHERE connamespace = 'cms'::regnamespace
    UNION ALL
    SELECT 'type:' || typname || ':' || pg_get_userbyid(typowner)
    FROM pg_type WHERE typnamespace = 'cms'::regnamespace
  ) items`;

function sourceFiles(dir) {
  if (!existsSync(dir)) {
    return [];
  }

  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      return sourceFiles(full);
    }

    return /\.[cm]?[jt]sx?$/.test(entry.name) ? [full] : [];
  });
}

/**
 * Where the admin app mounts Payload's route handlers: the REST route under
 * `/web-studio/api`, nothing left at the old `/api` folder of the Payload
 * route group, and no Mission Control `/api` route that hands requests to
 * Payload's REST handlers.
 */
function payloadRouteFiles() {
  const app = path.join(adminAppDir, "app");

  const restRoute = path.join(
    app,
    "(payload)",
    "web-studio",
    "api",
    "[...slug]",
    "route.ts",
  );

  const missionControlApiOnPayload = sourceFiles(path.join(app, "api"))
    .filter((file) =>
      readFileSync(file, "utf-8").includes("@payloadcms/next/routes"),
    )
    .map((file) => path.relative(repoRoot, file));

  return {
    restRouteUnderWebStudio: existsSync(restRoute),
    oldPayloadApiFolder: existsSync(path.join(app, "(payload)", "api")),
    missionControlApiOnPayload,
  };
}

async function errorCode(run) {
  try {
    await run();

    return "succeeded";
  } catch (error) {
    return error?.code ?? "no-code";
  }
}

function forbidden(check) {
  return check?.ok === false && check.status === 403;
}

const QUALIFICATION_CONFIG_SOURCE = `import { postgresAdapter } from "@payloadcms/db-postgres";
import { lexicalEditor } from "@payloadcms/richtext-lexical";
import { buildConfig } from "payload";

import { Forms } from "../src/cms/collections/forms";
import { LibraryFolders } from "../src/cms/collections/library-folders";
import { LibraryPlacements } from "../src/cms/collections/library-placements";
import { Media } from "../src/cms/collections/media";
import { Navigation } from "../src/cms/collections/navigation";
import { PageOrders } from "../src/cms/collections/page-orders";
import { Pages } from "../src/cms/collections/pages";
import { PrincipalLinks } from "../src/cms/collections/principal-links";
import { SitePresentations } from "../src/cms/collections/site-presentations";
import {
  addTenantConstraints,
  configureFolderForeignKeyActions,
} from "../src/cms/tenancy/constraints";

import type { Block, CollectionConfig, Field } from "payload";

const variant = process.env.PAYLOAD_QUALIFICATION_VARIANT ?? "";

function heroFields(fields: Field[]): Field[] {
  if (variant === "block-add") {
    return [...fields, { name: "probeNote", type: "text" }];
  }
  if (variant === "block-rename") {
    return fields.map((field) =>
      "name" in field && field.name === "eyebrow"
        ? { ...field, name: "kicker" }
        : field,
    ) as Field[];
  }
  if (variant === "block-remove") {
    return fields.filter(
      (field) => !("name" in field && field.name === "subheading"),
    );
  }
  return fields;
}

function withVariant(pages: CollectionConfig): CollectionConfig {
  const fields = pages.fields.map((field) => {
    if (!("name" in field) || field.name !== "layout" || field.type !== "blocks") {
      return field;
    }
    return {
      ...field,
      blocks: (field.blocks as Block[]).map((block) =>
        block.slug === "hero" ? { ...block, fields: heroFields(block.fields) } : block,
      ),
    } as Field;
  });
  if (variant === "add-column") {
    fields.push({ name: "qualificationProbe", type: "text" });
  }
  return { ...pages, fields };
}

export default buildConfig({
  admin: { user: PrincipalLinks.slug },
  collections: [
    PrincipalLinks,
    SitePresentations,
    withVariant(Pages),
    Navigation,
    Forms,
    PageOrders,
    Media,
    LibraryFolders,
    LibraryPlacements,
  ],
  db: postgresAdapter({
    schemaName: "cms",
    idType: "uuid",
    allowIDOnCreate: true,
    blocksAsJSON: true,
    beforeSchemaInit: [configureFolderForeignKeyActions],
    afterSchemaInit: [addTenantConstraints],
    push: false,
    disableCreateDatabase: true,
    migrationDir: process.env.PAYLOAD_QUALIFICATION_MIGRATION_DIR,
    pool: { connectionString: process.env.PAYLOAD_DATABASE_URI ?? "" },
  }),
  editor: lexicalEditor(),
  graphQL: { disable: true },
  llmInstructions: false,
  secret: process.env.PAYLOAD_SECRET ?? "payload-qualification",
  routes: { admin: "/web-studio", api: "/web-studio/api" },
});
`;

function writeQualificationConfig() {
  const dir = mkdtempSync(path.join(adminAppDir, ".payload-qualification-"));
  const file = path.join(dir, "payload.config.ts");
  writeFileSync(file, QUALIFICATION_CONFIG_SOURCE);

  return { dir, file };
}

let qualificationConfig = null;

function runtimeMode(mode, env) {
  return runAsync(
    process.execPath,
    [
      path.join(cmsScriptsDir, "lib", "payload-qualification-runtime.mjs"),
      mode,
    ],
    {
      cwd: adminAppDir,
      env: childEnv({
        PAYLOAD_QUALIFICATION_CONFIG: qualificationConfig?.file ?? "",
        ...env,
      }),
    },
  ).then((run) => ({ run, result: parseChildResult(run.output) }));
}

function payloadCli(args, env) {
  const payloadEntry = createRequire(
    path.join(adminAppDir, "package.json"),
  ).resolve("payload");

  const payloadBin = path.join(
    path.dirname(path.dirname(payloadEntry)),
    "bin.js",
  );

  return runSync("payload", process.execPath, [payloadBin, ...args], {
    cwd: adminAppDir,
    env: childEnv({ PAYLOAD_CONFIG_PATH: qualificationConfig.file, ...env }),
  });
}

function copyMigrations() {
  const dir = mkdtempSync(path.join(qualificationConfig.dir, "migrations-"));
  cpSync(path.join(adminAppDir, "src", "migrations"), dir, { recursive: true });
  rmSync(path.join(dir, "index.ts"), { force: true });

  return dir;
}

function newMigrationFiles(dir, known) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".ts") && !known.has(name))
    .map((name) => path.join(dir, name));
}

async function constraintProblems(admin, expected) {
  const constraints = (
    await admin.query(
      "SELECT c.relname AS table, con.conname AS name, pg_get_constraintdef(con.oid) AS definition FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'cms'",
    )
  ).rows;

  const indexes = (
    await admin.query(
      "SELECT tablename AS table, indexname AS name, indexdef AS definition FROM pg_indexes WHERE schemaname = 'cms'",
    )
  ).rows;

  return expected.flatMap((want) => {
    const found = (want.kind === "unique index" ? indexes : constraints).find(
      (item) => item.name === want.name,
    );

    if (!found) {
      return [`missing ${want.name}`];
    }

    if (found.table !== want.table || found.definition !== want.definition) {
      return [`changed ${want.name}: ${found.definition}`];
    }

    return [];
  });
}

const POOLING_CHECK =
  "Pooling mode: eight concurrent editor autosaves and one same-page race through a transaction-mode pooler, each page keeping only its winning autosave as latest (plan 9.3)";

async function openClientsShareServer(url) {
  const clients = [0, 1].map(() => new Client({ connectionString: url }));
  const servers = clients.map(() => new Set());

  try {
    for (const client of clients) {
      await client.connect();
    }

    for (let round = 0; round < 10; round += 1) {
      for (const [index, client] of clients.entries()) {
        const { rows } = await client.query("SELECT pg_backend_pid() AS pid");
        servers[index].add(rows[0].pid);
      }
    }
  } finally {
    await Promise.allSettled(clients.map((client) => client.end()));
  }

  return !servers[0].isDisjointFrom(servers[1]);
}

async function readPoolingVersions(admin, { pages, race }) {
  const { rows } = await admin.query(
    `SELECT parent_id AS id, version_title AS title, latest, autosave
       FROM cms._pages_v WHERE parent_id = ANY($1)`,
    [[...pages, race].map(({ id }) => id)],
  );

  const verified = (page) => {
    const versions = rows.filter(({ id }) => id === page.id);
    const latest = versions.filter((row) => row.latest);

    return {
      ...page,
      versions: versions.length,
      latest: latest.length,
      stored: latest[0]?.title,
      autosave: latest[0]?.autosave,
    };
  };

  return { pages: pages.map(verified), race: verified(race) };
}

async function probePooler({ admin, runtimeLogin, database, poolerUrl }) {
  const plan = poolingPlan({
    poolerUrl,
    directUrl: adminServerUrl().toString(),
  });

  if (plan.kind === "skipped") {
    skip(POOLING_CHECK, plan.reason);

    return;
  }

  if (!isLoopbackDatabaseUrl(plan.url)) {
    record(POOLING_CHECK, false, {
      reason: "the pooler address is not on this machine",
    });

    return;
  }

  const pooled = new URL(plan.url);
  pooled.username ||= runtimeLogin.role;
  pooled.password = runtimeLogin.password;
  pooled.pathname = `/${database}`;

  const sharedServer = await openClientsShareServer(pooled.toString());

  const probe = await runtimeMode("pooling-probe", {
    NODE_ENV: "development",
    PAYLOAD_DATABASE_URI: pooled.toString(),
    PAYLOAD_DISABLE_SCHEMA_PUSH: "1",
    E2E_AUTH_BYPASS: "true",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "example-anon-key",
  });

  const outcome = probe.result
    ? { ...(await readPoolingVersions(admin, probe.result)), sharedServer }
    : null;

  record(POOLING_CHECK, judgePoolingProbe(outcome), {
    probe: outcome,
    reason: outcome ? JSON.stringify(outcome) : tail(probe.run.output, 30),
  });
}

async function poolingCheck({ admin, server, runtimeLogin, options }) {
  let pooler = null;

  try {
    if (options.transactionPooler) {
      pooler = await startTransactionPooler({ server, login: runtimeLogin });
      process.stdout.write(`${pooler.version} started in transaction mode\n`);
    }

    await probePooler({
      admin,
      runtimeLogin,
      database: options.database,
      poolerUrl: pooler?.url ?? process.env.PAYLOAD_QUALIFICATION_POOLER_URL,
    });
  } catch (error) {
    record(POOLING_CHECK, false, { reason: error.message });
  } finally {
    await pooler?.stop();
  }
}

async function baselineChecks({ admin, ownerUrl, runtimeUrl }) {
  const devEnv = {
    NODE_ENV: "development",
    PAYLOAD_DATABASE_URI: runtimeUrl,
    PAYLOAD_DISABLE_SCHEMA_PUSH: "1",
    E2E_AUTH_BYPASS: "true",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "example-anon-key",
  };

  const listed = await runtimeMode("constraints", devEnv);
  const expected = listed.result?.constraints ?? [];
  const afterBaseline = await constraintProblems(admin, expected);

  const known = new Set(
    readdirSync(path.join(adminAppDir, "src", "migrations")),
  );

  const addDir = copyMigrations();
  let afterAdd = ["not run"];
  let addSql = "";
  let addStatus = null;
  let applyStatus = null;
  let applyTail = null;

  try {
    const created = payloadCli(["migrate:create", "qualification_probe"], {
      PAYLOAD_DATABASE_URI: ownerUrl,
      PAYLOAD_QUALIFICATION_MIGRATION_DIR: addDir,
      PAYLOAD_QUALIFICATION_VARIANT: "add-column",
    });

    addStatus = created.status;
    const [file] = newMigrationFiles(addDir, known);

    if (file) {
      addSql = readFileSync(file, "utf-8");
      writeFileSync(
        file,
        addSql.replace(
          /import \{ MigrateUpArgs, MigrateDownArgs, sql \} from '@payloadcms\/db-postgres'/,
          "import { sql } from '@payloadcms/db-postgres'",
        ),
      );

      const applied = payloadCli(["migrate"], {
        PAYLOAD_DATABASE_URI: ownerUrl,
        PAYLOAD_QUALIFICATION_MIGRATION_DIR: addDir,
        PAYLOAD_QUALIFICATION_VARIANT: "add-column",
      });

      applyStatus = applied.status;
      applyTail = applied.status === 0 ? null : tail(applied.output, 20);
      afterAdd = await constraintProblems(admin, expected);
    }
  } finally {
    rmSync(addDir, { recursive: true, force: true });
    const owner = new Client({ connectionString: ownerUrl });
    await owner.connect();

    try {
      await owner.query(
        "ALTER TABLE cms.pages DROP COLUMN IF EXISTS qualification_probe; ALTER TABLE cms._pages_v DROP COLUMN IF EXISTS version_qualification_probe; DELETE FROM cms.payload_migrations WHERE name LIKE '%qualification_probe';",
      );
    } finally {
      await owner.end();
    }
  }

  const baseline = await runtimeMode("baseline", devEnv);
  const proof = baseline.result;

  const upStatements = (
    /export async function up[\s\S]*?sql`([\s\S]*?)`/.exec(addSql)?.[1] ?? ""
  )
    .split(";")
    .map((line) => line.trim())
    .filter(Boolean);

  record(
    "Hand-written constraints are in the catalog after the baseline and after a generated add-column migration; a cross-tenant Site is refused on create and on a later draft",
    expected.length > 0 &&
      afterBaseline.length === 0 &&
      addStatus === 0 &&
      applyStatus === 0 &&
      upStatements.length > 0 &&
      upStatements.every((line) =>
        /^ALTER TABLE .* ADD COLUMN "(?:version_)?qualification_probe" varchar$/.test(
          line,
        ),
      ) &&
      afterAdd.length === 0 &&
      JSON.stringify(proof?.crossTenantSite?.create) ===
        JSON.stringify(["site"]) &&
      JSON.stringify(proof?.crossTenantSite?.laterDraft) ===
        JSON.stringify(["site"]),
    {
      constraints: expected.length,
      afterBaseline,
      addStatus,
      applyStatus,
      applyTail,
      upStatements,
      afterAdd,
      crossTenantSite: proof?.crossTenantSite,
    },
  );
  record(
    "A media record created with a supplied ID and no upload: the service port keeps it, REST and the actor port are refused (403), and a page create discards its ID (plan 6.7)",
    judgeSuppliedMediaIds(proof?.suppliedMediaIds),
    proof?.suppliedMediaIds ?? { tail: tail(baseline.run.output, 30) },
  );
  record(
    "Supplied presentation IDs: the service port keeps one, and a REST create of a presentation is refused",
    proof?.suppliedPresentationIds?.servicePortKept === true &&
      proof?.suppliedPresentationIds?.restCreateStatus === 403,
    proof?.suppliedPresentationIds ?? { tail: tail(baseline.run.output, 30) },
  );

  const blocks = {};

  for (const variant of ["block-add", "block-rename", "block-remove"]) {
    const dir = copyMigrations();

    try {
      const created = payloadCli(
        ["migrate:create", "qualification_block", "--skip-empty"],
        {
          PAYLOAD_DATABASE_URI: ownerUrl,
          PAYLOAD_QUALIFICATION_MIGRATION_DIR: dir,
          PAYLOAD_QUALIFICATION_VARIANT: variant,
        },
      );

      const read = await runtimeMode("blocks-read", {
        ...devEnv,
        PAYLOAD_QUALIFICATION_VARIANT: variant,
        PAYLOAD_QUALIFICATION_PAGE_ID: proof?.jsonBlocks?.pageId ?? "",
      });

      blocks[variant] = {
        generatorStatus: created.status,
        generatedFiles: newMigrationFiles(dir, known).length,
        hero: read.result?.hero ?? null,
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const deleted = await runtimeMode("deleted-media-read", {
    ...devEnv,
    PAYLOAD_QUALIFICATION_PAGE_ID: proof?.jsonBlocks?.pageId ?? "",
    PAYLOAD_QUALIFICATION_MEDIA_ID: proof?.jsonBlocks?.mediaId ?? "",
    PAYLOAD_QUALIFICATION_TENANT_ID: proof?.jsonBlocks?.tenantId ?? "",
  });

  const mediaId = proof?.jsonBlocks?.mediaId;
  const depth0 = proof?.jsonBlocks?.depth0;
  const depth1 = proof?.jsonBlocks?.depth1;
  record(
    "JSON blocks: a media reference round-trips at depth 0 and 1; a block field added, renamed and removed reads the old data; the generated migration for each is empty; a deleted media ID reads back",
    Boolean(mediaId) &&
      depth0?.heroImage === mediaId &&
      depth0?.richTextNode === mediaId &&
      depth0?.contentNode === mediaId &&
      depth1?.heroImage?.id === mediaId &&
      depth1?.heroImage?.alt === "Qualification image" &&
      depth1?.richTextNode?.id === mediaId &&
      Object.values(blocks).every(
        (item) => item.generatorStatus === 0 && item.generatedFiles === 0,
      ) &&
      blocks["block-add"]?.hero?.probeNote === undefined &&
      blocks["block-add"]?.hero?.eyebrow === "Old eyebrow" &&
      blocks["block-rename"]?.hero?.eyebrow === "Old eyebrow" &&
      !blocks["block-rename"]?.hero?.kicker &&
      blocks["block-remove"]?.hero?.subheading === "Old subheading" &&
      deleted.result?.heroImage === mediaId &&
      deleted.result?.richTextNodeValue === null,
    { jsonBlocks: proof?.jsonBlocks, blocks, deleted: deleted.result },
  );
  record(
    "A REST write of _status: published is refused, the row stays draft, and no statement leaves schema cms",
    proof?.restStatusWrite?.status === 400 &&
      proof?.restStatusWrite?.rowStatus === "draft" &&
      proof?.restStatusWrite?.statements > 0 &&
      proof?.restStatusWrite?.outsideCms?.length === 0,
    proof?.restStatusWrite ?? { tail: tail(baseline.run.output, 30) },
  );
  const uuids = proof?.nonRfcUuids;
  record(
    "PostgreSQL UUIDs that are not RFC 4122 work: a seed login links twice and reads its row; a seed Site carries a page and a navigation item; not_equals excludes it; a locked media record survives a bulk delete (@payloadcms/drizzle patch, payloadcms/payload#16483)",
    JSON.stringify(uuids?.principalLinks) ===
      JSON.stringify([
        "11111111-1111-1111-1111-111111111111",
        "11111111-1111-1111-1111-111111111111",
      ]) &&
      uuids?.ownRow === "11111111-1111-1111-1111-111111111111" &&
      uuids?.seedSitePage === "saved" &&
      uuids?.seedSiteNavigation === "saved" &&
      uuids?.notEqualsExcludesSeedSite === true &&
      uuids?.lockedMediaKept === true,
    uuids ?? { tail: tail(baseline.run.output, 30) },
  );
}

async function runChecks(options) {
  const server = adminServerUrl();
  const maintenance = new Client({ connectionString: server.toString() });

  const ownerLogin = {
    role: "cms_owner",
    password: randomBytes(24).toString("hex"),
  };

  const runtimeLogin = {
    role: "cms_runtime",
    password: randomBytes(24).toString("hex"),
  };

  const adminUrl = databaseUrl(server, options.database);
  const ownerUrl = databaseUrl(server, options.database, ownerLogin);
  const runtimeUrl = databaseUrl(server, options.database, runtimeLogin);
  let admin;
  let rolesTouched = false;

  await maintenance.connect();

  try {
    await maintenance.query(
      `CREATE DATABASE "${options.database}" ${HOSTED_LIKE_CREATE_DATABASE}`,
    );
    process.stdout.write(`==> created ${options.database}\n`);

    // 1. Supabase migrations from empty.
    const supabase = runSync(
      "supabase migrations",
      process.execPath,
      [path.join(repoRoot, "scripts", "verify", "supabase-migrations.mjs")],
      { cwd: repoRoot, env: { ...process.env, DATABASE_URL: adminUrl } },
    );

    record(
      "Supabase migrations from empty, with catalog gates",
      supabase.status === 0,
      {
        tail: tail(supabase.output, 4),
      },
    );

    if (supabase.status !== 0) {
      return;
    }

    admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    rolesTouched = true;
    await admin.query(
      `ALTER ROLE cms_owner PASSWORD ${admin.escapeLiteral(ownerLogin.password)}`,
    );
    await admin.query(
      `ALTER ROLE cms_runtime PASSWORD ${admin.escapeLiteral(runtimeLogin.password)}`,
    );

    // 2. Payload migrations from empty, as the cms_owner login.
    let ownerConnectionsMax = 0;
    let sampling = false;

    const sample = async () => {
      // One sample at a time: the admin client runs one query at a time.
      if (sampling) {
        return;
      }

      sampling = true;

      try {
        const { rows } = await admin.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = 'cms_owner' AND datname = $1",
          [options.database],
        );

        ownerConnectionsMax = Math.max(ownerConnectionsMax, rows[0].n);
      } finally {
        sampling = false;
      }
    };

    const migrate = await runAsync(
      process.execPath,
      [path.join(cmsScriptsDir, "run-payload-command.mjs"), "migrate"],
      {
        cwd: repoRoot,
        env: childEnv({
          PAYLOAD_DATABASE_URI: runtimeUrl,
          PAYLOAD_MIGRATION_DATABASE_URI: ownerUrl,
        }),
      },
      () => {
        sample().catch(() => undefined);
      },
    );

    const migrationFiles = readdirSync(
      path.join(adminAppDir, "src", "migrations"),
    )
      .filter((name) => /^\d{8}_\d{6}_.+\.ts$/.test(name))
      .map((name) => name.replace(/\.ts$/, ""))
      .sort();

    const ledger = await admin
      .query("SELECT name, batch FROM cms.payload_migrations ORDER BY name")
      .catch(() => ({ rows: [] }));

    record(
      "Payload migrations from empty as cms_owner",
      migrate.status === 0 &&
        JSON.stringify(ledger.rows.map((row) => row.name)) ===
          JSON.stringify(migrationFiles),
      {
        exit: migrate.status,
        applied: ledger.rows,
        expected: migrationFiles,
        ownerConnectionsMax,
        tail: migrate.status === 0 ? undefined : tail(migrate.output),
      },
    );
    record(
      "cms_owner stayed within its connection limit while migrating",
      ownerConnectionsMax <= 2,
      {
        ownerConnectionsMax,
      },
    );

    const catalog = await admin.query(`
      SELECT n.nspname AS schema, c.relname AS name, 'table' AS kind
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p', 'f')
      UNION ALL
      SELECT n.nspname, t.typname, 'enum'
        FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
       WHERE t.typtype = 'e'
    `);

    const collisions = cmsNameCollisions(catalog.rows);

    record(
      "No CMS table or enum shares a name with a table or enum in another schema",
      collisions.length === 0 &&
        catalog.rows.some(({ schema }) => schema === "cms"),
      { collisions },
    );

    const status = runSync(
      "status",
      process.execPath,
      [path.join(cmsScriptsDir, "run-payload-command.mjs"), "migrate:status"],
      {
        cwd: repoRoot,
        env: childEnv({
          PAYLOAD_DATABASE_URI: runtimeUrl,
          PAYLOAD_MIGRATION_DATABASE_URI: ownerUrl,
        }),
      },
    );

    record("Payload migration status after migrating", status.status === 0, {
      tail: tail(status.output, migrationFiles.length + 6),
    });

    const ledgerKey = await admin
      .query(
        `SELECT
           (SELECT data_type FROM information_schema.columns
             WHERE table_schema = 'cms' AND table_name = 'payload_migrations'
               AND column_name = 'id') AS id_type,
           to_regclass('cms.payload_migrations_id_seq')::text AS sequence`,
      )
      .then(({ rows }) => ({
        idType: rows[0]?.id_type ?? null,
        sequence: rows[0]?.sequence ?? null,
      }))
      .catch((error) => ({ error: error.message }));

    record(
      "Payload's migration ledger is keyed by UUID and payload_migrations_id_seq is gone (2b Q3)",
      judgeLedgerKey(ledgerKey),
      ledgerKey,
    );

    // 3. Ownership and grants.
    const ownership = await admin.query(`
      WITH ordinary_tables AS (
        SELECT oid FROM pg_class WHERE relnamespace = 'cms'::regnamespace
          AND relkind IN ('r', 'p')
          AND oid NOT IN ('cms.payload_migrations'::regclass, 'cms.save_receipts'::regclass, 'cms.library_folder_audit'::regclass, 'cms.page_checkpoints'::regclass, 'cms.menu_checkpoints'::regclass, 'cms.publish_capacity_audit'::regclass)
      )
      SELECT
        (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'cms') AS schema_owner,
        (SELECT count(*)::int FROM pg_class WHERE relnamespace = 'cms'::regnamespace
           AND relowner <> 'cms_owner'::regrole) AS foreign_relations,
        (SELECT count(*)::int FROM pg_type WHERE typnamespace = 'cms'::regnamespace
           AND typowner <> 'cms_owner'::regrole) AS foreign_types,
        (SELECT count(*)::int FROM pg_class WHERE relnamespace = 'cms'::regnamespace
           AND relkind IN ('r', 'p')) AS tables,
        (SELECT count(*)::int FROM ordinary_tables) AS ordinary_tables,
        (SELECT count(*)::int FROM ordinary_tables
         WHERE has_table_privilege('cms_runtime', oid, 'SELECT')
           AND has_table_privilege('cms_runtime', oid, 'INSERT')
           AND has_table_privilege('cms_runtime', oid, 'UPDATE')
           AND has_table_privilege('cms_runtime', oid, 'DELETE')) AS runtime_rw_tables,
        (has_table_privilege('cms_runtime', 'cms.save_receipts', 'SELECT')
          AND has_table_privilege('cms_runtime', 'cms.save_receipts', 'INSERT')
          AND has_table_privilege('cms_runtime', 'cms.save_receipts', 'DELETE')
          AND NOT has_table_privilege('cms_runtime', 'cms.save_receipts', 'UPDATE')) AS receipt_grants,
        (has_table_privilege('cms_runtime', 'cms.library_folder_audit', 'SELECT')
          AND has_table_privilege('cms_runtime', 'cms.library_folder_audit', 'INSERT')
          AND NOT has_table_privilege('cms_runtime', 'cms.library_folder_audit', 'UPDATE')
          AND NOT has_table_privilege('cms_runtime', 'cms.library_folder_audit', 'DELETE')) AS folder_audit_grants,
        (has_table_privilege('cms_runtime', 'cms.page_checkpoints', 'SELECT')
          AND has_table_privilege('cms_runtime', 'cms.page_checkpoints', 'INSERT')
          AND NOT has_table_privilege('cms_runtime', 'cms.page_checkpoints', 'DELETE')
          AND NOT has_table_privilege('cms_runtime', 'cms.page_checkpoints', 'UPDATE')
          AND has_table_privilege('cms_runtime', 'cms.menu_checkpoints', 'SELECT')
          AND has_table_privilege('cms_runtime', 'cms.menu_checkpoints', 'INSERT')
          AND has_table_privilege('cms_runtime', 'cms.menu_checkpoints', 'DELETE')
          AND NOT has_table_privilege('cms_runtime', 'cms.menu_checkpoints', 'UPDATE')) AS checkpoint_grants,
        (has_table_privilege('cms_runtime', 'cms.publish_capacity_audit', 'INSERT')
          AND NOT has_table_privilege('cms_runtime', 'cms.publish_capacity_audit', 'SELECT, UPDATE, DELETE')) AS publish_capacity_grants,
        has_table_privilege('cms_runtime', 'cms.payload_migrations', 'SELECT') AS ledger_select,
        (has_table_privilege('cms_runtime', 'cms.payload_migrations', 'INSERT')
          OR has_table_privilege('cms_runtime', 'cms.payload_migrations', 'UPDATE')
          OR has_table_privilege('cms_runtime', 'cms.payload_migrations', 'DELETE')) AS ledger_write,
        (SELECT json_agg(json_build_object('role', r.rolname,
             'usage', has_schema_privilege(r.oid, 'cms', 'USAGE'),
             'create', has_schema_privilege(r.oid, 'cms', 'CREATE')) ORDER BY r.rolname)
           FROM pg_roles r
          WHERE r.rolname IN ('anon', 'authenticated', 'service_role')) AS api_roles,
        (SELECT count(*)::int FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
          WHERE c.relnamespace = 'cms'::regnamespace
            AND (a.grantee = 0 OR a.grantee IN ('anon'::regrole,
                 'authenticated'::regrole, 'service_role'::regrole))) AS api_object_grants,
        (SELECT count(*)::int FROM pg_class WHERE relnamespace = 'cms'::regnamespace
           AND relkind IN ('r', 'p')
           AND has_table_privilege('cms_runtime', oid, 'TRUNCATE, REFERENCES, TRIGGER')) AS runtime_extra_tables,
        has_schema_privilege('cms_runtime', 'cms', 'CREATE') AS runtime_create,
        has_database_privilege('cms_runtime', current_database(), 'CREATE') AS runtime_create_schema,
        has_database_privilege('cms_owner', current_database(), 'CREATE') AS owner_create_schema
    `);

    const own = ownership.rows[0];
    record(
      "cms_owner owns schema cms and every object in it",
      own.schema_owner === "cms_owner" &&
        own.foreign_relations === 0 &&
        own.foreign_types === 0,
      own,
    );
    record(
      "cms_runtime can only read the migration ledger and append publication evidence. It cannot update receipts, folder history or checkpoints, or delete page checkpoints directly.",
      own.ordinary_tables > 0 &&
        own.runtime_rw_tables === own.ordinary_tables &&
        own.receipt_grants &&
        own.folder_audit_grants &&
        own.checkpoint_grants &&
        own.publish_capacity_grants &&
        own.ledger_select &&
        !own.ledger_write &&
        own.runtime_extra_tables === 0 &&
        !own.runtime_create &&
        !own.runtime_create_schema &&
        !own.owner_create_schema,
      own,
    );
    record(
      "Schema cms is closed to anon, authenticated and service_role (plan 7.1)",
      own.api_roles?.length === 3 &&
        own.api_roles.every((role) => !role.usage && !role.create) &&
        own.api_object_grants === 0,
      { apiRoles: own.api_roles, apiObjectGrants: own.api_object_grants },
    );

    // 4. Confinement (plan section 13, "Payload confinement").
    const runtime = new Client({ connectionString: runtimeUrl });
    await runtime.connect();

    const confinement = {
      currentUser: (await runtime.query("SELECT current_user AS u")).rows[0].u,
      selectDonors: await errorCode(() =>
        runtime.query("SELECT 1 FROM public.donors LIMIT 1"),
      ),
      createTableCms: await errorCode(() =>
        runtime.query("CREATE TABLE cms.qualification_probe (id int)"),
      ),
      createTablePublic: await errorCode(() =>
        runtime.query("CREATE TABLE public.qualification_probe (id int)"),
      ),
      dropColumn: await errorCode(() =>
        runtime.query("ALTER TABLE cms.pages DROP COLUMN title"),
      ),
      readLedger: await errorCode(() =>
        runtime.query("SELECT count(*) FROM cms.payload_migrations"),
      ),
      forgeLedgerRow: await errorCode(() =>
        runtime.query(
          "INSERT INTO cms.payload_migrations (name, batch) VALUES ('forged', 99)",
        ),
      ),
      editLedger: await errorCode(() =>
        runtime.query("UPDATE cms.payload_migrations SET batch = batch"),
      ),
      clearLedger: await errorCode(() =>
        runtime.query("DELETE FROM cms.payload_migrations"),
      ),
    };

    await runtime.end();
    record(
      "As cms_runtime: the migration ledger reads, and inserting, updating or deleting a row in it fails",
      confinement.readLedger === "succeeded" &&
        ["forgeLedgerRow", "editLedger", "clearLedger"].every(
          (key) => confinement[key] === "42501",
        ),
      confinement,
    );
    record(
      "As cms_runtime: select from public.donors, create a table and drop a column all fail",
      confinement.currentUser === "cms_runtime" &&
        [
          "selectDonors",
          "createTableCms",
          "createTablePublic",
          "dropColumn",
        ].every((key) => confinement[key] === "42501"),
      confinement,
    );

    // 5 and 6. Start-up as cms_runtime with push off, then the Local API.
    const before = (await admin.query(FINGERPRINT_SQL)).rows[0];

    const startup = await runAsync(
      process.execPath,
      [
        path.join(cmsScriptsDir, "lib", "payload-qualification-runtime.mjs"),
        "startup",
      ],
      {
        cwd: adminAppDir,
        env: childEnv({
          NODE_ENV: "production",
          PAYLOAD_DATABASE_URI: runtimeUrl,
          PAYLOAD_DISABLE_SCHEMA_PUSH: "1",
          VERCEL_ENV: "production",
          VERCEL_TARGET_ENV: "production",
        }),
      },
    );

    const proof = parseChildResult(startup.output);
    const after = (await admin.query(FINGERPRINT_SQL)).rows[0];

    const devMarkers = (
      await admin.query(
        "SELECT count(*)::int AS n FROM cms.payload_migrations WHERE batch = -1",
      )
    ).rows[0].n;

    if (proof) {
      record(
        "Payload starts as cms_runtime with schema push off; its statement log has no schema change",
        // The sentinel shows the recorder sees the adapter's statements; the
        // pinned release may issue none at all while starting.
        proof.identity?.current_user === "cms_runtime" &&
          proof.identity.receipts &&
          proof.identity.checkpoints &&
          proof.sentinelRecorded &&
          proof.schemaChangesAtStartup.length === 0 &&
          proof.schemaChanges.length === 0 &&
          proof.ledger.writes.length === 0 &&
          before.fingerprint === after.fingerprint &&
          devMarkers === 0,
        {
          identity: proof.identity,
          startupStatementCount: proof.startupStatementCount,
          statementCount: proof.statementCount,
          sentinelRecorded: proof.sentinelRecorded,
          schemaChanges: proof.schemaChanges,
          ledgerStatements: proof.ledger.touching,
          ledgerWrites: proof.ledger.writes,
          catalogBefore: before,
          catalogAfter: after,
          devMarkers,
        },
      );
      const checks = proof.checks;
      record(
        "Local API enforces access by default (anonymous find, findByID, count, create refused; overrideAccess reads)",
        [
          "anonymousFind",
          "anonymousFindByID",
          "anonymousCount",
          "anonymousCreate",
        ].every((key) => forbidden(checks[key])) &&
          checks.overrideFind.ok &&
          checks.overrideFind.totalDocs === 1,
        checks,
      );
      record(
        "Version reads: anonymous refused; another tenant's staff see none; the tenant's staff see all",
        forbidden(checks.anonymousFindVersions) &&
          forbidden(checks.anonymousFindVersionByID) &&
          proof.versions.draftVersionId !== null &&
          checks.otherTenantStaffFindVersions.ok &&
          checks.otherTenantStaffFindVersions.totalDocs === 0 &&
          checks.sameTenantStaffFindVersions.ok &&
          checks.sameTenantStaffFindVersions.totalDocs === proof.versions.total,
        { versions: proof.versions, checks },
      );
      const routes = proof.restRoutes;
      const files = payloadRouteFiles();
      record(
        "Payload's REST routes answer under /web-studio/api and not under /api",
        routes?.configured === "/web-studio/api" &&
          [401, 403].includes(routes.underWebStudio.status) &&
          routes.underWebStudio.contentType?.includes("application/json") &&
          routes.underWebStudio.errors > 0 &&
          routes.underApi.status === 404 &&
          files.restRouteUnderWebStudio &&
          !files.oldPayloadApiFolder &&
          files.missionControlApiOnPayload.length === 0,
        { routes, files },
      );
    } else {
      record("Payload starts as cms_runtime with schema push off", false, {
        exit: startup.status,
        tail: tail(startup.output, 40),
      });
    }

    qualificationConfig = writeQualificationConfig();

    try {
      await baselineChecks({ admin, ownerUrl, runtimeUrl });
      await poolingCheck({ admin, server, runtimeLogin, options });
    } finally {
      rmSync(qualificationConfig.dir, { recursive: true, force: true });
      qualificationConfig = null;
    }

    // 7. Start-up with schema push left on, against a schema that differs.
    const owner = new Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query(
      `ALTER TABLE cms.${PUSH_PROBE_COLUMN.table} DROP COLUMN ${PUSH_PROBE_COLUMN.column}`,
    );
    await owner.end();
    const drifted = (await admin.query(FINGERPRINT_SQL)).rows[0];

    const push = await runAsync(
      process.execPath,
      [
        path.join(cmsScriptsDir, "lib", "payload-qualification-runtime.mjs"),
        "start",
      ],
      {
        cwd: adminAppDir,
        env: childEnv({
          NODE_ENV: "development",
          PAYLOAD_DATABASE_URI: runtimeUrl,
        }),
      },
    );

    const pushResult = parseChildResult(push.output);
    const afterPush = (await admin.query(FINGERPRINT_SQL)).rows[0];

    const pushMarkers = (
      await admin.query(
        "SELECT count(*)::int AS n FROM cms.payload_migrations WHERE batch = -1",
      )
    ).rows[0].n;

    record(
      "With schema push on, Payload as cms_runtime fails to start and changes nothing",
      ((pushResult !== null && !pushResult.started) ||
        (pushResult === null && push.status === 13)) &&
        drifted.fingerprint === afterPush.fingerprint &&
        pushMarkers === 0,
      {
        exit: push.status,
        result: pushResult,
        attemptedSchemaChanges: pushResult?.schemaChanges,
        catalogBefore: drifted,
        catalogAfter: afterPush,
        devMarkers: pushMarkers,
        tail: pushResult ? undefined : tail(push.output, 40),
      },
    );

    // 8. A missing database: Payload must not try to create it
    //    (disableCreateDatabase); as cms_runtime that would be a schema
    //    change attempted from a runtime.
    const absent = `${options.database}_absent`;

    const absentCount = async () =>
      (
        await maintenance.query(
          "SELECT count(*)::int AS n FROM pg_database WHERE datname = $1",
          [absent],
        )
      ).rows[0].n;

    const absentBefore = await absentCount();

    const missing = await runAsync(
      process.execPath,
      [
        path.join(cmsScriptsDir, "lib", "payload-qualification-runtime.mjs"),
        "start",
      ],
      {
        cwd: adminAppDir,
        env: childEnv({
          NODE_ENV: "production",
          PAYLOAD_DATABASE_URI: databaseUrl(server, absent, runtimeLogin),
          PAYLOAD_DISABLE_SCHEMA_PUSH: "1",
        }),
      },
    );

    const missingResult = parseChildResult(missing.output);

    const creationAttempted = [
      missing.output,
      ...(missingResult?.schemaChanges ?? []),
    ].some((text) =>
      /CREATE DATABASE|CREATE SCHEMA|Created database|failed to create/i.test(
        text,
      ),
    );

    record(
      "Against a missing database, Payload fails to start and does not try to create it",
      absentBefore === 0 &&
        missingResult !== null &&
        !missingResult.started &&
        !creationAttempted &&
        (await absentCount()) === 0,
      {
        exit: missing.status,
        result: missingResult,
        creationAttempted,
        tail: missingResult ? undefined : tail(missing.output, 40),
      },
    );
  } finally {
    if (rolesTouched) {
      await admin
        ?.query("ALTER ROLE cms_owner PASSWORD NULL")
        .catch(() => undefined);
      await admin
        ?.query("ALTER ROLE cms_runtime PASSWORD NULL")
        .catch(() => undefined);
    }

    await admin?.end().catch(() => undefined);

    if (!options.keep) {
      await maintenance
        .query(`DROP DATABASE IF EXISTS "${options.database}" WITH (FORCE)`)
        .catch((error) =>
          process.stderr.write(
            `warning: could not drop ${options.database}: ${error.message}\n`,
          ),
        );
    }

    await maintenance.end();
  }
}

/** Runs the qualification with the command-line arguments `argv`. */
export async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);

  await runChecks(options);

  if (options.report) {
    writeFileSync(
      options.report,
      `${JSON.stringify({ database: options.database, results }, null, 2)}\n`,
    );
  }

  const summary = summarizeQualification(results, {
    allowSkips: !options.transactionPooler,
  });

  process.stdout.write(`${payloadReviewMessage()}\n`);
  process.stdout.write(
    `\n${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped\n`,
  );
  process.exitCode = summary.exitCode;
}

if (invokedDirectly(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
