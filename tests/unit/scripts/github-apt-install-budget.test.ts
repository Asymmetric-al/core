import { expect, test } from "vitest";

import {
  aptFixture,
  describeLinux,
  installCases,
  runnerImageAptFiles,
  updateCalls,
} from "./support/github-apt-fixture";

describeLinux("github apt preserves bounded update behavior", () => {
  test("succeeds on the first update without another attempt or delay", () => {
    const result = aptFixture().run();

    expect({ status: result.status, calls: result.calls }).toEqual({
      status: 0,
      calls: updateCalls,
    });
  });

  test.each([100, 124, 137])(
    "recovers after update failure %i with exactly one bounded retry",
    (firstFailure) => {
      const result = aptFixture().run({ updateStatuses: [firstFailure, 0] });

      expect({ status: result.status, calls: result.calls }).toEqual({
        status: 0,
        calls: [...updateCalls, "sleep 5", ...updateCalls],
      });
    },
  );

  test.each([100, 124, 137])(
    "propagates the final update failure %i without a third attempt",
    (finalFailure) => {
      const result = aptFixture().run({ updateStatuses: [100, finalFailure] });

      expect({ status: result.status, calls: result.calls }).toEqual({
        status: finalFailure,
        calls: [...updateCalls, "sleep 5", ...updateCalls],
      });
    },
  );

  test("uses a configured positive update timeout with the existing kill grace", () => {
    const result = aptFixture().run({ env: { APT_GET_TIMEOUT_SECONDS: "21" } });

    expect({ status: result.status, calls: result.calls }).toEqual({
      status: 0,
      calls: ["timeout --kill-after=10s 21s apt-get update", "apt-get update"],
    });
  });
});

