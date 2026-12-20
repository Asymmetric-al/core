import { ChildProcess, spawn as nodeSpawn } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import * as executorModule from "../../../scripts/archon-factory/pack/.shared/executor.mjs";
import type { ChildProcessByStdio, SpawnOptions } from "node:child_process";
import type { Readable } from "node:stream";

const dockerCall = z.tuple([
  z.string(),
  z
    .tuple(
      [
        z.literal("--config"),
        z.string(),
        z.literal("--host"),
        z.literal("unix:///var/run/docker.sock"),
        z.string(),
      ],
      z.string(),
    )
    .readonly(),
  z.strictObject({
    shell: z.literal(false),
    env: z.strictObject({}),
    stdio: z.tuple([z.literal("ignore"), z.literal("pipe"), z.literal("pipe")]),
    windowsHide: z.literal(true),
  }),
]);

type DockerChild = ChildProcessByStdio<null, Readable, Readable>;

type DockerSpawn = (...call: z.infer<typeof dockerCall>) => DockerChild;

let simulateDocker: DockerSpawn | undefined;

const spawn = vi.hoisted(() =>
  vi.fn<DockerSpawn>((...call) => {
    dockerCall.parse(call);

    if (!roots.some((root) => path.resolve(root, "docker") === call[0])) {
      throw new Error("Unexpected Docker executable");
    }

    if (!simulateDocker) {
      throw new Error("Docker fixture not installed");
    }

    return simulateDocker(...call);
  }),
);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The pinned executor requires every Node spawn overload for injection. A fake Docker executable cannot inspect the caller's spawn options or control close after SIGKILL.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const childProcess = { ...actual, spawn };

  return { ...childProcess, default: childProcess };
});

const { executeCandidateCheck, removeLabeledContainers } = executorModule;

const roots: string[] = [];
const containerId = "a".repeat(64);
const image = `sha256:${"b".repeat(64)}`;

beforeEach(() => {
  assert.isTrue(
    Object.is(nodeSpawn, spawn),
    "Docker spawn fixture is unavailable",
  );
});

afterEach(() => {
  simulateDocker = undefined;

  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }

  assert.isEmpty(
    spawn.mock.results.filter((result) => result.type === "throw"),
  );
});

function dockerChild(kill: ChildProcess["kill"]) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();

  const stdio: DockerChild["stdio"] = [
    null,
    stdout,
    stderr,
    undefined,
    undefined,
  ];

  return Object.assign(new ChildProcess(), {
    stdin: null,
    stdout,
    stderr,
    stdio,
    kill: vi.fn(kill),
  });
}

function fixture() {
  const root = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), "archon-check-")),
  );

  roots.push(root);
  const workspaceDirectory = path.join(root, "candidate space,$(touch nope)");
  mkdirSync(workspaceDirectory);
  writeFileSync(path.join(workspaceDirectory, "unfinished.txt"), "preserve");

  return {
    dockerExecutable: path.resolve(root, "docker"),
    image,
    workspaceRoot: root,
    workspaceDirectory,
    command: ["bun", "run", "test:unit", "literal;$(nope)"],
    limits: { timeoutMs: 1000, controlTimeoutMs: 100, outputBytes: 1024 },
  };
}

type Settings = {
  hang?: boolean;
  uncertain?: boolean;
  wrongLabels?: boolean;
  killFails?: boolean;
  wrapperOnly?: boolean;
  exitCode?: number;
  killedExitCode?: number;
  overflow?: boolean;
  createFails?: boolean;
  removeFails?: boolean;
  inspectError?: boolean;
  inspectHangs?: boolean;
  clientHangs?: boolean;
  extraVolume?: boolean;
  wrongImage?: boolean;
  stateMissing?: boolean;
  inspectFailsAfterStart?: boolean;
  onCreate?: () => void;
  onInspect?: (count: number) => void;
  onStart?: () => void;
};

