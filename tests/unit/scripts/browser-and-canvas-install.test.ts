import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, assert, describe, expect, it, test } from "vitest";

import {
  loadWorkflowDocument,
  parseWorkflowSource,
  resolveRunSettings,
  workflowJobs,
} from "../helpers/workflow-yaml";
import type { WorkflowStep } from "../helpers/workflow-yaml";
import {
  aptFixture,
  endLockHolder,
  lockHolderRunning,
  outlastTwoProcessScans,
  runnerImageAptFiles,
} from "./support/github-apt-fixture";

const scratch: string[] = [];

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "ci-install-"));
  scratch.push(root);
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ devDependencies: { canvas: "3.2.3" } }),
  );
  const bin = path.join(root, "bin");
  mkdirSync(bin);

  const command = (name: string, body: string) =>
    writeFileSync(path.join(bin, name), `#!/bin/bash\nset -eu\n${body}`, {
      mode: 0o755,
    });

  function run(
    script: string,
    args: string[] = [],
    env: Record<string, string> = {},
  ) {
    return spawnSync(
      "bash",
      [path.resolve("scripts/github", script), ...args],
      {
        cwd: root,
        encoding: "utf-8",
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          HOME: root,
          RUNNER_TEMP: root,
          ...env,
        },
      },
    );
  }

  return { root, command, run };
}