describeLinux.each(installCases)(
  "github apt install entrypoint %s",
  (script, packages) => {
    const installCalls = [
      `timeout --kill-after=10s 240s apt-get install -y ${packages}`,
      `apt-get install -y ${packages}`,
    ];

    test.each(["16.0", "18.7 (Ubuntu 18.7-1)"])(
      "reuses PostgreSQL client %s without touching apt",
      (version) => {
        const fixture = aptFixture(runnerImageAptFiles);

        const result = fixture.run({
          script,
          env: { CLIENT_VERSION: version, DUMP_VERSION: version },
        });

        expect(result.status).toBe(0);
        expect(result.calls).toEqual([]);
        expect(fixture.exists(".core-ci-apt-source")).toBe(false);
      },
    );

    test("stops before apt when a failed client probe consumes the step budget", () => {
      const result = aptFixture().run({ script, env: { DUMP_CLOCK: "1480" } });

      expect(result.status).toBe(124);
      expect(result.stderr).toContain("step time budget");
      expect(result.calls).toEqual([]);
      expect(result.probes).toEqual(["--signal=KILL 10s pg_dump"]);
    });

    test("charges both client probes against the fallback install budget", () => {
      const result = aptFixture().run({
        script,
        env: {
          APT_STEP_TIMEOUT_SECONDS: "45",
          DUMP_VERSION: "18.7",
          DUMP_CLOCK: "1002",
          CLIENT_VERSION: "15.8",
          CLIENT_CLOCK: "1005",
        },
      });

      expect(result.status).toBe(0);
      expect(result.calls).toEqual([
        "timeout --kill-after=10s 30s apt-get update",
        "apt-get update",
        `timeout --kill-after=10s 30s apt-get install -y ${packages}`,
        `apt-get install -y ${packages}`,
      ]);
    });

    test("limits each client probe to the time left and rejects late success", () => {
      const result = aptFixture().run({
        script,
        env: {
          APT_STEP_TIMEOUT_SECONDS: "6",
          DUMP_VERSION: "18.7",
          DUMP_CLOCK: "1002",
          CLIENT_VERSION: "18.7",
          CLIENT_CLOCK: "1006",
        },
      });

      expect(result.status).toBe(124);
      expect(result.calls).toEqual([]);
      expect(result.probes).toEqual([
        "--signal=KILL 6s pg_dump",
        "--signal=KILL 4s node",
      ]);
    });

    test("installs PgBouncer even when the PostgreSQL client is compatible", () => {
      const result = aptFixture(runnerImageAptFiles).run({
        script,
        packages: ["pgbouncer"],
        env: { CLIENT_VERSION: "18.7", DUMP_VERSION: "18.7" },
      });

      expect(result.status).toBe(0);
      expect(result.probes).toEqual([]);
      expect(result.calls).toEqual([
        ...updateCalls,
        "timeout --kill-after=10s 240s apt-get install -y postgresql-client pgbouncer",
        "apt-get install -y postgresql-client pgbouncer",
      ]);
    });

    const unsuitableClients: Record<string, string>[] = [
      { CLIENT_VERSION: "15.8", DUMP_VERSION: "18.7" },
      { CLIENT_VERSION: "unknown", DUMP_VERSION: "18.7" },
      { CLIENT_VERSION: "18.7", DUMP_VERSION: "" },
      { CLIENT_VERSION: "", DUMP_VERSION: "18.7" },
      { CLIENT_VERSION: "18.7", DUMP_VERSION: "18.7", CLIENT_STATUS: "1" },
    ];

    test.each(unsuitableClients)(
      "installs for an unusable client %j",
      (env) => {
        const result = aptFixture().run({ script, env });

        expect(result.status).toBe(0);
        expect(result.calls).toEqual([...updateCalls, ...installCalls]);
      },
    );

    test("installs the exact existing packages once with the bounded default install timeout", () => {
      const result = aptFixture().run({ script });

      expect({ status: result.status, calls: result.calls }).toEqual({
        status: 0,
        calls: [...updateCalls, ...installCalls],
      });
    });

    test("recovers from an install timeout by repairing dpkg state and refreshing the index before one bounded retry", () => {
      const result = aptFixture().run({
        script,
        installStatuses: [124, 0],
        interruptDpkgOnFirstInstall: true,
      });

      expect({
        status: result.status,
        mentionsRepair: /repair/i.test(`${result.stdout}\n${result.stderr}`),
        calls: result.calls,
      }).toEqual({
        status: 0,
        mentionsRepair: true,
        calls: [
          ...updateCalls,
          ...installCalls,
          "timeout --kill-after=10s 240s dpkg --configure -a",
          "dpkg --configure -a",
          "sleep 5",
          ...updateCalls,
          "timeout --kill-after=10s 240s apt-get install -f -y",
          "apt-get install -f -y",
          ...installCalls,
        ],
      });
    });

    test("ends, by its id, the package process its first try left holding the lock, before the repair and the second try start (PR 3028 review C2)", () => {
      const result = aptFixture().run({
        script,
        installStatuses: [124, 0],
        lockHolder: "first-install",
      });

      expect({
        status: result.status,
        holderRunning: result.holderRunning,
        namesTheProcessItEnded: result.stderr.includes(`${result.holder}`),
        lockRefused: /Could not get lock|frontend lock was locked/.test(
          result.stderr,
        ),
        installCount: result.calls.filter((call) =>
          call.startsWith(`apt-get install -y ${packages}`),
        ).length,
      }).toEqual({
        status: 0,
        holderRunning: false,
        namesTheProcessItEnded: true,
        lockRefused: false,
        installCount: 2,
      });
    });

    test("leaves alone a package process it did not start, though it holds the lock (PR 3028 review C2)", () => {
      const result = aptFixture().run({
        script,
        installStatuses: [124, 0],
        lockHolder: "not-started-here",
      });

      expect({
        failed: result.status !== 0,
        holderRunning: result.holderRunning,
      }).toEqual({ failed: true, holderRunning: true });
    });

    test("attempts apt-get install -f after refresh even when dpkg --configure -a exits non-zero on a half-unpacked dependency chain", () => {
      const result = aptFixture().run({
        script,
        installStatuses: [124, 0],
        interruptDpkgOnFirstInstall: true,
        dpkgDependencyChainFailure: true,
      });

      expect({
        status: result.status,
        ranDpkgConfigure: result.calls.includes("dpkg --configure -a"),
        ranAptFixBroken: result.calls.includes("apt-get install -f -y"),
        installCount: result.calls.filter((call) =>
          call.startsWith(`apt-get install -y ${packages}`),
        ).length,
      }).toEqual({
        status: 0,
        ranDpkgConfigure: true,
        ranAptFixBroken: true,
        installCount: 2,
      });
    });

    test("reports both repairs when dpkg --configure -a and apt-get install -f both fail, still makes the second install as Chromium does, and exits with its status (PR 3028 review, note 12)", () => {
      const result = aptFixture().run({
        script,
        installStatuses: [124, 0],
        interruptDpkgOnFirstInstall: true,
        dpkgRepairStatus: 2,
      });

      expect({
        status: result.status,
        ranAptFixBroken: result.calls.includes("apt-get install -f -y"),
        reportsBothRepairStatuses: result.stderr.includes(
          "interrupted package state repair failed (dpkg --configure -a exit 2; apt-get install -f exit 100)",
        ),
        installCount: result.calls.filter((call) =>
          call.startsWith(`apt-get install -y ${packages}`),
        ).length,
      }).toEqual({
        status: 100,
        ranAptFixBroken: true,
        reportsBothRepairStatuses: true,
        installCount: 2,
      });
    });

    test("after an install fails on the official archive, refreshes on the runner image mirror the repository already trusts, and installs from it (PR 3028 review, note 12)", () => {
      const result = aptFixture(runnerImageAptFiles).run({
        script,
        unreachableHosts: [],
        installStatuses: [100, 0],
      });

      expect({
        status: result.status,
        installUris: result.installUris,
      }).toEqual({
        status: 0,
        installUris: [
          "https://archive.ubuntu.com/ubuntu https://security.ubuntu.com/ubuntu/",
          "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
        ],
      });
    });

    test("propagates a second install failure without a third attempt and names the install and source", () => {
      const result = aptFixture().run({ script, installStatuses: [100, 100] });

      expect({
        status: result.status,
        calls: result.calls,
        namesInstall: result.stderr.includes("apt-get install"),
        namesSourceHostOnly:
          result.stderr.includes("(https://archive.ubuntu.com)") &&
          !result.stderr.includes("(https://archive.ubuntu.com/ubuntu)"),
      }).toEqual({
        status: 100,
        calls: [
          ...updateCalls,
          ...installCalls,
          "sleep 5",
          ...updateCalls,
          ...installCalls,
        ],
        namesInstall: true,
        namesSourceHostOnly: true,
      });
    });

    test("repairs interrupted package state after a non-timeout unpack failure before retrying", () => {
      const result = aptFixture().run({
        script,
        installStatuses: [100, 0],
        interruptDpkgOnFirstInstall: true,
        unpackFailureOutput: true,
      });

      expect({
        status: result.status,
        mentionsRepair: /repair/i.test(`${result.stdout}\n${result.stderr}`),
        ranDpkgConfigure: result.calls.includes("dpkg --configure -a"),
        ranAptFixBroken: result.calls.includes("apt-get install -f -y"),
      }).toEqual({
        status: 0,
        mentionsRepair: true,
        ranDpkgConfigure: true,
        ranAptFixBroken: true,
      });
    });

    test("names apt-get install -f when broken-package repair fails, and still makes the second install as Chromium does (PR 3028 review, note 12)", () => {
      const result = aptFixture().run({
        script,
        installStatuses: [124, 0],
        interruptDpkgOnFirstInstall: true,
        aptFixBrokenStatus: 100,
      });

      expect({
        status: result.status,
        namesRepair: result.stderr.includes("apt-get install -f"),
        installCount: result.calls.filter((call) =>
          call.startsWith(`apt-get install -y ${packages}`),
        ).length,
      }).toEqual({
        status: 0,
        namesRepair: true,
        installCount: 2,
      });
    });

    test("reports a failed pre-retry index refresh and still makes its one bounded retry on the current index", () => {
      const result = aptFixture().run({
        script,
        updateStatuses: [0, 100, 100],
        installStatuses: [100, 0],
      });

      expect({
        status: result.status,
        reportsRefresh: result.stderr.includes(
          "apt index refresh failed (exit 100)",
        ),
        calls: result.calls,
      }).toEqual({
        status: 0,
        reportsRefresh: true,
        calls: [
          ...updateCalls,
          ...installCalls,
          "sleep 5",
          ...updateCalls,
          "sleep 5",
          ...updateCalls,
          ...installCalls,
        ],
      });
    });

    test("says so and exits with the first attempt's status when a failed refresh leaves no step budget for the retry", () => {
      const result = aptFixture().run({
        script,
        updateStatuses: [0, 100, 100],
        installStatuses: [101, 0],
        timeoutAdvances: [5, 5, 200, 250],
        sleepAdvancesClock: true,
      });

      expect({
        status: result.status,
        reportsRefresh: result.stderr.includes(
          "apt index refresh failed (exit 100)",
        ),
        mentionsBudget: result.stderr.includes(
          "step time budget (480s) exhausted",
        ),
        installCount: result.calls.filter((call) =>
          call.startsWith(`apt-get install -y ${packages}`),
        ).length,
      }).toEqual({
        status: 101,
        reportsRefresh: true,
        mentionsBudget: true,
        installCount: 1,
      });
    });

    test("says so and exits with the first attempt's status when a failed refresh leaves no step budget for the package repair", () => {
      const result = aptFixture().run({
        script,
        updateStatuses: [0, 100, 100],
        installStatuses: [101, 0],
        interruptDpkgOnFirstInstall: true,
        unpackFailureOutput: true,
        timeoutAdvances: [5, 5, 5, 200, 250],
        sleepAdvancesClock: true,
      });

      expect({
        status: result.status,
        reportsRefresh: result.stderr.includes(
          "apt index refresh failed (exit 100)",
        ),
        mentionsBudget: result.stderr.includes(
          "step time budget (480s) exhausted",
        ),
        ranAptFixBroken: result.calls.includes("apt-get install -f -y"),
        installCount: result.calls.filter((call) =>
          call.startsWith(`apt-get install -y ${packages}`),
        ).length,
      }).toEqual({
        status: 101,
        reportsRefresh: true,
        mentionsBudget: true,
        ranAptFixBroken: false,
        installCount: 1,
      });
    });

    test("does not install packages after metadata preparation fails twice", () => {
      const result = aptFixture().run({ script, updateStatuses: [124, 124] });

      expect({ status: result.status, calls: result.calls }).toEqual({
        status: 124,
        calls: [...updateCalls, "sleep 5", ...updateCalls],
      });
    });

    test("accepts a configured positive install timeout with the existing kill grace", () => {
      const result = aptFixture().run({
        script,
        env: { APT_GET_INSTALL_TIMEOUT_SECONDS: "241" },
      });

      expect({ status: result.status, calls: result.calls }).toEqual({
        status: 0,
        calls: [
          ...updateCalls,
          `timeout --kill-after=10s 241s apt-get install -y ${packages}`,
          `apt-get install -y ${packages}`,
        ],
      });
    });

    test("clamps per-attempt timeouts to APT_STEP_TIMEOUT_SECONDS minus kill grace", () => {
      const result = aptFixture().run({
        script,
        env: { APT_STEP_TIMEOUT_SECONDS: "45" },
      });

      const timeoutMatches = result.calls
        .map((call) => /^timeout --kill-after=10s (\d+)s /.exec(call))
        .filter((match): match is RegExpExecArray => match !== null)
        .map((match) => Number(match[1]));

      expect(result.status).toBe(0);
      expect(timeoutMatches).toHaveLength(2);

      for (const seconds of timeoutMatches) {
        expect(seconds).toBeGreaterThan(0);
        expect(seconds).toBeLessThanOrEqual(35);
      }
    });

    test("stops with exit 124 before invoking apt-get when step budget leaves no room for kill grace", () => {
      const result = aptFixture().run({
        script,
        env: { APT_STEP_TIMEOUT_SECONDS: "10" },
      });

      expect({
        status: result.status,
        calls: result.calls,
        mentionsBudget: result.stderr.includes("step time budget"),
      }).toEqual({
        status: 124,
        calls: [],
        mentionsBudget: true,
      });
    });

    test("tracks the step budget on a monotonic clock with kill grace so a 180s wall-clock rollback cannot extend it", () => {
      const fixture = aptFixture(runnerImageAptFiles);

      const result = fixture.run({
        script,
        updateStatuses: [137, 0],
        installStatuses: [137, 0],
        timeoutAdvances: ["auto-grace", 180, 95],
        sleepAdvancesClock: true,
        dateEpochs: [
          1_700_001_000, 1_700_000_820, 1_700_000_820, 1_700_000_820,
        ],
      });

      expect({
        status: result.status,
        elapsedSeconds: result.elapsedSeconds,
        mentionsBudget: result.stderr.includes("step time budget (480s)"),
        calls: result.calls,
      }).toEqual({
        status: 137,
        elapsedSeconds: 470,
        mentionsBudget: true,
        calls: [
          "timeout --kill-after=10s 180s apt-get update",
          "apt-get update",
          "sleep 5",
          "timeout --kill-after=10s 180s apt-get update",
          "apt-get update",
          `timeout --kill-after=10s 95s apt-get install -y ${packages}`,
          `apt-get install -y ${packages}`,
        ],
      });
    });

    test("stays on the fallback mirror during the pre-retry refresh instead of re-hanging on the official archive", () => {
      const fixture = aptFixture(runnerImageAptFiles);

      const result = fixture.run({
        script,
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
        unreachableExitStatus: 124,
        installStatuses: [100, 0],
        timeoutAdvances: ["auto-grace", 5, 240, "auto", 5],
        sleepAdvancesClock: true,
      });

      expect({
        status: result.status,
        updateUris: result.updateUris,
        installUris: result.installUris,
      }).toEqual({
        status: 0,
        updateUris: [
          "https://archive.ubuntu.com/ubuntu https://security.ubuntu.com/ubuntu/",
          "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
          "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
        ],
        installUris: [
          "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
          "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
        ],
      });
    });

    test("reserves enough remaining budget for the fallback source at the exact 28s full-grace boundary and stops below 28s", () => {
      const tight80 = aptFixture(runnerImageAptFiles).run({
        script,
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
        unreachableExitStatus: 124,
        timeoutAdvances: ["auto-grace", 5, 5],
        sleepAdvancesClock: true,
        env: { APT_STEP_TIMEOUT_SECONDS: "80" },
      });

      expect({
        status: tight80.status,
        firstUpdateCall: tight80.calls[0],
        updateUris: tight80.updateUris,
      }).toEqual({
        status: 0,
        firstUpdateCall: "timeout --kill-after=10s 27s apt-get update",
        updateUris: [
          "https://archive.ubuntu.com/ubuntu https://security.ubuntu.com/ubuntu/",
          "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
        ],
      });

      const boundary28 = aptFixture(runnerImageAptFiles).run({
        script: "prepare-apt.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
        unreachableExitStatus: 137,
        timeoutAdvances: ["auto-grace-tick", 1],
        sleepAdvancesClock: true,
        env: {
          APT_STEP_DEADLINE_SECONDS: "1028",
          APT_STEP_TIMEOUT_SECONDS: "28",
        },
      });

      expect({
        status: boundary28.status,
        firstUpdateCall: boundary28.calls[0],
        secondUpdateCall: boundary28.calls[3],
        updateUris: boundary28.updateUris,
      }).toEqual({
        status: 0,
        firstUpdateCall: "timeout --kill-after=10s 1s apt-get update",
        secondUpdateCall: "timeout --kill-after=10s 1s apt-get update",
        updateUris: [
          "https://archive.ubuntu.com/ubuntu https://security.ubuntu.com/ubuntu/",
          "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
        ],
      });

      for (const remaining of [27, 26]) {
        const tooTight = aptFixture(runnerImageAptFiles).run({
          script: "prepare-apt.sh",
          unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
          env: {
            APT_STEP_DEADLINE_SECONDS: String(1000 + remaining),
            APT_STEP_TIMEOUT_SECONDS: String(remaining),
          },
        });

        expect(
          {
            status: tooTight.status,
            calls: tooTight.calls,
            mentionsReserve: /fallback|second source|reserve/i.test(
              tooTight.stderr,
            ),
          },
          `remaining=${remaining}`,
        ).toEqual({
          status: 124,
          calls: [],
          mentionsReserve: true,
        });
      }
    });

    test("stops immediately with exit 1 and starts no refresh, install, or repair if the monotonic clock becomes unreadable after the deadline is set", () => {
      const beforeInstall = aptFixture(runnerImageAptFiles).run({
        script,
        breakClockOnTimeoutCall: 1,
      });

      expect({
        status: beforeInstall.status,
        installCalls: beforeInstall.calls.filter((call) =>
          call.includes("apt-get install"),
        ),
        mentionsClock: /monotonic clock/i.test(beforeInstall.stderr),
      }).toEqual({
        status: 1,
        installCalls: [],
        mentionsClock: true,
      });

      const beforeRepair = aptFixture(runnerImageAptFiles).run({
        script,
        installStatuses: [124, 0],
        interruptDpkgOnFirstInstall: true,
        breakClockOnTimeoutCall: 2,
      });

      expect({
        status: beforeRepair.status,
        dpkgCalls: beforeRepair.calls.filter((call) => call.includes("dpkg")),
        installCount: beforeRepair.calls.filter((call) =>
          call.startsWith(`apt-get install -y ${packages}`),
        ).length,
        mentionsClock: /monotonic clock/i.test(beforeRepair.stderr),
      }).toEqual({
        status: 1,
        dpkgCalls: [],
        installCount: 1,
        mentionsClock: true,
      });
    });
  },
);