function dockerFake(settings: Settings = {}) {
  let running = false;
  let killed = false;
  let labels: Record<string, string> = {};
  let workspace = "";
  let inspectCount = 0;

  const calls: {
    executable: string;
    args: Parameters<DockerSpawn>[1];
    options: SpawnOptions;
  }[] = [];

  simulateDocker = (executable, args, options) => {
    calls.push({ executable, args, options });

    const operation = args[4];

    if (!["create", "inspect", "start", "kill", "rm"].includes(operation)) {
      throw new Error(`Unexpected Docker operation: ${operation}`);
    }

    const child = dockerChild(() => {
      if (!settings.clientHangs) {
        queueMicrotask(() => {
          child.emit("close", null, "SIGKILL");
        });
      }

      return true;
    });

    queueMicrotask(() => {
      let stdout = "";
      let code = 0;

      expect({ operation, running }).not.toEqual({
        operation: "rm",
        running: true,
      });

      if (operation === "create") {
        settings.onCreate?.();
        const mount = args[args.indexOf("--mount") + 1];
        assert.isDefined(mount);
        workspace = mount.slice(
          'type=bind,"source='.length,
          -'","target=/candidate"'.length,
        );
        labels = {};

        for (const [index, arg] of args.entries()) {
          if (arg !== "--label") {
            continue;
          }

          const label = args[index + 1];
          assert.isDefined(label);
          const [key, value] = label.split("=");
          assert.isDefined(key);
          assert.isDefined(value);
          labels[key] = value;
        }

        stdout = containerId;

        if (settings.createFails) {
          code = 1;
        }
      } else if (operation === "inspect") {
        settings.onInspect?.(++inspectCount);

        if (settings.inspectHangs) {
          return;
        }

        if (settings.inspectError) {
          child.emit("error", new Error("daemon unavailable"));

          return;
        }

        if (
          settings.uncertain ||
          (settings.inspectFailsAfterStart && running)
        ) {
          stdout = "not inspect JSON";
          code = 1;
        } else {
          stdout = JSON.stringify([
            {
              Id: containerId,
              Image: settings.wrongImage ? `sha256:${"c".repeat(64)}` : image,
              Mounts: [
                {
                  Type: "bind",
                  Source: workspace,
                  Destination: "/candidate",
                  RW: true,
                },
                ...(settings.extraVolume
                  ? [
                      {
                        Type: "volume",
                        Destination: "/credentials",
                        RW: true,
                      },
                    ]
                  : []),
              ],
              Config: { Labels: settings.wrongLabels ? {} : labels },
              State: settings.stateMissing
                ? {}
                : {
                    Running: running,
                    Paused: false,
                    Restarting: false,
                    Status: running ? "running" : "exited",
                    ExitCode: killed
                      ? (settings.killedExitCode ?? 137)
                      : (settings.exitCode ?? 0),
                  },
            },
          ]);
        }
      } else if (operation === "start") {
        running = true;
        settings.onStart?.();

        if (settings.overflow) {
          child.stdout.write("x".repeat(3000));
        }

        if (settings.hang || settings.overflow) {
          return;
        }

        if (!settings.wrapperOnly) {
          running = false;
        }

        stdout = "check output";
        code = settings.exitCode ?? 0;
      } else if (operation === "kill") {
        if (settings.killFails) {
          code = 1;
        } else {
          running = false;
          killed = true;
        }
      } else if (operation === "rm") {
        stdout = containerId;

        if (settings.removeFails) {
          code = 1;
        }
      }

      child.stdout.end(stdout);
      child.emit("close", code, null);
    });

    return child;
  };

  return { spawn, calls };
}

test("reports the final daemon exit code after cancellation cleanup", async () => {
  const input = fixture();
  const controller = new AbortController();

  dockerFake({
    hang: true,
    killedExitCode: 137,
    onStart: () => controller.abort(),
  });

  const result = await executeCandidateCheck({
    ...input,
    signal: controller.signal,
  });

  expect(result).toMatchObject({
    status: "cancelled",
    exitCode: 137,
    cleanupConfirmed: true,
  });
});

