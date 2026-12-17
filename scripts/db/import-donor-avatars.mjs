import { pathToFileURL } from "node:url";

import { createDatabaseClient } from "../lib/database-client.mts";

import {
  assertMatchingDonorAvatarTarget,
  runLegacyDonorAvatarBackfill,
} from "../../packages/api/src/storage/donor-avatar-backfill.ts";

export { assertMatchingDonorAvatarTarget } from "../../packages/api/src/storage/donor-avatar-backfill.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DIGITS_RE = /^\d+$/;

export const USAGE = [
  "Usage: bun scripts/db/import-donor-avatars.mjs [options]",
  "",
  "Safe-by-default donor avatar backfill (dry-run unless --apply or --write is passed).",
  "",
  "Options:",
  "  --help, -h                     Show this usage message and exit",
  "  --dry-run                      Scan and verify without writing (default)",
  "  --apply, --write               Execute custody writes (requires --tenant-id or --all-tenants)",
  "  --tenant-id <uuid>             Limit scan/write to one tenant UUID",
  "  --all-tenants                  Explicitly allow multi-tenant --apply / --write",
  "  --limit <1..500>               Page size (strict positive integer, default 100)",
  "  --origin <url>                 Legacy Storage origin (must match Supabase client project)",
  "  --expected-project-ref <ref>   Require hosted Supabase project ref to match <ref>",
].join("\n");

export function parseImportArgs(argv) {
  const options = {
    help: false,
    tenantId: undefined,
    allTenants: false,
    limit: 100,
    dryRun: true,
    origin: undefined,
    expectedProjectRef: undefined,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--apply" || arg === "--write") {
      options.dryRun = false;
    } else if (arg === "--all-tenants") {
      options.allTenants = true;
    } else if (arg === "--tenant-id") {
      const val = argv[++i];

      if (!val || !UUID_RE.test(val)) {
        throw new Error("Invalid --tenant-id (expected UUID)");
      }

      options.tenantId = val;
    } else if (arg === "--limit") {
      const raw = argv[++i];

      if (!raw || !DIGITS_RE.test(raw)) {
        throw new Error("Invalid --limit (expected integer 1..500)");
      }

      const parsed = Number.parseInt(raw, 10);

      if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 500) {
        throw new Error("Invalid --limit (expected integer 1..500)");
      }

      options.limit = parsed;
    } else if (arg === "--origin") {
      const val = argv[++i];

      if (!val) {
        throw new Error("Missing value for --origin");
      }

      options.origin = val;
    } else if (arg === "--expected-project-ref") {
      const val = argv[++i]?.trim();

      if (!val) {
        throw new Error("Missing value for --expected-project-ref");
      }

      options.expectedProjectRef = val;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (options.help) {
    return options;
  }

  if (options.tenantId && options.allTenants) {
    throw new Error("Use either --tenant-id or --all-tenants, not both");
  }

  if (!options.dryRun && !options.tenantId && !options.allTenants) {
    throw new Error(
      "Write mode (--apply / --write) requires either --tenant-id <uuid> or --all-tenants",
    );
  }

  return options;
}

export async function runDonorAvatarImport({
  backfill,
  tenantId,
  limit = 100,
  dryRun = true,
  origin,
}) {
  const totals = {
    pages: 0,
    scanned: 0,
    migrated: 0,
    skippedAlreadyCustody: 0,
    skippedUnownedOrInvalid: 0,
    skippedChanged: 0,
    failed: 0,
  };

  let afterId;

  for (;;) {
    const summary = await backfill({
      tenantId,
      origin,
      limit,
      afterId,
      dryRun,
    });

    totals.pages += 1;
    totals.scanned += summary.scanned;
    totals.migrated += summary.migrated;
    totals.skippedAlreadyCustody += summary.skippedAlreadyCustody;
    totals.skippedUnownedOrInvalid += summary.skippedUnownedOrInvalid;
    totals.skippedChanged += summary.skippedChanged;
    totals.failed += summary.failed;

    if (!summary.nextAfterId) {
      break;
    }

    afterId = summary.nextAfterId;
  }

  return totals;
}

async function main() {
  const options = parseImportArgs(process.argv.slice(2));

  if (options.help) {
    console.log(USAGE);

    return;
  }

  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ||
    process.env.SUPABASE_URL?.trim();

  const apiKey = process.env.DONOR_AVATAR_IMPORT_API_KEY?.trim();

  if (!supabaseUrl) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL");
  }

  if (!apiKey) {
    throw new Error("Missing DONOR_AVATAR_IMPORT_API_KEY");
  }

  const { storageOrigin } = assertMatchingDonorAvatarTarget({
    supabaseUrl,
    origin: options.origin,
    expectedProjectRef: options.expectedProjectRef,
  });

  const client = createDatabaseClient(supabaseUrl, apiKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  const totals = await runDonorAvatarImport({
    backfill: (opts) => runLegacyDonorAvatarBackfill(client, opts),
    tenantId: options.tenantId,
    limit: options.limit,
    dryRun: options.dryRun,
    origin: storageOrigin,
  });

  console.log(JSON.stringify(totals));

  if (totals.failed > 0) {
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    await main();
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Donor avatar import failed.",
    );
    process.exitCode = 1;
  }
}
