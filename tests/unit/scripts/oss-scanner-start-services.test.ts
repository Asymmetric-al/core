import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * Council round 1, A19 (record D-19). The OSS scanner's harness started
 * every app with `--hostname 127.0.0.1`. Mission Control and the missionary
 * workspace serve every signed-in page through their proxy's rewrite of the
 * tenant address, and the donor app rewrites a mistyped address on Core's
 * names to its not-found page (AL-2680); bound to a loopback IP literal, Next
 * sends that rewrite out of the server and the proxy answers 500. They bind
 * the loopback name, resolved IPv4 first, as `scripts/github/e2e-dev-server.sh`
 * does, so the harness still reaches them on 127.0.0.1.
 *
 * The script runs only as root inside the scanner image at /src, so this
 * reads its launch from the source rather than running it.
 */
const SCRIPT = readFileSync(".oss-scanner/start-services.sh", "utf-8");

describe("the OSS scanner's app servers", () => {
  it("bind Mission Control, the donor app and the missionary workspace by the loopback name, IPv4 first", () => {
    expect(SCRIPT).toMatch(
      /case "\$app" in admin\|donor\|missionary\) host=localhost ;; \*\) host=127\.0\.0\.1 ;; esac/,
    );
    expect(SCRIPT).toContain(
      `export NODE_OPTIONS="\${NODE_OPTIONS:+$NODE_OPTIONS }--dns-result-order=ipv4first"`,
    );
    expect(SCRIPT).toContain('--port "$3" --hostname "$4"');
    expect(SCRIPT).not.toContain("--hostname 127.0.0.1");
  });

  it("still probes every app on 127.0.0.1", () => {
    expect(SCRIPT).toContain('"http://127.0.0.1:$port/api/health"');
  });

  it("stays executable, as its README runs it directly", () => {
    expect(
      execFileSync(
        "git",
        ["ls-files", "-s", ".oss-scanner/start-services.sh"],
        {
          encoding: "utf-8",
        },
      ),
    ).toMatch(/^100755 /);
  });
});

const OFFLINE = readFileSync(".oss-scanner/test-offline.sh", "utf-8");

describe("offline scanner lifecycle", () => {
  it("invalidates the old ready marker when creating a missing database", () => {
    const create = SCRIPT.slice(SCRIPT.indexOf("if ! as_postgres psql"));
    expect(create).toMatch(
      /rm -f "\$state\/database-ready"\s+as_postgres createdb/,
    );
  });

  it("registers cleanup before the first app launch can fail", () => {
    const launch = OFFLINE.indexOf("bash .oss-scanner/start-services.sh apps");
    expect(launch).toBeGreaterThan(0);
    expect(OFFLINE.slice(0, launch)).toContain(
      "trap 'bash .oss-scanner/start-services.sh stop' EXIT",
    );
  });

  it("points every unit test filter at a real suite or directory", () => {
    const filters = OFFLINE.match(/tests\/unit\/[^\s]+/g) ?? [];
    expect(filters.length).toBeGreaterThan(0);
    expect(filters.filter((filter) => !existsSync(filter))).toEqual([]);
  });
});
