import { parseArgs } from "node:util";

import { Client } from "pg";

import { runLoad } from "./load";
import { planBudgets } from "./report";
import { isLoopbackDatabaseUrl } from "../../packages/env/src/database-url.mjs";

function positive(value: string, integer = false) {
  const number = Number(value);

  if (
    !Number.isFinite(number) ||
    number <= 0 ||
    (integer && !Number.isSafeInteger(number))
  ) {
    throw new Error("Invalid numeric option");
  }

  return number;
}

async function main() {
  const { values } = parseArgs({
    options: {
      origin: { type: "string" },
      visitors: { type: "string", default: "200" },
      "duration-seconds": { type: "string", default: "300" },
      "page-ms": { type: "string", default: String(planBudgets.pageMs) },
      "image-ms": { type: "string", default: String(planBudgets.imageMs) },
      "max-thumbnails": {
        type: "string",
        default: String(planBudgets.thumbnails),
      },
    },
  });

  const origin = new URL(values.origin ?? "");

  if (
    !["http:", "https:"].includes(origin.protocol) ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  ) {
    throw new Error("Expected a single HTTP origin");
  }

  const options = {
    origin: origin.origin,
    visitors: positive(values.visitors, true),
    durationSeconds: positive(values["duration-seconds"]),
    budgets: {
      pageMs: positive(values["page-ms"]),
      imageMs: positive(values["image-ms"]),
      thumbnails: positive(values["max-thumbnails"], true),
    },
  };

  const connectionString = process.env.PUBLIC_RELEASE_E2E_DB_URL;

  if (!connectionString) {
    throw new Error("Missing counter connection");
  }

  const db = new Client({
    connectionString,
    connectionTimeoutMillis: 15_000,
    query_timeout: 15_000,
  });

  await db.connect();

  try {
    if (!isLoopbackDatabaseUrl(connectionString)) {
      const marker = await db
        .query<{ kind: string }>("SELECT platform.environment_kind() AS kind")
        .catch(() => null);

      if (marker?.rows[0]?.kind !== "disposable") {
        console.log(
          JSON.stringify({
            passed: false,
            error: "Counter database must be loopback or marked disposable.",
          }),
        );
        process.exitCode = 1;

        return;
      }
    }

    const report = await runLoad(db, options);
    console.log(JSON.stringify(report));
    process.exitCode = report.passed ? 0 : 1;
  } finally {
    await db.end();
  }
}

main().catch(() => {
  console.log(
    JSON.stringify({
      passed: false,
      error:
        "Check the load arguments, fixture, and admission counter connection.",
    }),
  );
  process.exitCode = 1;
});
