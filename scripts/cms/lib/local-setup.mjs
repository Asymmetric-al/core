import fs from "node:fs";

import { printEnvRepairSummary, writeLocalEnv } from "./env.mjs";
import { adminMediaDir, repoRoot } from "./paths.mjs";
import { runCommand } from "./process.mjs";
import {
  assertLocalPrerequisites,
  ensureSupabaseRunning,
} from "./supabase.mjs";

export function runLocalSetup(prepareDatabase) {
  try {
    const forceEnv =
      process.argv.includes("--force-env") ||
      process.env.CMS_LOCAL_ENV_FORCE === "1";

    assertLocalPrerequisites();
    const statusEnv = ensureSupabaseRunning();
    const envResult = writeLocalEnv({ force: forceEnv, statusEnv });
    printEnvRepairSummary(envResult);

    runCommand(
      "link root .env.local into app workspaces",
      "bun",
      ["run", "env:link-apps"],
      { cwd: repoRoot },
    );

    fs.mkdirSync(adminMediaDir, { recursive: true });
    process.stdout.write(`[ok] media directory ready: ${adminMediaDir}\n`);

    prepareDatabase();
    runCommand("run Payload migrations", "bun", ["run", "cms:migrate"], {
      cwd: repoRoot,
    });
    runCommand("generate Payload import map", "bun", ["run", "cms:importmap"], {
      cwd: repoRoot,
    });
    runCommand("seed local CMS content", "bun", ["run", "cms:local:seed"], {
      cwd: repoRoot,
    });
    runCommand("verify local CMS setup", "bun", ["run", "cms:local:verify"], {
      cwd: repoRoot,
    });
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
