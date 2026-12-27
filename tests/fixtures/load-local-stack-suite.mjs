import { spawnSync } from "node:child_process";
import {
  authMailEnvFromStatus,
  statusArguments,
} from "../../scripts/e2e/run-auth-mail.mjs";
import { suiteEnvironment } from "./local-stack-suite-environment.mjs";

const status = spawnSync(
  process.execPath,
  ["scripts/supabase-cli.mjs", ...statusArguments()],
  { encoding: "utf-8" },
);

if (status.status !== 0) {
  throw new Error("Could not read the local Supabase stack status");
}

const profile = process.env.ASYM_LOCAL_STACK_SUITE_PROFILE;

Object.assign(
  process.env,
  suiteEnvironment(
    profile,
    authMailEnvFromStatus(status.stdout, {
      publishableKey: profile === "identity",
      storageKeys: profile === "storedFiles",
    }),
  ),
);