test("runs only a bounded pinned candidate with argument arrays and no inherited credentials", async () => {
  const input = fixture();
  const fake = dockerFake();
  const result = await executeCandidateCheck(input);
  expect(result).toMatchObject({
    status: "passed",
    exitCode: 0,
    containerId,
    cleanupConfirmed: true,
    reusable: true,
    stdout: "check output",
  });
  const create = fake.calls.find((call) => call.args[4] === "create");
  assert.isDefined(create);
  expect(create.executable).toBe(input.dockerExecutable);
  expect(create.options).toMatchObject({
    shell: false,
    env: {},
    stdio: ["ignore", "pipe", "pipe"],
  });

  for (const call of fake.calls) {
    expect(call.options.env).toEqual({});
  }

  expect(create.args[create.args.indexOf("--pull") + 1]).toBe("never");
  expect(create.args.slice(0, 4)).toEqual([
    "--config",
    expect.any(String),
    "--host",
    "unix:///var/run/docker.sock",
  ]);

  for (const pair of [
    ["--network", "none"],
    ["--cpus", "2"],
    ["--memory", "2048m"],
    ["--memory-swap", "2048m"],
    ["--pids-limit", "128"],
    ["--user", "1000:1000"],
    ["--cap-drop", "ALL"],
    ["--security-opt", "no-new-privileges"],
    ["--restart", "no"],
    ["--log-driver", "none"],
  ]) {
    assert.isDefined(pair[0]);
    const index = create.args.indexOf(pair[0]);
    expect(index).toBeGreaterThan(-1);
    expect(create.args[index + 1]).toBe(pair[1]);
  }

  expect(create.args).toContain("--read-only");
  expect(create.args.filter((arg) => arg === "--mount")).toHaveLength(1);
  expect(create.args).toContain(
    `type=bind,"source=${input.workspaceDirectory}","target=/candidate"`,
  );
  expect(create.args).toContain(
    "/tmp:rw,exec,nosuid,nodev,size=256m,mode=1777",
  );
  // A real init reaps orphans, matching hosted runners.
  expect(create.args).toContain("--init");
  expect(create.args.slice(-5)).toEqual([
    "bun",
    image,
    "run",
    "test:unit",
    "literal;$(nope)",
  ]);
  expect(create.args).not.toContain("--privileged");
  expect(create.args).not.toContain("--env-file");
  expect(result.labels).toMatchObject({
    "core.archon.executor": "candidate-check",
  });
  expect(result.labels["core.archon.attempt"]).toEqual(expect.any(String));
  expect(
    fake.calls
      .filter((call) => ["start", "kill", "rm"].includes(call.args[4]))
      .every((call) => call.args.at(-1) === containerId),
  ).toBe(true);
  expect(
    readFileSync(
      path.join(input.workspaceDirectory, "unfinished.txt"),
      "utf-8",
    ),
  ).toBe("preserve");
});

test.each(["timeout", "cancel"])(
  "confirms actual stop before removal after %s",
  async (reason) => {
    const input = fixture();
    const controller = new AbortController();

    const fake = dockerFake({
      hang: true,
      onStart: reason === "cancel" ? () => controller.abort() : undefined,
    });

    const result = await executeCandidateCheck({
      ...input,
      signal: controller.signal,
      limits: { ...input.limits, timeoutMs: 25 },
    });

    expect(result).toMatchObject({
      status: reason === "timeout" ? "timed_out" : "cancelled",
      cleanupConfirmed: true,
      reusable: true,
    });
    expect(fake.calls.map((call) => call.args[4])).toEqual([
      "create",
      "inspect",
      "start",
      "inspect",
      "inspect",
      "kill",
      "inspect",
      "rm",
    ]);
  },
);

test("does not trust an attach client's exit as workload completion", async () => {
  const fake = dockerFake({ wrapperOnly: true });
  const result = await executeCandidateCheck(fixture());
  expect(result.status).toBe("failed");
  expect(result.cleanupConfirmed).toBe(true);
  expect(fake.calls.map((call) => call.args[4])).toContain("kill");
});

test.each([
  { uncertain: true },
  { wrongLabels: true },
  { inspectError: true },
  { killFails: true, wrapperOnly: true },
  { removeFails: true },
])(
  "fails closed when cleanup or identity is uncertain: %j",
  async (settings) => {
    const fake = dockerFake(settings);
    await expect(executeCandidateCheck(fixture())).rejects.toMatchObject({
      name: "CheckCleanupError",
      receipt: { cleanupConfirmed: false, reusable: false },
    });

    expect(fake.calls.some((call) => call.args[4] === "rm")).toBe(
      settings.removeFails === true,
    );
  },
);

test("reconciles ambiguous create by generated name and labels without starting", async () => {
  const fake = dockerFake({ createFails: true });
  const result = await executeCandidateCheck(fixture());
  expect(result).toMatchObject({
    status: "failed",
    containerId,
    cleanupConfirmed: true,
  });
  expect(fake.calls.some((call) => call.args[4] === "start")).toBe(false);
  const [create, inspect] = fake.calls;
  assert.isDefined(create);
  assert.isDefined(inspect);
  expect(inspect.args.at(-1)).toBe(
    create.args[create.args.indexOf("--name") + 1],
  );
});

