import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf-8");

describe("commit metadata is not a development gate", () => {
  it("keeps formatting and substantive CI while accepting mixed unsigned history", () => {
    const ci = read(".github/workflows/ci.yml");
    const preflight = read("scripts/verify/ci-preflight.mjs");
    const release = read("scripts/release/production.mjs");
    const scripts = read("package.json");

    for (const source of [ci, preflight, release, scripts]) {
      expect(source).not.toContain("verify:git-attribution");
    }

    expect(ci).toContain("bun run format:check");
    expect(ci.replaceAll(/\s+/g, " ")).toContain(
      "needs: [ compilation-plan, format, integrity, lint, typecheck, build, affected-tests, affected-database, affected-cms, test-unit, acceptance-tests, ]",
    );

    const format = ci.slice(
      ci.indexOf("  format:"),
      ci.indexOf("  integrity:"),
    );

    expect(format).toContain("bun run format:check");
    expect(format).not.toMatch(
      /bun run (skills:verify|openspec:validate|verify:phase25-spec)/u,
    );

    for (const gate of ["lint", "typecheck", "build", "test:unit"]) {
      expect(preflight).toContain(`script: "${gate}"`);
    }

    expect(existsSync("scripts/verify/git-attribution.mjs")).toBe(false);
    expect(existsSync("scripts/git/trusted-identities.mjs")).toBe(false);
    expect(release).toContain(
      "assertReleaseSourceIsOnDevelop(args.remote, commit)",
    );
    const releaseSource = read(".github/workflows/release-source.yml");
    expect(releaseSource).toContain("pull_request_target:");
    expect(releaseSource).toContain("contents: read");
    expect(releaseSource).toContain(`compare/\${CORE_PR_HEAD_SHA}...develop`);
    expect(releaseSource).not.toContain("actions/checkout");
  });

  it("runs normal CI for automation PRs against any internal base branch", () => {
    for (const workflow of [
      ".github/workflows/ci.yml",
      ".github/workflows/ci-integration.yml",
    ]) {
      expect(read(workflow)).toMatch(/ {2}pull_request:\n {2}push:/u);
    }

    // The reusable reporter inherits the always-on CI event and runs its own scan.
    expect(read(".github/workflows/shadscan.yml")).toContain("workflow_call:");
    expect(read(".github/workflows/shadscan.yml")).toContain(
      "bun run shadscan:audit",
    );
    expect(read(".github/workflows/ci.yml")).toContain(
      "uses: ./.github/workflows/shadscan.yml",
    );
  });
});