describeLinux("prepare-apt.sh monotonic clock failure guards", () => {
  test("stops immediately with exit 1 if monotonic clock fails before attempt 1 or before fallback decision", () => {
    const beforeFirst = aptFixture(runnerImageAptFiles).run({
      script: "prepare-apt.sh",
      removeClockBeforeRun: true,
      env: {
        APT_STEP_DEADLINE_SECONDS: "1480",
        APT_STEP_TIMEOUT_SECONDS: "480",
      },
    });

    expect({
      status: beforeFirst.status,
      calls: beforeFirst.calls,
      mentionsClock: /monotonic clock/i.test(beforeFirst.stderr),
    }).toEqual({
      status: 1,
      calls: [],
      mentionsClock: true,
    });

    const beforeFallback = aptFixture(runnerImageAptFiles).run({
      script: "prepare-apt.sh",
      unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      breakClockOnTimeoutCall: 1,
      env: {
        APT_STEP_DEADLINE_SECONDS: "1480",
        APT_STEP_TIMEOUT_SECONDS: "480",
      },
    });

    expect({
      status: beforeFallback.status,
      updateCount: beforeFallback.updateUris.length,
      mentionsClock: /monotonic clock/i.test(beforeFallback.stderr),
    }).toEqual({
      status: 1,
      updateCount: 1,
      mentionsClock: true,
    });
  });
});
