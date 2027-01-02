import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";

import { nodeOption } from "../../setup/unit-network-children.mjs";
import { runJobSteps } from "../helpers/step-outcomes";
import { isObject, isString } from "../helpers/workflow-values";
import { loadWorkflowJobs } from "../helpers/workflow-yaml";

const SCRIPT = path.join("scripts", "github", "e2e-dev-server.sh");

function runScript(
  args: string[],
  env: Record<string, string | undefined> = {},
) {
  return spawnSync("bash", [SCRIPT, ...args], {
    encoding: "utf-8",
    env: { ...process.env, ...env },
  });
}

describe("e2e-dev-server.sh", () => {
  it("stays executable, as it was before WP7 4d", () => {
    expect(
      spawnSync("git", ["ls-files", "-s", "scripts/github/e2e-dev-server.sh"], {
        encoding: "utf-8",
      }).stdout,
    ).toMatch(/^100755 /);
  });

  it("does not inject per-app Node heap caps (runners sized for default dev memory)", () => {
    const source = readFileSync(SCRIPT, "utf-8");
    expect(source).not.toContain("--max-old-space-size");
    expect(source).toContain("log_runner_snapshot");
  });

  it("skips hermetic Supabase enforcement when ASYM_E2E_REQUIRE_HERMETIC_SUPABASE is unset", () => {
    const result = runScript(["donor", "check-dev-supabase"], {
      NEXT_PUBLIC_SUPABASE_URL: "https://real-project.supabase.co",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
    });

    expect(result.status).toBe(0);
  });

  it("refuses dev start when hermetic enforcement is on and Supabase URL is a non-hermetic remote host", () => {
    const result = runScript(["donor", "start", "3005"], {
      ASYM_E2E_REQUIRE_HERMETIC_SUPABASE: "1",
      NEXT_PUBLIC_SUPABASE_URL: "https://real-project.supabase.co",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
    });

    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain(
      "Refusing to start E2E dev server",
    );
  });

  it("allows check when Supabase URL is the hermetic placeholder", () => {
    const result = runScript(["donor", "check-dev-supabase"], {
      ASYM_E2E_REQUIRE_HERMETIC_SUPABASE: "1",
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    });

    expect(result.status).toBe(0);
  });

  it("allows check when Supabase URL uses loopback", () => {
    const result = runScript(["donor", "check-dev-supabase"], {
      ASYM_E2E_REQUIRE_HERMETIC_SUPABASE: "1",
      NEXT_PUBLIC_SUPABASE_URL: "http://localhost:54321",
    });

    expect(result.status).toBe(0);
  });

  it("allows check when Supabase URL uses bracketed IPv6 loopback", () => {
    const result = runScript(["donor", "check-dev-supabase"], {
      ASYM_E2E_REQUIRE_HERMETIC_SUPABASE: "1",
      NEXT_PUBLIC_SUPABASE_URL: "http://[::1]:54321",
    });

    expect(result.status).toBe(0);
  });

  it("refuses check when Supabase URL is unset under hermetic enforcement", () => {
    const result = runScript(["donor", "check-dev-supabase"], {
      ASYM_E2E_REQUIRE_HERMETIC_SUPABASE: "1",
      NEXT_PUBLIC_SUPABASE_URL: "",
    });

    expect(result.status).not.toBe(0);
  });

  it.each([
    ["https://example.supabase.co.evil.com"],
    ["https://evil.com/example.supabase.co"],
    ["https://user@example.supabase.co"],
    ["http://127.0.0.1.evil.com"],
    ["https://localhost:pass@evil.com"],
    ["not-a-valid-url"],
    ["https://localhost:x@real-project.supabase.co"],
    ["https://example.supabase.co:443@evil.example"],
  ])(
    "rejects bypass Supabase URL %s when hermetic enforcement is on",
    (url) => {
      const result = runScript(["donor", "check-dev-supabase"], {
        ASYM_E2E_REQUIRE_HERMETIC_SUPABASE: "1",
        NEXT_PUBLIC_SUPABASE_URL: url,
      });

      expect(result.status).not.toBe(0);
    },
  );

  describe("the address each app is served on", () => {
    /**
     * Starts the script with a `setsid` stub first on PATH, which records the
     * command it was given and the NODE_OPTIONS it inherited instead of
     * starting a dev server.
     */
    function launchRecord(
      app: string,
      args: string[],
      env: Record<string, string | undefined> = {},
    ) {
      const dir = mkdtempSync(path.join(tmpdir(), "e2e-dev-server-launch-"));

      try {
        const record = path.join(dir, "launch.txt");
        const bin = path.join(dir, "bin");
        spawnSync("mkdir", [bin]);
        writeFileSync(
          path.join(bin, "setsid"),
          `#!/usr/bin/env bash\nprintf 'NODE_OPTIONS=%s\\n%s\\nEVE_BASE_URL=%s\\n' "$NODE_OPTIONS" "$*" "\${EVE_BASE_URL-<unset>}" > "${record}.part"\nmv "${record}.part" "${record}"\n`,
          { mode: 0o755 },
        );

        const result = runScript([app, "start", ...args], {
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          RUNNER_TEMP: dir,
          NODE_OPTIONS: "--max-http-header-size=16384",
          ASYM_E2E_REQUIRE_HERMETIC_SUPABASE: "",
          EVE_BASE_URL: undefined,
          ...env,
        });

        expect(result.status, result.stderr).toBe(0);
        // The stub runs in the background; wait for its record (generously:
        // the script first snapshots the process table, which is slow under load).
        const deadline = Date.now() + 30_000;

        while (!existsSync(record) && Date.now() < deadline) {
          spawnSync("sleep", ["0.05"]);
        }

        const [nodeOptions, command, eveBaseUrl] = readFileSync(
          record,
          "utf-8",
        ).split("\n");

        return {
          nodeOptions: nodeOptions ?? "",
          command: command ?? "",
          eveBaseUrl: eveBaseUrl ?? "",
        };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    it.each([
      ["admin", "3030"],
      ["donor", "3005"],
      ["missionary", "4000"],
    ])(
      "binds %s, whose proxy rewrites to its own origin (the tenant address; the donor's not-found page), by the loopback name resolved to IPv4 first (record D-19)",
      (app, port) => {
        // Bound to a loopback IP literal, Next compares the proxy's rewrite,
        // which it has normalized to localhost, with the literal and sends
        // the rewrite out of the server; the proxy then answers 500.
        const { nodeOptions, command } = launchRecord(app, [port]);
        expect(command).toContain(`--port ${port} --hostname localhost`);
        expect(command).not.toContain("127.0.0.1");
        // IPv4 first, so it still answers on 127.0.0.1 where the workflow's
        // probes and Playwright reach it; the inherited options stay.
        expect(nodeOptions).toBe(
          `NODE_OPTIONS=${nodeOption} --max-http-header-size=16384 --dns-result-order=ipv4first`,
        );
      },
      60_000,
    );

    it("leaves an address that is not loopback as given", () => {
      const { nodeOptions, command } = launchRecord("admin", [
        "3030",
        "0.0.0.0",
      ]);

      expect(command).toContain("--port 3030 --hostname 0.0.0.0");
      expect(nodeOptions).toBe(
        `NODE_OPTIONS=${nodeOption} --max-http-header-size=16384`,
      );
    }, 60_000);

    // Council round 1, A4. Next normalizes every loopback IP literal in the
    // proxy's rewrite to localhost (`next/dist/server/web/next-url.js`), so a
    // server bound to any of them sends the rewrite out and the proxy answers
    // 500. Only 127.0.0.1 can be served from `localhost`: resolving it IPv6
    // first does not reach ::1 where `localhost` has no IPv6 address (Ubuntu's
    // default /etc/hosts), so the script refuses the others by name.
    it.each([
      ["admin", "3030", "::1"],
      ["admin", "3030", "[::1]"],
      ["admin", "3030", "0:0:0:0:0:0:0:1"],
      ["admin", "3030", "127.0.0.2"],
      ["donor", "3005", "::1"],
      ["donor", "3005", "127.0.0.2"],
      ["missionary", "4000", "::1"],
      ["missionary", "4000", "127.1.2.3"],
    ])(
      "refuses to bind %s (port %s) to the loopback literal %s, with the reason (record D-19)",
      (app, port, host) => {
        const dir = mkdtempSync(path.join(tmpdir(), "e2e-dev-server-refuse-"));

        try {
          const record = path.join(dir, "launch.txt");
          const bin = path.join(dir, "bin");
          spawnSync("mkdir", [bin]);
          writeFileSync(
            path.join(bin, "setsid"),
            `#!/usr/bin/env bash\necho started > "${record}"\n`,
            { mode: 0o755 },
          );

          const result = runScript([app, "start", port, host], {
            PATH: `${bin}:${process.env.PATH ?? ""}`,
            RUNNER_TEMP: dir,
            ASYM_E2E_REQUIRE_HERMETIC_SUPABASE: "",
          });

          expect(result.status).not.toBe(0);
          expect(result.stderr).toContain(
            `Refusing to start ${app} on ${host}`,
          );
          expect(result.stderr).toContain("record D-19");
          expect(result.stderr).toContain("use 127.0.0.1 or localhost");
          spawnSync("sleep", ["0.5"]);
          expect(existsSync(record)).toBe(false);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
      60_000,
    );

    it("starts Mission Control with the assistant pointed at a closed port, so its dev server starts no assistant", () => {
      const { eveBaseUrl } = launchRecord("admin", ["3030"]);
      expect(eveBaseUrl).toBe("EVE_BASE_URL=http://127.0.0.1:9");
    }, 60_000);

    it("keeps an assistant address the caller set", () => {
      const { eveBaseUrl } = launchRecord("admin", ["3030"], {
        EVE_BASE_URL: "http://127.0.0.1:4111",
      });

      expect(eveBaseUrl).toBe("EVE_BASE_URL=http://127.0.0.1:4111");
    }, 60_000);

    it.each([
      ["donor", "3005"],
      ["missionary", "4000"],
    ])(
      "sets no assistant address for the %s app, which does not run the assistant",
      (app, port) => {
        const { eveBaseUrl } = launchRecord(app, [port]);
        expect(eveBaseUrl).toBe("EVE_BASE_URL=<unset>");
      },
      60_000,
    );
  });

  describe("readiness wait and process files", () => {
    const freePort = () =>
      new Promise<number>((resolve) => {
        const server = createServer();
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();

          const port = isObject(address) ? address.port : 0;

          server.close(() => resolve(port));
        });
      });

    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);

        return true;
      } catch {
        return false;
      }
    };

    const withRunnerTemp = <T>(fn: (dir: string) => T): T => {
      const dir = mkdtempSync(path.join(tmpdir(), "e2e-dev-server-test-"));

      try {
        return fn(dir);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    it("bounds both readiness probes by the time left before the deadline", () => {
      const source = readFileSync(SCRIPT, "utf-8");
      // Each probe: --connect-timeout <= min(5, remaining), --max-time <=
      // min(10, remaining), remaining floored at 1s.
      expect(source).toContain(
        'curl -sf --connect-timeout "$connect_timeout" --max-time "$max_time" "$url"',
      );
      expect(source).toContain("local remaining=$((deadline - SECONDS))");
      expect(source).toContain(
        `probe_url "$deadline" "\${base}\${health_path}"`,
      );
      expect(source).toContain(
        `probe_url "$deadline" "\${base}\${extra_path}"`,
      );
      expect(source).not.toMatch(/^\s*if curl -sf "/m);
      expect(source).not.toContain('seq 1 "$max_seconds"');
    });

    it("max_seconds is an elapsed-time deadline even when the server accepts but never answers", async () => {
      // A listener whose connections are accepted by the kernel backlog but
      // never answered (spawnSync below blocks this process's event loop).
      const server = createServer(() => {});
      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
      });
      const address = server.address();
      const port = isObject(address) ? address.port : 0;
      const dir = mkdtempSync(path.join(tmpdir(), "e2e-dev-server-test-"));
      let sleeperPid = 0;

      try {
        const sleeper = spawnSync(
          "bash",
          ["-c", "setsid sleep 60 >/dev/null 2>&1 </dev/null & echo $!"],
          { encoding: "utf-8" },
        );

        sleeperPid = Number(sleeper.stdout.trim());
        const pidfile = path.join(dir, "donor-dev.pid");
        writeFileSync(pidfile, String(sleeperPid));
        writeFileSync(path.join(dir, "donor-dev.log"), "hung dev server\n");
        const started = Date.now();

        const result = runScript(
          [
            "donor",
            "wait",
            String(port),
            "127.0.0.1",
            "/api/health",
            "",
            "",
            "",
            "2",
          ],
          { RUNNER_TEMP: dir },
        );

        const elapsed = Date.now() - started;
        expect(result.status).not.toBe(0);
        // The stderr line is the 2s deadline. Wall time also includes spawning
        // bash on a busy runner; 15s still rejects a 10s curl-cap regression.
        expect(elapsed).toBeLessThan(15_000);
        expect(result.stderr).toContain("Timed out after 2s waiting for donor");
        expect(result.stdout + result.stderr).toContain("hung dev server");
        expect(existsSync(pidfile)).toBe(false);
      } finally {
        if (sleeperPid > 0) {
          try {
            process.kill(sleeperPid, "SIGKILL");
          } catch {
            // already gone
          }
        }

        await new Promise<void>((resolve) => {
          server.close(() => resolve());
        });
        rmSync(dir, { recursive: true, force: true });
      }
    }, 40_000);

    it("fails fast with the log tail when the server process has exited", async () => {
      const port = await freePort();
      withRunnerTemp((dir) => {
        // A pid that has certainly exited (the spawned shell is gone).
        const dead = spawnSync("bash", ["-c", "echo $$"], {
          encoding: "utf-8",
        });

        const pidfile = path.join(dir, "donor-dev.pid");
        writeFileSync(pidfile, dead.stdout.trim());
        writeFileSync(
          path.join(dir, "donor-dev.log"),
          "boom: dev server crashed\n",
        );
        const started = Date.now();

        const result = runScript(
          [
            "donor",
            "wait",
            String(port),
            "127.0.0.1",
            "/api/health",
            "",
            "",
            "",
            "30",
          ],
          { RUNNER_TEMP: dir },
        );

        expect(result.status).toBe(1);
        expect(Date.now() - started).toBeLessThan(10_000);
        expect(result.stderr).toContain("exited before becoming ready");
        expect(result.stdout + result.stderr).toContain(
          "boom: dev server crashed",
        );
        expect(existsSync(pidfile)).toBe(false);
      });
    }, 20_000);

    it("keeps pid and log files under RUNNER_TEMP and stops only that process group", async () => {
      const source = readFileSync(SCRIPT, "utf-8");
      expect(source).toContain(`TMP_DIR="\${RUNNER_TEMP:-/tmp}"`);
      expect(source.match(/\/tmp\//g) ?? []).toEqual([]);
      const dir = mkdtempSync(path.join(tmpdir(), "e2e-dev-server-test-"));

      const sleeper = spawn("sleep", ["30"], {
        detached: true,
        stdio: "ignore",
      });

      const exited = once(sleeper, "exit");

      try {
        await once(sleeper, "spawn");
        const { pid } = sleeper;
        assert.isDefined(pid);
        expect(alive(pid)).toBe(true);
        const pidfile = path.join(dir, "donor-dev.pid");
        writeFileSync(pidfile, String(pid));
        const result = runScript(["donor", "stop"], { RUNNER_TEMP: dir });
        expect(result.status).toBe(0);
        expect(existsSync(pidfile)).toBe(false);
        await exited;
        expect(alive(pid)).toBe(false);
      } finally {
        sleeper.kill("SIGKILL");
        await exited;
        rmSync(dir, { recursive: true, force: true });
      }
    }, 20_000);
  });

  describe("ci-integration failure-log tails track the script's log paths", () => {
    const WORKFLOW = path.join(".github", "workflows", "ci-integration.yml");
    const STEP = "Show dev server logs on failure";

    /** Where the script writes `<app>`'s dev log: its TMP_DIR value plus `${APP}-dev.log`. */
    function scriptLogPath(app: string, source: string): string {
      const tmpDir = /^TMP_DIR="([^"]+)"$/m.exec(source)?.[1];

      if (tmpDir === undefined) {
        throw new Error("no TMP_DIR assignment");
      }

      if (!source.includes(`local log="\${TMP_DIR}/\${APP}-dev.log"`)) {
        throw new Error(
          `start_app no longer writes \${TMP_DIR}/\${APP}-dev.log`,
        );
      }

      return `${tmpDir}/${app}-dev.log`;
    }

    /** Problems with the step's tails against the apps the job starts and the script's paths. */
    function tailProblems(
      run: string,
      apps: string[],
      source: string,
    ): string[] {
      const problems: string[] = [];

      const tails = [
        ...run.matchAll(
          /^\s*echo "--- (\w+) dev log \(tail\) ---"\n\s*tail -n 150 (.+)$/gm,
        ),
      ];

      const seen = tails.map((m) => m[1]);

      if (JSON.stringify(seen) !== JSON.stringify(apps)) {
        problems.push(
          `tails cover ${JSON.stringify(seen)}, job starts ${JSON.stringify(apps)}`,
        );
      }

      for (const [, app, rest] of tails) {
        assert.isDefined(app);
        assert.isDefined(rest);
        const expected = `"${scriptLogPath(app, source)}" || true`;

        if (rest.trim() !== expected) {
          problems.push(
            `${app} tail is ${JSON.stringify(rest.trim())}, expected ${JSON.stringify(expected)}`,
          );
        }
      }

      return problems;
    }

    const stepsOf = (id: string) => {
      const job = loadWorkflowJobs(WORKFLOW)[id];
      assert.isDefined(job, id);
      assert.isDefined(job.steps, id);

      return job.steps;
    };

    const startedAppsOf = (id: string) =>
      stepsOf(id)
        .map(
          (step) => /e2e-dev-server\.sh (\w+) start/.exec(step.run ?? "")?.[1],
        )
        .filter((app): app is string => app !== undefined);

    const realRun = () => {
      const run = stepsOf("test-e2e-smoke").find(
        (step) => step.name === STEP,
      )?.run;

      assert.isDefined(run, STEP);

      return run;
    };

    const startedApps = () => startedAppsOf("test-e2e-smoke");
    const source = () => readFileSync(SCRIPT, "utf-8");

    it("each tail is exactly where e2e-dev-server.sh writes that app's log", () => {
      expect(startedApps()).toEqual(["donor", "admin"]);
      expect(scriptLogPath("donor", source())).toBe(
        `\${RUNNER_TEMP:-/tmp}/donor-dev.log`,
      );
      expect(tailProblems(realRun(), startedApps(), source())).toEqual([]);
      expect(realRun()).toContain(
        `tail -n 150 "\${RUNNER_TEMP:-/tmp}/donor-dev.log" || true`,
      );
      expect(realRun()).toContain(
        `tail -n 150 "\${RUNNER_TEMP:-/tmp}/admin-dev.log" || true`,
      );
    });

    it("tails and uploads every dev-server log started by test-e2e on failure or cancellation without shifting the Playwright report root", () => {
      const apps = startedAppsOf("test-e2e");
      expect(apps).toEqual(["donor", "admin", "missionary"]);
      const steps = stepsOf("test-e2e");
      const show = steps.find((step) => step.name === STEP);
      assert.isDefined(show, STEP);
      expect(show.if).toBe(`\${{ failure() || cancelled() }}`);
      expect(tailProblems(show.run ?? "", apps, source())).toEqual([]);

      const reportUploadIndex = steps.findIndex(
        (step) => step.name === "Upload artifact on failure",
      );

      expect(reportUploadIndex).toBeGreaterThan(-1);
      const reportUpload = steps[reportUploadIndex];
      assert.isDefined(reportUpload);
      expect(reportUpload.if).toBe(`\${{ failure() || cancelled() }}`);

      const reportPath = reportUpload.with?.path;
      assert(isString(reportPath));

      const reportPaths = reportPath
        .trim()
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);

      expect(
        reportPaths,
        "Playwright report upload paths stay unchanged at workspace root",
      ).toEqual(["playwright-report/", "test-results/"]);

      const logsUploadIndex = steps.findIndex(
        (step) => step.name === "Upload dev server logs on failure",
      );

      expect(
        logsUploadIndex,
        "test-e2e has an Upload dev server logs on failure step",
      ).toBeGreaterThan(-1);
      const logsUpload = steps[logsUploadIndex];
      assert.isDefined(logsUpload);
      expect(logsUpload.if).toBe(`\${{ failure() || cancelled() }}`);
      expect(logsUpload.uses).toBe(reportUpload.uses);
      expect(logsUpload.with?.name).toBe("test-e2e-dev-logs");
      expect(logsUpload.with?.name).not.toBe(reportUpload.with?.name);
      expect(logsUpload.with?.["if-no-files-found"]).toBe("ignore");

      const logsPath = logsUpload.with?.path;
      assert(isString(logsPath));

      const logsPaths = logsPath
        .trim()
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);

      expect(logsPaths).toEqual(
        apps.map((app) => `\${{ runner.temp }}/${app}-dev.log`),
      );
      const green = runJobSteps(steps);

      const lastTest = steps.findLast(
        (step) =>
          step.run !== undefined && green.outcomes.get(step) === "success",
      );

      assert.isDefined(lastTest);

      const failedLast = runJobSteps(steps, { failing: [lastTest] });
      expect(
        [show, reportUpload, logsUpload].flatMap((step) =>
          failedLast.outcomes.get(step) === "success" ? [] : [step.name],
        ),
        `failure steps that do not run after ${lastTest.name} fails`,
      ).toEqual([]);
    });

    it.each([
      [
        "back to /tmp",
        `"\${RUNNER_TEMP:-/tmp}/donor-dev.log"`,
        "/tmp/donor-dev.log",
      ],
      [
        "a different file name",
        `"\${RUNNER_TEMP:-/tmp}/donor-dev.log"`,
        `"\${RUNNER_TEMP:-/tmp}/donor-dev-old.log"`,
      ],
      [
        "admin swapped to the donor path",
        `"\${RUNNER_TEMP:-/tmp}/admin-dev.log"`,
        `"\${RUNNER_TEMP:-/tmp}/donor-dev.log"`,
      ],
      [
        "|| true dropped",
        `"\${RUNNER_TEMP:-/tmp}/admin-dev.log" || true`,
        `"\${RUNNER_TEMP:-/tmp}/admin-dev.log"`,
      ],
    ])("a tail mutated %s is caught", (_label, from, to) => {
      const run = realRun();
      expect(run.split(from)).toHaveLength(2);
      expect(
        tailProblems(run.replace(from, to), startedApps(), source()),
      ).not.toEqual([]);
    });

    it("the expected path follows the script: a script back on /tmp no longer matches", () => {
      const drifted = source().replace(
        `TMP_DIR="\${RUNNER_TEMP:-/tmp}"`,
        'TMP_DIR="/tmp"',
      );

      expect(drifted).not.toBe(source());
      expect(tailProblems(realRun(), startedApps(), drifted)).not.toEqual([]);
    });
  });
});