test("does not treat missing inspect after ambiguous create as cleanup proof", async () => {
  dockerFake({ createFails: true, uncertain: true });
  await expect(executeCandidateCheck(fixture())).rejects.toMatchObject({
    receipt: { reusable: false },
  });
});

test("bounds captured output and stops the workload on overflow", async () => {
  const fake = dockerFake({ overflow: true });
  const result = await executeCandidateCheck(fixture());
  expect(result).toMatchObject({
    status: "output_limit",
    cleanupConfirmed: true,
  });
  expect(
    Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr),
  ).toBeLessThanOrEqual(1024);
  expect(fake.calls.some((call) => call.args[4] === "kill")).toBe(true);
});

test("reports failed candidate exit separately from cleanup", async () => {
  dockerFake({ exitCode: 17 });
  const result = await executeCandidateCheck(fixture());

  expect(result).toMatchObject({
    status: "failed",
    exitCode: 17,
    reusable: true,
  });
});

test("does not create anything for a pre-aborted request", async () => {
  const controller = new AbortController();
  controller.abort();
  const fake = dockerFake();

  const result = await executeCandidateCheck({
    ...fixture(),
    signal: controller.signal,
  });

  expect(result).toMatchObject({
    status: "cancelled",
    containerId: null,
    reusable: true,
  });
  expect(fake.spawn).not.toHaveBeenCalled();
});

test.each([
  { dockerExecutable: "docker" },
  { image: "core-archon-checks:latest" },
  { command: "bun run test" },
  { command: ["--privileged"] },
  { command: [] },
  { user: "0:0" },
  { limits: { timeoutMs: Infinity } },
  { limits: { pids: 0 } },
  { limits: { cpus: 1000 } },
  { limits: { memoryMb: -1 } },
])("rejects unsafe input before Docker: %j", async (invalid) => {
  const fake = dockerFake();
  await expect(
    executeCandidateCheck({ ...fixture(), ...invalid }),
  ).rejects.toThrow(
    /Absolute Docker executable required|Operator-pinned full image ID required|Command must be a nonempty executable argument array|Non-root numeric UID:GID required|Invalid check resource limit/,
  );
  expect(fake.spawn).not.toHaveBeenCalled();
});

test("rejects roots, traversal, quotes, and paths outside the dedicated root", async () => {
  const input = fixture();
  const fake = dockerFake();

  for (const workspaceDirectory of [
    input.workspaceRoot,
    path.dirname(input.workspaceRoot),
    path.join(input.workspaceRoot, "..", "escape"),
    path.join(input.workspaceRoot, 'quote"'),
  ]) {
    await expect(
      executeCandidateCheck({ ...input, workspaceDirectory }),
    ).rejects.toThrow(
      /Workspace must be a direct disposable child|ENOENT|Absolute unambiguous disposable paths required/,
    );
  }

  expect(fake.spawn).not.toHaveBeenCalled();
});

test("rejects symlink or junction workspace escapes", async () => {
  const input = fixture();
  const link = path.join(input.workspaceRoot, "link");
  symlinkSync(
    input.workspaceDirectory,
    link,
    process.platform === "win32" ? "junction" : "dir",
  );
  const fake = dockerFake();
  await expect(
    executeCandidateCheck({ ...input, workspaceDirectory: link }),
  ).rejects.toThrow("Disposable directories must be real, not symlinks");
  expect(fake.spawn).not.toHaveBeenCalled();
});

test("disables inherited image healthchecks", async () => {
  const fake = dockerFake();
  await executeCandidateCheck(fixture());
  assert.isDefined(fake.calls[0]);
  expect(fake.calls[0].args).toContain("--no-healthcheck");
});

test("reconciles cancellation during create without starting candidate code", async () => {
  const controller = new AbortController();
  const fake = dockerFake({ onCreate: () => controller.abort() });

  const result = await executeCandidateCheck({
    ...fixture(),
    signal: controller.signal,
  });

  expect(result).toMatchObject({
    status: "cancelled",
    containerId,
    cleanupConfirmed: true,
  });
  expect(fake.calls.some((call) => call.args[4] === "start")).toBe(false);
});

test("keeps capacity blocked when cancellation cannot inspect the running workload", async () => {
  const controller = new AbortController();

  const fake = dockerFake({
    hang: true,
    inspectFailsAfterStart: true,
    onStart: () => controller.abort(),
  });

  await expect(
    executeCandidateCheck({ ...fixture(), signal: controller.signal }),
  ).rejects.toMatchObject({
    receipt: { containerId, status: "cancelled", reusable: false },
  });
  expect(fake.calls.some((call) => call.args[4] === "rm")).toBe(false);
});

