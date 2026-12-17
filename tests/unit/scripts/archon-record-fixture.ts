import { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { expect, onTestFinished, vi } from "vitest";
import { z } from "zod";

import {
  ROLE_SETTING_FILES,
  settingsDigest,
  nativeAccountDigest,
} from "../../../scripts/archon-factory/pack/.shared/identity.mjs";

type Reply = { code: number; json: unknown };

export const offlineTransport = new Error("offline transport");

type Commands = {
  raw: () => Promise<Reply>;
  get: (name: string) => Promise<object>;
  put: (
    name: string,
    value: unknown,
    options: { ifRevision: number; lease?: string },
  ) => Promise<object>;
  docker: (file: string, args: string[]) => ChildProcess;
};

const transport = vi.hoisted(() => ({
  spawn: vi.fn<(file: string, args: string[]) => ChildProcess>(),
  managed: vi.fn<() => boolean>(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Record constructs its own Archon, Docker and native identity clients without spawn injection. Simulate CLI pipe and close events without launching host executables.
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: transport.spawn,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Record verifies native identity against the absolute machine policy directory with no configurable root. Isolate that probe while retaining all real artifact reads and writes.
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();

  return {
    ...fs,
    existsSync: (file: import("node:fs").PathLike) =>
      file === "/etc/claude-code" ? transport.managed() : fs.existsSync(file),
  };
});

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");

function save(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

export function recordFixture({
  root,
  artifacts,
  runId,
  owner,
  assignment,
  now,
}: {
  root: string;
  artifacts: string;
  runId: string;
  owner: string;
  assignment: string;
  now: string;
}) {
  const base = root.replaceAll("\\", "/").replace(/^[A-Za-z]:/, "");
  expect(path.resolve(base)).toBe(path.resolve(root));
  const home = `${base}/native`;
  const profile = `${base}/profile`;
  const control = `${base}/control`;
  const archonHome = `${base}/engine`;
  const identity = { owner, profile, provider: "claude", home };

  const auth = {
    loggedIn: true,
    authMethod: "claude.ai",
    apiProvider: "firstParty",
    subscriptionType: "team",
    configDirectory: profile,
    email: "operator@example.invalid",
    orgId: "fixture",
  };

  const accountDigest = nativeAccountDigest(auth, profile);

  const binary = (file: string) => {
    save(file, "fixture");

    return { path: file, sha256: digest("fixture") };
  };

  const cli = binary(`${base}/cli`);
  const launcher = binary(`${base}/launcher`);
  const node = binary(`${base}/node`);
  const archon = binary(`${base}/archon`);
  const provider = binary(`${archonHome}/plugins/archon-provider-claude`);

  const roleFiles = Object.fromEntries(
    ROLE_SETTING_FILES.map((file: string) => [file, "{}"]),
  );

  for (const file of ROLE_SETTING_FILES) {
    save(`${control}/${file}`, "{}");
  }

  const archonHomeConfig = `${archonHome}/config.yaml`;
  save(archonHomeConfig, "{}");
  const settings = settingsDigest(roleFiles, { managed: {}, archonHome: "{}" });
  const policyRevision = "c".repeat(64);

  const profileDigest = digest(
    JSON.stringify({
      ...identity,
      accountDigest,
      policyRevision,
      settings,
      binaries: [cli, launcher, node, archon, provider],
    }),
  );

  save(
    `${control}/.archon/core-factory-release.json`,
    JSON.stringify({
      nativeIdentity: { ...identity, accountDigest },
      policyRevision,
      settingsDigest: settings,
      claudeBinary: cli.path,
      claudeBinarySha256: cli.sha256,
      claudeLauncher: launcher,
      node,
      archon,
      plugins: { provider },
      settingsInputs: {
        archonHomeConfig,
        managedPolicy: { dir: "/etc/claude-code" },
      },
    }),
  );
  const secretFile = `${base}/signing-fixture`;
  save(
    secretFile,
    `CORE_FACTORY_SIGNING_SECRET=whsec_${Buffer.alloc(32, 7).toString("base64")}`,
  );
  const docker = `${base}/operator-docker`;
  const config = `${base}/factory.json`;
  save(
    config,
    JSON.stringify({
      version: 1,
      root: base,
      nativeIdentity: identity,
      repository: {
        slug: "fixture/core",
        remote: "fixture",
        targetBranch: "develop",
        mergeMethod: "squash",
      },
      archon: {
        executable: archon.path,
        home: archonHome,
        hostId: "fixture",
        serviceHome: home,
        port: 8123,
      },
      git: {
        executable: `${base}/git`,
        authorName: "Fixture",
        authorEmail: "fixture@example.invalid",
      },
      github: { executable: `${base}/gh`, configDir: base },
      owners: { [owner]: { profile, githubLogin: "fixture" } },
      executor: { docker, image: `sha256:${"a".repeat(64)}` },
      defaultEndState: "PR_READY",
      webhooks: { secretFile },
    }),
  );

  for (const name of Object.keys(process.env)) {
    if (
      /^(?:ANTHROPIC_|CLAUDE_|NODE_OPTIONS$|BUN_OPTIONS$|XDG_CONFIG_HOME$|IS_SANDBOX$)/.test(
        name,
      )
    ) {
      vi.stubEnv(name, undefined);
    }
  }

  vi.stubEnv("CORE_FACTORY_CONFIG", config);
  vi.stubEnv("ARCHON_CLI_COMMAND", JSON.stringify([archon.path]));
  vi.stubEnv("ARCHON_HOME", archonHome);
  vi.stubEnv("HOME", home);
  vi.stubEnv("CLAUDE_CONFIG_DIR", profile);
  vi.stubEnv("WORKFLOW_ID", runId);
  vi.stubEnv("ARTIFACTS_DIR", artifacts);
  vi.stubEnv("INPUTS_ISSUE", "12");
  vi.stubEnv("INPUTS_ASSIGNMENT", assignment);
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  const errors: unknown[] = [];

  const fire = vi.fn((url: string, options: RequestInit) => {
    if (
      url !== "http://127.0.0.1:8123/webhooks/sources/core-factory-deliver-1" ||
      options.method !== "POST" ||
      options.body !== JSON.stringify({ issue: "12", assignment }) ||
      !new Headers(options.headers).get("webhook-signature")?.startsWith("v1,")
    ) {
      errors.push("Unexpected webhook");
      throw new Error("Unexpected webhook");
    }

    return Promise.resolve(Response.json({ accepted: true }));
  });

  vi.stubGlobal("fetch", fire);
  const emit = vi.fn<(body: { outcome: string }) => void>();
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    emit(
      z
        .looseObject({ outcome: z.string() })
        .parse(JSON.parse(chunk.toString())),
    );

    return true;
  });
  transport.managed.mockReset().mockReturnValue(false);
  const details = vi.fn<() => void>();
  const login = vi.fn<() => void>();
  const pending: Promise<void>[] = [];

  onTestFinished(async () => {
    await Promise.all(pending);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    expect(errors).toEqual([]);
    expect(
      transport.spawn.mock.results.every(({ type }) => type === "return"),
    ).toBe(true);
    expect(
      fire.mock.settledResults.every(({ type }) => type === "fulfilled"),
    ).toBe(true);
    expect(details).toHaveBeenCalledOnce();
    expect(transport.managed).toHaveBeenCalledTimes(fire.mock.calls.length);
    expect(login).toHaveBeenCalledTimes(fire.mock.calls.length);
    expect(fire.mock.results.every(({ type }) => type === "return")).toBe(true);
  });

  function connect(commands: Commands) {
    async function dispatch(
      file: string,
      args: string[],
      input: string,
    ): Promise<Reply> {
      if (
        file === cli.path &&
        isDeepStrictEqual(args, ["auth", "status", "--json"]) &&
        !input
      ) {
        login();

        return { code: 0, json: auth };
      }

      if (file !== archon.path) {
        throw new Error("Unexpected executable");
      }

      if (
        isDeepStrictEqual(args, [
          "workflow",
          "get",
          runId,
          "--json",
          "--verbose",
          "--events",
        ]) &&
        !input
      ) {
        details();

        return await commands.raw();
      }

      const [scope, action, name, flag, revision, lease] = args;

      if (
        scope !== "state" ||
        (name !== "core/issues/12" &&
          name !== "core/factory" &&
          name !== "core/reservations")
      ) {
        throw new Error("Unexpected state command");
      }

      if (action === "get" && args.length === 3 && !input) {
        return { code: 0, json: await commands.get(name) };
      }

      if (
        action === "put" &&
        name === "core/issues/12" &&
        flag === "--if-revision" &&
        revision &&
        /^\d+$/.test(revision) &&
        (args.length === 5 ||
          (args.length === 6 && lease === "--release-lease"))
      ) {
        const value: unknown = JSON.parse(input);

        return {
          code: 0,
          json: await commands.put(name, value, {
            ifRevision: Number(revision),
            ...(lease && { lease: "release" }),
          }),
        };
      }

      throw new Error("Unexpected write");
    }

    transport.spawn.mockReset().mockImplementation((file, args) => {
      if (file === docker) {
        const [flag, directory, host, socket, action] = args;
        const filters = args.slice(8);

        const validList =
          action === "ps" &&
          isDeepStrictEqual(args.slice(5, 8), [
            "--all",
            "--quiet",
            "--no-trunc",
          ]) &&
          filters.length === 8 &&
          filters.every((arg, i) => i % 2 !== 0 || arg === "--filter") &&
          filters.includes("label=core.archon.executor=candidate-check") &&
          filters.includes(`label=core.archon.run=${runId}`) &&
          filters.includes("label=core.archon.issue=12") &&
          filters.some((arg) =>
            /^label=core\.archon\.attempt=[0-9a-f-]{36}$/.test(arg),
          );

        const validRemoval =
          action === "rm" &&
          isDeepStrictEqual(args.slice(5), [
            "--force",
            "--volumes",
            "a".repeat(64),
          ]);

        if (
          flag !== "--config" ||
          !directory ||
          !existsSync(path.join(directory, "config.json")) ||
          host !== "--host" ||
          socket !== "unix:///var/run/docker.sock" ||
          !(validList || validRemoval)
        ) {
          throw new Error("Unexpected cleanup command");
        }

        return commands.docker(file, args);
      }

      const child = Object.assign(new ChildProcess(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      });

      const input: Buffer[] = [];
      child.stdin.on("data", (chunk: Buffer) => {
        input.push(chunk);
      });

      async function run() {
        try {
          const { code, json } = await dispatch(
            file,
            args,
            Buffer.concat(input).toString("utf-8"),
          );

          child.stdout.end(JSON.stringify(json));
          child.stderr.end();
          child.emit("close", code, null);
        } catch (error) {
          if (error !== offlineTransport) {
            errors.push(error);
          }

          child.emit("error", error);
        }
      }

      child.stdin.on("end", () => {
        pending.push(run());
      });

      return child;
    });
  }

  function checkSuccessor() {
    expect(existsSync(path.join(root, "runs", runId, "successor.json"))).toBe(
      fire.mock.calls.length === 1,
    );
  }

  return { profileDigest, fire, emit, connect, checkSuccessor };
}
