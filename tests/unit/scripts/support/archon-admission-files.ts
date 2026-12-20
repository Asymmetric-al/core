import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export function writeAdmissionFiles(
  config: { root: string },
  workflow: string,
  input: { scope: { revision: string } },
) {
  const releaseDir = path.join(config.root, "control", ".archon");
  const runDir = path.join(config.root, "runs", workflow);
  const configFile = path.join(config.root, "config.json");

  mkdirSync(releaseDir, { recursive: true });
  mkdirSync(runDir, { recursive: true });
  writeFileSync(configFile, JSON.stringify(config));
  writeFileSync(
    path.join(releaseDir, "core-factory-release.json"),
    JSON.stringify({ policyRevision: "c".repeat(64) }),
  );
  writeFileSync(
    path.join(runDir, "eligibility.json"),
    JSON.stringify({
      frontier: ["#12"],
      scopeRevision: input.scope.revision,
      scopeDocumentRevision: 1,
      input,
    }),
  );

  return { configFile, admissionFile: path.join(runDir, "admission.json") };
}