test("retains cancellation arriving during final daemon readback", async () => {
  const controller = new AbortController();

  dockerFake({
    onInspect: (count) => {
      if (count === 2) {
        controller.abort();
      }
    },
  });

  const result = await executeCandidateCheck({
    ...fixture(),
    signal: controller.signal,
  });

  expect(result).toMatchObject({ status: "cancelled", cleanupConfirmed: true });
});

test("refuses image-declared additional writable volumes before starting", async () => {
  const fake = dockerFake({ extraVolume: true });
  const result = await executeCandidateCheck(fixture());
  expect(result).toMatchObject({ status: "failed", cleanupConfirmed: true });
  expect(fake.calls.some((call) => call.args[4] === "start")).toBe(false);
});

test.each([
  { wrongImage: true },
  { stateMissing: true },
  { inspectHangs: true },
  { hang: true, clientHangs: true },
])(
  "does not release capacity after uncertain daemon/client state: %j",
  async (settings) => {
    const fake = dockerFake(settings);
    const input = fixture();
    await expect(
      executeCandidateCheck({
        ...input,
        limits: { ...input.limits, timeoutMs: 25, controlTimeoutMs: 25 },
      }),
    ).rejects.toMatchObject({
      name: "CheckCleanupError",
      receipt: { reusable: false, cleanupConfirmed: false },
    });
    expect(fake.calls.some((call) => call.args[4] === "rm")).toBe(false);
  },
);

const ATTEMPT = "0f1e2d3c-4b5a-4987-8765-43210fedcba9";

test("labels every container with the caller's run, issue and attempt", async () => {
  const fake = dockerFake();

  const result = await executeCandidateCheck({
    ...fixture(),
    runId: "run-0123456789abcdef",
    issue: 12,
    attempt: ATTEMPT,
  });

  const create = fake.calls.find((call) => call.args[4] === "create");
  assert.isDefined(create);

  const labels = create.args.flatMap((arg, index) =>
    arg === "--label" ? [create.args[index + 1]] : [],
  );

  expect({ labels, name: result.containerName, status: result.status }).toEqual(
    {
      labels: [
        "core.archon.executor=candidate-check",
        `core.archon.attempt=${ATTEMPT}`,
        "core.archon.run=run-0123456789abcdef",
        "core.archon.issue=12",
      ],
      name: `core-check-${ATTEMPT}`,
      status: "passed",
    },
  );
});

test.each([
  [{ runId: "../escape" }],
  [{ issue: 0 }],
  [{ issue: "12" }],
  [{ attempt: "not-a-uuid" }],
])(
  "rejects an unusable run label %j before Docker is reached",
  async (extra) => {
    const fake = dockerFake();
    await expect(
      executeCandidateCheck({ ...fixture(), ...extra }),
    ).rejects.toThrow(/Invalid (?:run label|issue label|check attempt id)/);
    expect(fake.calls).toHaveLength(0);
  },
);

test("quotes mount targets so a comma in a writer-created path cannot add mount options", async () => {
  const input = fixture();
  const source = path.join(input.workspaceRoot, "deps,readonly=false");
  mkdirSync(source);
  const fake = dockerFake();
  await executeCandidateCheck({
    ...input,
    mounts: [
      {
        source,
        target: "/candidate/a,readonly=false/node_modules",
        readOnly: true,
      },
    ],
  });
  const create = fake.calls.find((call) => call.args[4] === "create");
  assert.isDefined(create);
  expect(create.args).toContain(
    `type=bind,"source=${
      source
    }","target=/candidate/a,readonly=false/node_modules",readonly`,
  );
});

function scratchInput(target: string) {
  const input = fixture();
  const modules = path.join(input.workspaceRoot, "clone", "node_modules");
  mkdirSync(path.join(modules, ".vite-temp"), { recursive: true });
  mkdirSync(path.join(modules, "react"));

  return {
    ...input,
    mounts: [
      { source: modules, target: "/candidate/node_modules", readOnly: true },
    ],
    scratch: [target],
  };
}

