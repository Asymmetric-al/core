import { parseArgs } from "node:util";

import { inspectCutover } from "../../packages/api/src/domains/website-health.ts";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

export async function runCheckDomainCutover(args, deps) {
  const argv = args ?? process.argv.slice(2);

  const resolvedDeps = {
    inspectCutover,
    log: console.log,
    error: console.error,
    ...deps,
  };

  const { values } = parseArgs({
    args: argv,
    options: {
      host: { type: "string" },
      address: { type: "string" },
      "txt-sha256": { type: "string" },
    },
  });

  const { address, "txt-sha256": digest } = values;
  const host = values.host?.trim().toLowerCase().replace(/\.+$/, "");

  if (
    !host ||
    !address ||
    (digest !== undefined && !/^[a-f0-9]{64}$/.test(digest))
  ) {
    resolvedDeps.error(
      "Usage: bun scripts/ops/check-domain-cutover.mjs --host WEBSITE --address PUBLIC_IP [--txt-sha256 EXPECTED_DIGEST]",
    );

    return 2;
  }

  try {
    const report = await resolvedDeps.inspectCutover({
      host,
      address,
      control: digest ? { name: `_asym-verify.${host}`, digest } : undefined,
    });

    resolvedDeps.log(JSON.stringify(report, null, 2));

    return report.ok ? 0 : 1;
  } catch {
    resolvedDeps.error("Unable to check the proposed website and destination.");

    return 1;
  }
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = await runCheckDomainCutover();
}
