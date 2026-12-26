import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { selectStates } from "./catalogue-inventory.mjs";
import { prepareFixtureBundle } from "./fixture-preflight.mjs";
import { createModuleStates } from "./module-states.mjs";
import { createOptionalCrmStates } from "./workspace-catalogue-setups.mjs";
import { createStates } from "./workspace-states.mjs";

export function prepareRun() {
  const outDir = process.argv[2];
  const areas = process.argv[3] ?? "crm,contributions,studio";
  const onlyStates = process.argv[4];
  const base = process.env.CAPTURE_BASE_URL ?? "http://localhost:3030";
  if (!outDir) throw new Error("outDir required");
  const { bundle: fixtures, proof } = prepareFixtureBundle();
  const meta = fixtures.captureMeta;
  const optionalStates = onlyStates
    ?.split(",")
    .some((name) => name.trim() === "crm-fund-correction")
    ? createOptionalCrmStates(fixtures)
    : [];
  const states = selectStates(
    [...createStates(meta, fixtures), ...createModuleStates(), ...optionalStates],
    { areas, names: onlyStates },
  );
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    join(outDir, "fixture-proof.json"),
    JSON.stringify(proof, null, 2) + "\n",
  );
  return { outDir, base, fixtures, states };
}

export async function signIn(context, base) {
  const auth = await context.request.post(base + "/api/auth/demo-account", {
    data: { role: "admin" },
  });
  if (!auth.ok()) throw new Error(`demo auth failed: ${auth.status()}`);
  return Date.now();
}