afterEach(() => {
  for (const directory of scratch.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const installerJobs = [
  ["ci-integration", "migrate", false],
  ["ci-integration", "smoke", false],
  ["ci-integration", "test-e2e-smoke", true],
  ["ci-integration", "test-e2e", true],
  ["ci-integration", "test-e2e-cms", true],
  ["ci-integration", "test-e2e-data-tools", true],
  ["ci-integration", "instant-nav", true],
  ["ci-integration", "tenant-address-production", true],
  ["local-supabase", "local-supabase", true],
  ["local-supabase", "local-supabase-auth-mail-a", true],
  ["local-supabase", "local-supabase-auth-mail-b-1", true],
  ["local-supabase", "local-supabase-auth-mail-b-2", true],
  ["local-supabase", "local-supabase-auth-mail-b-3", true],
  ["local-supabase", "local-supabase-auth-mail-b-4", true],
  ["local-supabase", "local-supabase-auth-mail-b-5", true],
  ["local-supabase", "local-supabase-journey", true],
] as const;

function directInstallerJobs(directory: string) {
  const found: string[] = [];

  const legacyInstaller =
    /\binstall-canvas-deps\.sh\b|\bbunx\s+(?:--no-install\s+)?playwright\s+install\b/;

  for (const file of readdirSync(directory).filter((name) =>
    /\.ya?ml$/.test(name),
  )) {
    const { jobs } = loadWorkflowDocument(path.join(directory, file));

    for (const [name, job] of Object.entries(jobs ?? {})) {
      if (job.steps?.some((step) => legacyInstaller.test(step.run ?? ""))) {
        found.push(`${file}: ${name}`);
      }
    }
  }

  return found;
}

test("has no direct legacy installer calls in workflow steps", () => {
  expect(directInstallerJobs(".github/workflows")).toEqual([]);
});

test.each([
  ["ci-integration.yml", "bash scripts/github/install-canvas-deps.sh"],
  ["local-supabase.yml", "bunx playwright install --with-deps chromium"],
  ["new-workflow.yaml", "bunx playwright install chromium"],
  ["new-workflow.yml", "bash scripts/github/install-canvas-deps.sh"],
])("rejects a direct installer in an additional job in %s", (file, command) => {
  const directory = mkdtempSync(path.join(tmpdir(), "ci-installer-workflows-"));
  scratch.push(directory);
  writeFileSync(
    path.join(directory, file),
    `jobs:\n  seventh:\n    runs-on: ubuntu-latest\n    steps:\n      - run: |\n          echo setup\n          ${command}\n`,
  );
  expect(directInstallerJobs(directory)).toEqual([`${file}: seventh`]);
});

test.each([0, 7])(
  "a recorded install step that ended with %i is not waited for while its process entry still answers signals",
  (status) => {
    const result = spawnSync(
      "bash",
      [
        "-c",
        `source scripts/github/apt-own-processes.sh
kill() { return 0; }
apt_run_recorded bash -c 'exit ${status}'`,
      ],
      { encoding: "utf-8", timeout: 8000 },
    );

    expect({ signal: result.signal, status: result.status }).toEqual({
      signal: null,
      status,
    });
  },
);

const verifyCommand = "bash scripts/github/canvas-prebuild.sh verify";

const usesSetupAction = new Set([
  "migrate",
  "test-e2e-cms",
  "test-e2e-data-tools",
  "tenant-address-production",
]);

function expectInstallCommands(installSteps: WorkflowStep[], job: string) {
  expect(installSteps.flatMap((step) => step.run?.trim().split("\n"))).toEqual([
    ...(usesSetupAction.has(job)
      ? ["node scripts/verify/bun-version.mjs --runtime"]
      : []),
    "bun ci --no-cache --backend=copyfile",
    verifyCommand,
  ]);

  const [install] = installSteps;
  assert.isDefined(install);
  const failFastShells = new Set<unknown>([undefined, "bash", "sh"]);

  const canMaskFailure =
    installSteps.length === 1 &&
    !failFastShells.has(resolveRunSettings(install).shell.value);

  expect(canMaskFailure, "combined install shell must stop on failure").toBe(
    false,
  );
}

test.each([
  ["workflow", "jobs:", "defaults:\n  run:\n    shell: bash {0}\njobs:"],
  [
    "job",
    "  smoke:",
    "  smoke:\n    defaults:\n      run:\n        shell: bash {0}",
  ],
  [
    "step",
    "      - name: Install dependencies",
    "      - name: Install dependencies\n        shell: bash {0}",
  ],
])(
  "rejects a combined dependency step inheriting a non-fail-fast %s shell",
  (_, anchor, replacement) => {
    const original = readFileSync(
      ".github/workflows/ci-integration.yml",
      "utf-8",
    );

    const changed = original.replace(anchor, replacement);
    expect(changed).not.toBe(original);
    const steps = workflowJobs(parseWorkflowSource(changed)).smoke?.steps;
    assert.isDefined(steps);
    const install = steps.find((step) => step.name === "Install dependencies");
    assert.isDefined(install);
    expect(() => expectInstallCommands([install], "smoke")).toThrow(
      "combined install shell",
    );
  },
);

test.each(installerJobs)(
  "uses verified installers in %s / %s",
  (workflow, name, browser) => {
    const steps = workflowJobs(
      loadWorkflowDocument(`.github/workflows/${workflow}.yml`),
    )[name]?.steps;

    assert.isDefined(steps, name);

    const index = steps.findIndex(
      (step) => step.name === "Install dependencies",
    );

    expect(index).toBeGreaterThan(0);

    const install = steps[index];
    assert.isDefined(install);

    const stage = steps.find(
      (step) => step.run === "bash scripts/github/canvas-prebuild.sh stage",
    );

    const installSteps = [install];

    const next = steps[index + 1];

    if (next?.run === verifyCommand) {
      installSteps.push(next);
    }

    assert.isDefined(stage);
    expect(steps.indexOf(stage)).toBeLessThan(index);
    expectInstallCommands(installSteps, name);

    for (const step of [stage, ...installSteps]) {
      expect(step.if).toBe(install.if);
    }

    const chromium = steps.find(
      (step) => step.name === "Install Playwright Chromium",
    );

    const required = {
      stage: undefined,
      install: installSteps.map(() => undefined),
    };

    const expected = browser
      ? {
          ...required,
          chromium: {
            run: "bash scripts/github/install-chromium.sh",
            continueOnError: undefined,
          },
        }
      : required;

    expect({
      stage: stage["continue-on-error"],
      install: installSteps.map((step) => step["continue-on-error"]),
      chromium: {
        run: chromium?.run,
        continueOnError: chromium?.["continue-on-error"],
      },
    }).toMatchObject(expected);
  },
);

describe.skipIf(process.platform !== "linux")("CI dependency installs", () => {
  it.each([
    ["0", 1, 0],
    ["1 0", 2, 0],
    ["1 7", 2, 7],
  ] as const)(
    "bounds Chromium attempts with exit sequence %s and gives each apt preparation a deadline 90 seconds after its call (read as the absolute deadline, so a slow runner cannot fail it)",
    (statuses, attempts, status) => {
      const { root, command, run } = fixture();
      mkdirSync(path.join(root, "scripts/github"), { recursive: true });
      writeFileSync(
        path.join(root, "scripts/github/prepare-apt.sh"),
        `echo "prepare:\${APT_USE_IMAGE_MIRROR:-0}" >> apt.calls; echo "\${APT_STEP_DEADLINE_SECONDS:-0}" >> apt.deadlines; apt-get update`,
      );
      command("sudo", 'exec "$@"');
      command("dpkg", 'echo "dpkg $*" >> apt.calls');
      command("apt-get", 'echo "$*" >> apt.calls');
      command(
        "bunx",
        `test "$*" = "--no-install playwright install --with-deps chromium"
echo browser >> attempts
set -- ${statuses}
[ "$(wc -l < attempts)" -eq 1 ] && exit "$1"
exit "$2"`,
      );

      const uptime = () =>
        Math.floor(Number(readFileSync("/proc/uptime", "utf-8").split(" ")[0]));

      const before = uptime();
      expect(run("install-chromium.sh").status).toBe(status);
      const after = uptime();
      expect(
        readFileSync(path.join(root, "attempts"), "utf-8").trim().split("\n"),
      ).toHaveLength(attempts);

      const deadlines = readFileSync(path.join(root, "apt.deadlines"), "utf-8")
        .trim()
        .split("\n")
        .map(Number);

      expect(deadlines).toHaveLength(attempts);

      for (const deadline of deadlines) {
        expect(deadline).toBeGreaterThanOrEqual(before + 90);
        expect(deadline).toBeLessThanOrEqual(after + 90);
      }

      const calls = readFileSync(path.join(root, "apt.calls"), "utf-8")
        .trim()
        .split("\n");

      expect(calls).toEqual(
        attempts === 1
          ? ["prepare:0", "update"]
          : [
              "prepare:0",
              "update",
              "prepare:1",
              "update",
              "dpkg --configure -a",
              "install -f -y",
            ],
      );
    },
  );

  it.each([
    [
      "the runner image mirror refresh fails",
      { mirror: 1, dpkg: 0, aptGet: 0 },
      "1 0",
      0,
      [
        "prepare:0",
        "update",
        "prepare:1",
        "dpkg --configure -a",
        "install -f -y",
      ],
      /mirror refresh failed/,
    ],
    [
      "the runner image mirror refresh fails and the final attempt fails",
      { mirror: 1, dpkg: 0, aptGet: 0 },
      "1 7",
      7,
      [
        "prepare:0",
        "update",
        "prepare:1",
        "dpkg --configure -a",
        "install -f -y",
      ],
      /mirror refresh failed/,
    ],
    [
      "the package repair fails",
      { mirror: 0, dpkg: 1, aptGet: 1 },
      "1 0",
      0,
      [
        "prepare:0",
        "update",
        "prepare:1",
        "update",
        "dpkg --configure -a",
        "install -f -y",
      ],
      /repair failed/,
    ],
  ] as const)(
    "when %s, the script says so, still makes the final Chromium attempt and exits with that attempt's status",
    (_case, fail, statuses, status, expectedCalls, reported) => {
      const { root, command, run } = fixture();
      mkdirSync(path.join(root, "scripts/github"), { recursive: true });
      writeFileSync(
        path.join(root, "scripts/github/prepare-apt.sh"),
        `echo "prepare:\${APT_USE_IMAGE_MIRROR:-0}" >> apt.calls
if [ "\${APT_USE_IMAGE_MIRROR:-0}" = 1 ] && [ ${fail.mirror} = 1 ]; then
  echo "No qualified runner image mirror is available" >&2
  exit 1
fi
apt-get update`,
      );
      command("sudo", 'exec "$@"');
      command("dpkg", `echo "dpkg $*" >> apt.calls\nexit ${fail.dpkg}`);
      command(
        "apt-get",
        `echo "$*" >> apt.calls\n[ "$1" = update ] || exit ${fail.aptGet}`,
      );
      command(
        "bunx",
        `echo browser >> attempts
set -- ${statuses}
[ "$(wc -l < attempts)" -eq 1 ] && exit "$1"
exit "$2"`,
      );
      const result = run("install-chromium.sh");
      expect(result.status, result.stderr).toBe(status);
      expect(
        readFileSync(path.join(root, "attempts"), "utf-8").trim().split("\n"),
      ).toHaveLength(2);
      expect(
        readFileSync(path.join(root, "apt.calls"), "utf-8").trim().split("\n"),
      ).toEqual(expectedCalls);
      expect(result.stderr).toMatch(reported);
    },
  );

  it.each([
    ["it started, it ends by its id before", "started", 0, false],
    ["it did not start, it leaves running, and", "foreign", 100, true],
  ] as const)(
    "when its first Chromium try leaves a package process holding the lock that %s the final try (PR 3028 review C2)",
    (_case, holderKind, status, holderStillRunning) => {
      const { root, command, run } = fixture();
      mkdirSync(path.join(root, "scripts/github"), { recursive: true });
      writeFileSync(
        path.join(root, "scripts/github/prepare-apt.sh"),
        `echo "prepare:\${APT_USE_IMAGE_MIRROR:-0}" >> apt.calls`,
      );

      const lockCheck = `holder=""
[ -f holder ] && read -r holder < holder
if [ -n "$holder" ] && kill -0 "$holder" 2>/dev/null; then
  echo "E: Could not get lock /var/lib/dpkg/lock-frontend. It is held by process $holder (apt-get)" >&2
  exit 100
fi
`;

      command("sudo", 'exec "$@"');
      command("dpkg", `${lockCheck}echo "dpkg $*" >> apt.calls`);
      command("apt-get", `${lockCheck}echo "$*" >> apt.calls`);
      command(
        "bunx",
        `echo browser >> attempts
if [ "$(wc -l < attempts)" -eq 1 ]; then
  if [ ${holderKind} = started ]; then
    /usr/bin/sleep 30 > /dev/null 2>&1 < /dev/null &
    echo "$!" > holder
    ${outlastTwoProcessScans}
  fi
  exit 1
fi
${lockCheck}exit 0`,
      );

      if (holderKind === "foreign") {
        const foreign = spawn("/usr/bin/sleep", ["30"], {
          detached: true,
          stdio: "ignore",
        });

        foreign.unref();
        writeFileSync(path.join(root, "holder"), `${foreign.pid}\n`);
      }

      let holder: number | undefined;

      try {
        const result = run("install-chromium.sh");
        holder = Number.parseInt(
          readFileSync(path.join(root, "holder"), "utf-8"),
          10,
        );
        expect(
          {
            status: result.status,
            attempts: readFileSync(path.join(root, "attempts"), "utf-8")
              .trim()
              .split("\n").length,
            holderRunning: lockHolderRunning(holder),
            namesTheProcessItEnded: result.stderr.includes(
              `ending package processes this step started that are still running (${holder})`,
            ),
          },
          result.stderr,
        ).toEqual({
          status,
          attempts: 2,
          holderRunning: holderStillRunning,
          namesTheProcessItEnded: !holderStillRunning,
        });
      } finally {
        endLockHolder(holder);
      }
    },
  );

  it("refreshes the qualified runner mirror on an install retry", () => {
    const result = aptFixture(runnerImageAptFiles).run({
      unreachableHosts: [],
      env: { APT_USE_IMAGE_MIRROR: "1" },
    });

    expect(result.status).toBe(0);
    expect(result.updateUris.join(" ")).toMatch(/azure\.archive\.ubuntu\.com/);
  });

  it("refuses an unqualified image mirror", () => {
    const result = aptFixture({}).run({ env: { APT_USE_IMAGE_MIRROR: "1" } });
    expect(result.status).not.toBe(0);
  });

  it.each([22, 0])(
    "refuses a failed fetch or unverified canvas archive (curl %s)",
    (status) => {
      const { command, run } = fixture();
      command("curl", `echo garbage; exit ${status}`);
      const result = run("canvas-prebuild.sh", ["stage"]);
      expect(result.status).toBe(status || 1);
    },
  );

  it("outlasts a short outage within a time limit and validates the installed contents of the staged archive", () => {
    const { root, command, run } = fixture();
    const stage = path.join(root, "build/Release");
    mkdirSync(stage, { recursive: true });
    writeFileSync(path.join(stage, "canvas.node"), "native");
    writeFileSync(path.join(stage, "libfixture.so"), "library");
    execFileSync("tar", ["-czf", "fixture.tgz", "build"], { cwd: root });
    command(
      "curl",
      `echo "$*" > curl.args
while [ "$1" != "--output" ]; do shift; done
cp fixture.tgz "$2"`,
    );
    command("sha256sum", "cat >/dev/null");
    command("node", "exit 0");
    expect(run("canvas-prebuild.sh", ["stage"]).status).toBe(0);
    const curlArguments = readFileSync(path.join(root, "curl.args"), "utf-8");
    expect(curlArguments).toMatch(/--retry 5 --retry-all-errors /);
    expect(curlArguments).toMatch(/--retry-max-time 100 /);
    const installed = path.join(root, "node_modules/canvas");
    mkdirSync(installed, { recursive: true });
    execFileSync("tar", [
      "-xzf",
      path.join(root, "fixture.tgz"),
      "-C",
      installed,
    ]);
    expect(run("canvas-prebuild.sh", ["verify"]).status).toBe(0);
    writeFileSync(
      path.join(installed, "build/Release/libfixture.so"),
      "different library",
    );
    expect(run("canvas-prebuild.sh", ["verify"]).status).not.toBe(0);
  });

  it("names the active release installer and its recovery in operational guidance", () => {
    expect(readFileSync("docs/ops/release-job.md", "utf-8")).toContain(
      "Stage verified canvas prebuild",
    );
    expect(readFileSync("docs/ai/rules/general.md", "utf-8")).toContain(
      "canvas-prebuild.sh",
    );
  });

  it("requires the pinned installed binary before a job uses canvas", () => {
    const { root, run } = fixture();
    mkdirSync(path.join(root, "node_modules/canvas/build/Release"), {
      recursive: true,
    });
    writeFileSync(
      path.join(root, "node_modules/canvas/build/Release/canvas.node"),
      "local build",
    );
    expect(run("canvas-prebuild.sh", ["verify"]).status).toBe(1);
  });
});