test("mounts a private scratch over a cache directory inside a read-only dependency mount", async () => {
  const fake = dockerFake();
  await executeCandidateCheck(
    scratchInput("/candidate/node_modules/.vite-temp"),
  );
  const create = fake.calls.find((call) => call.args[4] === "create");
  assert.isDefined(create);

  const at = create.args.indexOf(
    "/candidate/node_modules/.vite-temp:rw,exec,nosuid,nodev,size=256m,mode=1777",
  );

  expect(at).toBeGreaterThan(-1);
  expect(create.args[at - 1]).toBe("--tmpfs");
});

test.each([
  ["outside every read-only mount", "/candidate/src"],
  ["the dependency mount itself", "/candidate/node_modules"],
  ["a package directory, not a cache", "/candidate/node_modules/react"],
  ["a path that leaves the mount", "/candidate/node_modules/../src"],
  ["a nested cache path", "/candidate/node_modules/.vite-temp/deep"],
  ["a cache directory that does not exist", "/candidate/node_modules/.cache"],
])("refuses a scratch mount at %s", async (_name, target) => {
  const fake = dockerFake();
  await expect(executeCandidateCheck(scratchInput(target))).rejects.toThrow(
    /scratch/i,
  );
  expect(fake.calls).toHaveLength(0);
});

function listingFake(listings: string[][], { failList = false } = {}) {
  const calls: (readonly string[])[] = [];

  simulateDocker = (_executable, args) => {
    calls.push(args);

    const operation = args[4];

    if (operation !== "ps" && operation !== "rm") {
      throw new Error(`Unexpected Docker listing operation: ${operation}`);
    }

    if (operation === "ps" && !failList && listings.length === 0) {
      throw new Error("Unexpected extra Docker listing");
    }

    const child = dockerChild(() => true);

    queueMicrotask(() => {
      let stdout: string | undefined = "";
      let code = 0;

      if (operation === "ps") {
        if (failList) {
          code = 1;
        }

        stdout = (listings.shift() ?? []).join("\n");
      } else if (operation === "rm") {
        stdout = args.at(-1);
      }

      child.stdout.end(stdout);
      child.emit("close", code, null);
    });

    return child;
  };

  return { calls };
}

test("removes every container carrying the given labels and confirms none remain", async () => {
  const root = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), "archon-check-")),
  );

  roots.push(root);
  const other = "e".repeat(64);
  const fake = listingFake([[containerId, other], []]);

  const result = await removeLabeledContainers({
    dockerExecutable: path.resolve(root, "docker"),
    labels: { "core.archon.run": "run-0123456789abcdef" },
    configRoot: root,
  });

  expect({
    result,
    operations: fake.calls.map((args) => args.slice(4)),
  }).toEqual({
    result: { ok: true, found: [containerId, other], remaining: [] },
    operations: [
      [
        "ps",
        "--all",
        "--quiet",
        "--no-trunc",
        "--filter",
        "label=core.archon.run=run-0123456789abcdef",
      ],
      ["rm", "--force", "--volumes", containerId],
      ["rm", "--force", "--volumes", other],
      [
        "ps",
        "--all",
        "--quiet",
        "--no-trunc",
        "--filter",
        "label=core.archon.run=run-0123456789abcdef",
      ],
    ],
  });
});

test("reports containers that survive removal", async () => {
  const root = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), "archon-check-")),
  );

  roots.push(root);
  listingFake([[containerId], [containerId]]);

  const result = await removeLabeledContainers({
    dockerExecutable: path.resolve(root, "docker"),
    labels: { "core.archon.attempt": ATTEMPT },
    configRoot: root,
  });

  expect(result).toEqual({
    ok: false,
    found: [containerId],
    remaining: [containerId],
  });
});

test("never reports success when Docker cannot list containers", async () => {
  const root = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), "archon-check-")),
  );

  roots.push(root);
  listingFake([], { failList: true });

  const result = await removeLabeledContainers({
    dockerExecutable: path.resolve(root, "docker"),
    labels: { "core.archon.attempt": ATTEMPT },
    configRoot: root,
  });

  expect(result).toMatchObject({ ok: false, remaining: null });
});

test.each([[{}], [{ "core.archon.run": "x y" }], [{ "other.label": "x" }]])(
  "refuses a label selector it cannot scope: %j",
  async (labels) => {
    const fake = listingFake([]);
    await expect(
      removeLabeledContainers({
        dockerExecutable: fixture().dockerExecutable,
        labels,
      }),
    ).rejects.toThrow(
      "Container labels must name a factory run, issue or attempt",
    );
    expect(fake.calls).toHaveLength(0);
  },
);
