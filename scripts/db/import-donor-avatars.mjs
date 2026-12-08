import { pathToFileURL } from "node:url";

export function parseImportArgs(argv) {
  const options = {
    tenantId: undefined,
    limit: 100,
    dryRun: false,
    origin: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--tenant-id" && argv[i + 1]) {
      options.tenantId = argv[++i];
    } else if (arg === "--limit" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 500) {
        throw new Error("Invalid --limit (expected integer 1..500)");
      }
      options.limit = parsed;
    } else if (arg === "--origin" && argv[i + 1]) {
      options.origin = argv[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

export async function runDonorAvatarImport({
  backfill,
  tenantId,
  limit = 100,
  dryRun = false,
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
  const mod = await import("../../packages/api/src/storage/media-store.ts");
  const totals = await runDonorAvatarImport({
    backfill: mod.backfillLegacyDonorAvatars,
    ...options,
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
  main().catch((error) => {
    console.error(
      error instanceof Error ? error.message : "Donor avatar import failed.",
    );
    process.exitCode = 1;
  });
}
