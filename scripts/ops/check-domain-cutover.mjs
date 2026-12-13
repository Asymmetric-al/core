import { parseArgs } from "node:util";

import { inspectCutover } from "../../packages/api/src/domains/website-health.ts";

const { values } = parseArgs({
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
  console.error(
    "Usage: bun scripts/ops/check-domain-cutover.mjs --host WEBSITE --address PUBLIC_IP [--txt-sha256 EXPECTED_DIGEST]",
  );
  process.exitCode = 2;
} else {
  try {
    const report = await inspectCutover({
      host,
      address,
      control: digest ? { name: "_asym-verify." + host, digest } : undefined,
    });

    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.ok ? 0 : 1;
  } catch {
    console.error("Unable to check the proposed website and destination.");
    process.exitCode = 1;
  }
}
