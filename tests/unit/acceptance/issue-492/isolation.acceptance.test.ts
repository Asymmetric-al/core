/** #492 done criteria 13, 14, 15 (static parts): not wired, names never authorize, no tables (spec r1). Owned by Acceptance. */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { CAP_DIR, MODULES, loadRegistry, read } from "./harness";

const git = (cmd: string) =>
  spawnSync("git", cmd.split(" "), { encoding: "utf-8", maxBuffer: 1 << 28 })
    .stdout.split("\n")
    .filter(Boolean);

const SPEC =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm;

function specifiers(file: string) {
  return [...read(file).matchAll(SPEC)].map(([, specifier]) => {
    if (specifier === undefined) {
      throw new TypeError(`Missing module specifier in ${file}`);
    }

    return specifier;
  });
}

const ORACLE =
  /^(?:packages|apps)\/[^/]+\/tests\/oracles\/(?:[^/]+\/)*[^/]+\.oracle\.ts$/;

const ORACLE_SPECIFIER = /\.oracle(?:\.[cm]?[jt]sx?)?$/;

describe("#492 criterion 13: wired only through the auth context (amended by AL-2675 and AL-2973)", () => {
  it("criterion 13: outside packages/auth/capabilities, shipped code imports it only from packages/auth/context.ts, its behavior oracle is the one test file that does, and nothing imports an oracle", () => {
    expect(existsSync(CAP_DIR), `${CAP_DIR} must exist`).toBe(true);

    const sources = git("ls-files -co --exclude-standard packages apps").filter(
      (f) => /\.(m|c)?[jt]sx?$/.test(f),
    );

    const files = sources.filter((f) => !f.startsWith(`${CAP_DIR}/`));
    expect(files.length).toBeGreaterThan(100);

    const wired = files.filter((f) =>
      specifiers(f).some((s) =>
        s.startsWith(".")
          ? `${path.posix.normalize(path.posix.join(path.posix.dirname(f), s))}/`.startsWith(
              `${CAP_DIR}/`,
            )
          : /^@asym\/auth\/capabilities(\/|$)/.test(s),
      ),
    );

    // AL-2675 (WP2a) wires the registry behind getAuthContext:
    // contextCapabilities judges the request's one assignment.
    expect(
      wired.filter((f) => !ORACLE.test(f)),
      "every importer that is not an oracle file is shipped wiring, and the auth context is the only one",
    ).toEqual(["packages/auth/context.ts"]);
    expect(
      wired.filter((f) => ORACLE.test(f)),
      "AL-2973: an oracle file is a test that drives the resolver; each one that imports the registry is named here",
    ).toEqual(["packages/auth/tests/oracles/capability-grants.oracle.ts"]);
    expect(
      sources.filter((f) =>
        specifiers(f).some((s) => ORACLE_SPECIFIER.test(s)),
      ),
      "AL-2973: no file under packages or apps imports an oracle file, so an oracle opens no route from shipped code to the registry",
    ).toEqual([]);
  });
});

describe("#492 criterion 14: names never authorize", () => {
  const BANNED = [
    /\brole\s*[!=]==|[!=]==\s*[\w.?]*\brole\b/,
    /\.profileRole\b/,
    /\b(hasRole|hasAnyRole|canAccessDashboard)\s*\(/,
  ];

  it.each(MODULES)(
    "criterion 14: %s.ts has no name-based authorization",
    (m) => {
      const file = `${CAP_DIR}/${m}.ts`;
      expect(existsSync(file), file).toBe(true);

      for (const re of BANNED) {
        expect(read(file), file).not.toMatch(re);
      }
    },
  );
});

describe("#492 criterion 15: no capability tables", () => {
  it("criterion 15: the registry is code; the table names appear only in docs (D-18, AL-2678 WP5 rest: the missionary's partners.add makes 29; AL-2681, the Eve human commands: eve.manage makes 30; AL-2681 retires contributions.retry_crm_post with Twenty CRM: 29; AL-1041 adds two accounting capabilities: 31; AL-1052 adds accounting.confirm_policy: 32; AL-2147 adds workspace_guide.manage: 33; AL-1134 adds field_accounts.view: 34; AL-2548 adds the seven Data Tools keys: 41; AL-1136 adds the two support assignment capabilities: 43; AL-2145 adds workspace_resources.manage: 44; AL-3702 adds the two capabilities for closed periods: 46; AL-1063 adds accounting.release: 47; AL-1137 adds field_accounts.manage_people and field_accounts.view_own: 49; AL-1184 adds the five expense capabilities and AL-1161 adds publication: 55; AL-1806 adds system_messages.reply.manage: 56; AL-1184 adds expenses.submit_own: 57; AL-1212 adds expenses.reimburse: 58)", async () => {
    const { CAPABILITY_REGISTRY } = await loadRegistry();
    // 18 at #492; AL-2675 adds the ten capabilities of plan 5.4.
    expect(Object.keys(CAPABILITY_REGISTRY)).toHaveLength(61);
    const tables = "permission_capabilities|role_capability_grants";
    const self = ":!tests/unit/acceptance/issue-492/**";
    const hits = git(`grep --untracked -lE ${tables} -- . :!docs/** ${self}`);
    expect(hits).toEqual([]);
  });
});
