import { ChildProcess } from "node:child_process";
import type { SpawnOptions } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { vi } from "vitest";
import { scopeDigest } from "../../../scripts/archon-factory/pack/select/scripts/intake-logic.mjs";
import type { EligibilityInput } from "../../../scripts/archon-factory/pack/.shared/eligibility";

import {
  MANAGED_POLICY_DIR,
  ROLE_SETTING_FILES,
  nativeAccountDigest,
  settingsDigest,
} from "../../../scripts/archon-factory/pack/.shared/identity.mjs";

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export function factoryPath(directory: string) {
  const normalized = directory
    .split(path.sep)
    .join("/")
    .replace(/^[A-Za-z]:/, "");

  if (
    !path.posix.isAbsolute(normalized) ||
    path.resolve(normalized) !== path.resolve(directory)
  ) {
    throw new Error("Factory fixture must resolve to its temporary directory");
  }

  return normalized;
}

const linuxFlags = {
  O_RDONLY: 0,
  O_RDWR: 2,
  O_CREAT: 64,
  O_EXCL: 128,
  O_NONBLOCK: 2048,
  O_DIRECTORY: 65_536,
  O_NOFOLLOW: 131_072,
};

export function factoryStorage() {
  const mounts = vi.fn<() => void>();

  const probe = vi
    .fn<(directory: string) => Promise<void>>()
    .mockResolvedValue(undefined);

  const directories = new Map<string, bigint>();
  const descriptors = new Map<number, string>();
  const files = new Map<string, Buffer>();
  let descriptor = 0;

  function provision(paths: string[]) {
    directories.clear();

    for (const target of paths) {
      let dir = target;

      while (!directories.has(dir)) {
        directories.set(dir, BigInt(directories.size + 1));
        dir = path.posix.dirname(dir);
      }
    }
  }

  function resolve(filename: string) {
    const anchor = /^\/proc\/self\/fd\/(\d+)(?:\/(.+))?$/.exec(filename);

    if (!anchor) {
      return filename;
    }

    const directory = descriptors.get(Number(anchor[1]));

    if (!directory) {
      throw new Error("Unknown storage descriptor");
    }

    return path.posix.join(directory, anchor[2] ?? "");
  }

  function stat(name: string) {
    const bytes = files.get(name);
    const ino = directories.get(name);

    if (ino === undefined && !bytes) {
      throw new Error(`Missing fixture path: ${name}`);
    }

    return {
      ino: ino ?? BigInt(directories.size + 1),
      dev: 1n,
      nlink: 1n,
      size: BigInt(bytes?.length ?? 0),
      isDirectory: () => directories.has(name),
      isFile: () => files.has(name),
      isSymbolicLink: () => false,
    };
  }

  const io = {
    lstat: async (filename: string) => stat(resolve(filename)),
    async statfs(filename: string) {
      if (!directories.has(resolve(filename))) {
        throw new Error("Missing fixture directory");
      }

      return {
        type: 1n,
        bsize: 4096n,
        blocks: 32n,
        bfree: 16n,
        bavail: 8n,
        files: 100n,
        ffree: 20n,
      };
    },
    async open(filename: string, flags: number) {
      const name = resolve(filename);

      if ((flags & linuxFlags.O_CREAT) !== 0) {
        if (!/\/\.archon-storage-[0-9a-f]{32}$/.test(name) || files.has(name)) {
          throw new Error("Unexpected storage probe");
        }

        await probe(path.posix.dirname(name));
        files.set(name, Buffer.alloc(0));
      } else if (storage.corrupt) {
        files.get(name)?.fill(0);
      }

      stat(name);
      const fd = ++descriptor;
      descriptors.set(fd, name);

      return {
        fd,
        stat: async () => stat(name),
        async sync() {
          stat(name);
        },
        close: async () => {
          descriptors.delete(fd);
        },
        async write(
          buffer: Buffer,
          offset: number,
          length: number,
          position: number,
        ) {
          if (position !== 0 || !files.has(name)) {
            throw new Error("Unexpected probe write");
          }

          files.set(
            name,
            Buffer.from(buffer.subarray(offset, offset + length)),
          );

          return { bytesWritten: length };
        },
        async read(
          buffer: Buffer,
          offset: number,
          length: number,
          position: number,
        ) {
          const bytes = files.get(name);

          if (!bytes) {
            throw new Error("Missing storage probe");
          }

          const bytesRead = bytes.copy(
            buffer,
            offset,
            position,
            position + length,
          );

          return { bytesRead };
        },
      };
    },
    async unlink(filename: string) {
      if (!files.delete(resolve(filename))) {
        throw new Error("Missing storage probe");
      }
    },
  };

  function assertClean() {
    if (files.size !== 0 || descriptors.size !== 0) {
      throw new Error("Storage guard left an open descriptor or probe");
    }
  }

  const storage = { mounts, probe, provision, io, assertClean, corrupt: false };

  return storage;
}

export async function loadFactoryHost(
  storage?: ReturnType<typeof factoryStorage>,
) {
  // oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Isolate the fixed managed-policy path and record both mount snapshots during verification. The entry points take neither input.
  vi.doMock("node:fs", async (original) => {
    const fs = await original<typeof import("node:fs")>();

    return {
      ...fs,
      constants: { ...fs.constants, ...linuxFlags },
      existsSync(file: Parameters<typeof fs.existsSync>[0]) {
        return file !== MANAGED_POLICY_DIR && fs.existsSync(file);
      },
      readFileSync(
        file: import("node:fs").PathOrFileDescriptor,
        options?: BufferEncoding,
      ) {
        if (file === "/proc/self/mountinfo") {
          if (!storage) {
            throw new Error("Unexpected mount read");
          }

          storage.mounts();

          return "1 1 8:1 / / rw - ext4 /dev/fixture rw\n";
        }

        return options === undefined
          ? fs.readFileSync(file)
          : fs.readFileSync(file, options);
      },
    };
  });

  try {
    await import("../../../scripts/archon-factory/pack/.shared/identity.mjs");

    if (!storage) {
      return;
    }

    // oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The guard captures descriptor I/O at import. Keep probes in memory and control creation and readback before the conditional write.
    vi.doMock("node:fs/promises", () => storage.io);
    const host = process;

    try {
      vi.stubGlobal("process", { ...host, platform: "linux" });
      await import("../../../scripts/archon-factory/pack/.shared/storage-policy.mjs");
    } finally {
      vi.stubGlobal("process", host);
      vi.doUnmock("node:fs/promises");
    }
  } finally {
    vi.doUnmock("node:fs");
  }
}

export function storageDirectories(
  root: string,
  runId: string,
  home: string,
  artifacts: string,
) {
  return [
    home,
    `${home}/workspaces`,
    root,
    `${root}/runs`,
    `${root}/runs/${runId}`,
    `${root}/issues`,
    `${root}/views`,
    `${root}/locks`,
    `${root}/mirror.git`,
    `${root}/cache`,
    artifacts,
  ];
}

export function storagePolicy() {
  const reserve = { minAvailableBytes: 1, minAvailableInodes: 1 };

  return {
    version: 1,
    reserves: {
      state: { ...reserve },
      artifacts: { ...reserve },
      checkout: { ...reserve },
      cache: { ...reserve },
    },
  };
}

export function factoryConfig(directory: string) {
  const root = factoryPath(directory);
  const profile = `${root}/service/.claude`;

  return {
    version: 1,
    root,
    limits: { admittedIssues: 2 },
    repository: {
      slug: "Asymmetric-al/core",
      targetBranch: "develop",
      remote: "https://example.invalid/core.git",
      mergeMethod: "merge",
    },
    archon: {
      serviceHome: `${root}/service`,
      home: `${root}/native`,
      executable: `${root}/bin/archon`,
      hostId: "fixture",
      port: 3190,
    },
    git: {
      executable: "/fixture/bin/git",
      authorName: "Fixture",
      authorEmail: "fixture@example.invalid",
    },
    github: { executable: "/fixture/bin/gh", configDir: `${root}/gh` },
    executor: {
      docker: "/fixture/bin/docker",
      image: `sha256:${"f".repeat(64)}`,
    },
    owners: { conrad: { profile, githubLogin: "conrad" } },
    nativeIdentity: { provider: "claude", owner: "conrad", profile },
    defaultEndState: "PR_READY",
    storage: storagePolicy(),
  };
}

export async function prepareIdentity(
  config: ReturnType<typeof factoryConfig>,
  runId: string,
  storage?: ReturnType<typeof factoryStorage>,
) {
  await loadFactoryHost(storage);
  const { root, archon, nativeIdentity } = config;
  const { profile } = nativeIdentity;
  const control = `${root}/control`;

  const account = {
    loggedIn: true,
    authMethod: "claude.ai",
    apiProvider: "firstParty",
    subscriptionType: "team",
    configDirectory: profile,
    email: "fixture@example.invalid",
    orgId: "fixture-team",
  };

  const identity = {
    owner: nativeIdentity.owner,
    profile,
    provider: nativeIdentity.provider,
    home: archon.serviceHome,
  };

  const accountDigest = nativeAccountDigest(account, profile);

  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };

  const files = Object.fromEntries(
    ROLE_SETTING_FILES.map((name) => {
      write(`${control}/${name}`, "{}");

      return [name, "{}"];
    }),
  );

  const settings = settingsDigest(files, { managed: {}, archonHome: "{}" });
  const archonHomeConfig = `${archon.home}/config.yaml`;
  write(archonHomeConfig, "{}");

  function binary(file: string) {
    const contents = `${path.basename(file)} fixture`;
    write(file, contents);

    return { path: file, sha256: sha256(contents) };
  }

  const claude = binary(`${root}/bin/claude`);
  const launcher = binary(`${root}/bin/launcher`);
  const node = binary(`${root}/bin/node`);
  const engine = binary(archon.executable);
  const provider = binary(`${archon.home}/plugins/archon-provider-claude`);
  const policyRevision = "c".repeat(64);

  const release = {
    policyRevision,
    settingsDigest: settings,
    settingsInputs: {
      managedPolicy: { dir: MANAGED_POLICY_DIR },
      archonHomeConfig,
    },
    nativeIdentity: { ...identity, accountDigest },
    claudeBinary: claude.path,
    claudeBinarySha256: claude.sha256,
    claudeLauncher: launcher,
    node,
    archon: engine,
    plugins: { provider },
  };

  const profileDigest = sha256(
    JSON.stringify({
      ...identity,
      accountDigest,
      policyRevision,
      settings,
      binaries: [claude, launcher, node, engine, provider],
    }),
  );

  write(
    `${control}/.archon/core-factory-release.json`,
    JSON.stringify(release),
  );
  const configFile = `${root}/config.json`;
  write(configFile, JSON.stringify(config));

  for (const name of Object.keys(process.env)) {
    if (
      /^(?:ANTHROPIC_|CLAUDE_|NODE_OPTIONS$|BUN_OPTIONS$|XDG_CONFIG_HOME$|IS_SANDBOX$)/.test(
        name,
      )
    ) {
      vi.stubEnv(name, undefined);
    }
  }

  vi.stubEnv("HOME", archon.serviceHome);
  vi.stubEnv("CLAUDE_CONFIG_DIR", profile);
  vi.stubEnv("ARCHON_HOME", archon.home);
  vi.stubEnv("WORKFLOW_ID", runId);
  vi.stubEnv("CORE_FACTORY_CONFIG", configFile);
  vi.stubEnv("ARCHON_CLI_COMMAND", JSON.stringify([archon.executable]));
  const binding = { ...nativeIdentity, profileDigest };

  return { binding, account, claude: claude.path, configFile, control };
}

export type Reply = { code: number; stdout?: string };

export function replayCommand(
  unexpected: string[],
  respond: (
    file: string,
    args: string[],
    options: SpawnOptions,
    body: string,
  ) => Promise<Reply | null>,
) {
  return (file: string, args: string[], options: SpawnOptions) => {
    const child = Object.assign(new ChildProcess(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });

    let body = "";
    child.stdin.setEncoding("utf-8");
    child.stdin.on("data", (chunk: string) => {
      body += chunk;
    });

    const failed = () => {
      unexpected.push([file, ...args].join(" "));
      child.emit("close", 2, null);
    };

    child.stdin.once("finish", () => {
      void respond(file, args, options, body)
        .then((reply) => {
          if (!reply) {
            failed();

            return false;
          }

          child.stdout.end(reply.stdout ?? "");
          child.stderr.end();

          return child.emit("close", reply.code, null);
        })
        .catch(failed);
    });

    return child;
  };
}

export async function setupAdmission(directory: string, runId: string) {
  const config = factoryConfig(directory);
  const { root } = config;
  const artifacts = `${root}/artifacts/${runId}`;

  const targets = storageDirectories(
    root,
    runId,
    config.archon.home,
    artifacts,
  );

  mkdirSync(path.posix.join(root, "runs", runId), { recursive: true });
  const storage = factoryStorage();
  storage.provision(targets);
  const identity = await prepareIdentity(config, runId, storage);
  vi.stubEnv("ARTIFACTS_DIR", artifacts);
  const scope = { v: 1, owner: "conrad", issues: [12], endState: "PR_READY" };

  const issue = {
    number: 12,
    state: "open",
    title: "Fixture",
    body: "Shared areas: shared-ui",
    created_at: "2026-11-01T00:00:00Z",
    html_url: "https://github.com/Asymmetric-al/core/issues/12",
  };

  const contextRevision = sha256(
    JSON.stringify({
      issue,
      comments: [],
      native: [],
      dependencies: [],
      governing: [],
      problems: [],
    }),
  );

  const unexpected: string[] = [];
  const put = vi.fn<(args: string[], body: unknown) => void>();
  const verify = vi.fn<(options: SpawnOptions) => void>();
  const authenticate = vi.fn<() => void>();
  const observe = vi.fn<() => void>();
  const read = vi.fn<(name: string) => void>();
  const routes = vi.fn<(route: string) => void>();

  const spawn = replayCommand(unexpected, async (file, args, options, body) => {
    const command = args.join(" ");

    if (
      file === identity.claude &&
      command === "auth status --json" &&
      options.cwd === identity.control &&
      options.env?.CLAUDE_CONFIG_DIR === identity.binding.profile &&
      options.env.HOME === config.archon.serviceHome
    ) {
      verify(options);

      return { code: 0, stdout: JSON.stringify(identity.account) };
    }

    if (
      file === config.github.executable &&
      command === "auth token --hostname github.com" &&
      options.env?.GH_CONFIG_DIR === config.github.configDir
    ) {
      authenticate();

      return { code: 0, stdout: "fixture-token" };
    }

    if (file !== config.archon.executable) {
      return null;
    }

    if (command === "state list --prefix core/issues/ --values") {
      observe();

      return { code: 0, stdout: JSON.stringify({ documents: [] }) };
    }

    if (command === "state put core/issues/12 --if-revision 1") {
      put(args, JSON.parse(body));

      return { code: 1 };
    }

    const documents = new Map<string, object | null>([
      ["core/scope", scope],
      ["core/factory", { v: 1, mode: "run", intake: "open" }],
      ["core/reservations", { v: 1, areas: {} }],
      ["core/issues/12", null],
    ]);

    const name = args[2];

    if (name && command === `state get ${name}` && documents.has(name)) {
      read(name);

      return {
        code: 0,
        stdout: JSON.stringify({
          name,
          value: documents.get(name),
          revision: 1,
        }),
      };
    }

    return null;
  });

  const api = "https://api.github.com/repos/Asymmetric-al/core/";
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (
      init.method === "GET" &&
      url.startsWith(api) &&
      new Headers(init.headers).get("authorization") === "Bearer fixture-token"
    ) {
      const route = url.slice(api.length);
      routes(route);

      if (route === "issues/12") {
        return Response.json(issue);
      }

      if (
        [
          "pulls?state=open&per_page=100",
          "issues/12/dependencies/blocked_by?per_page=100",
          "issues/12/comments?per_page=100",
        ].includes(route)
      ) {
        return Response.json([]);
      }
    }

    unexpected.push(`${init.method} ${url}`);

    return new Response(null, { status: 400 });
  });

  return {
    config,
    artifacts,
    targets,
    storage,
    identity,
    scope,
    contextRevision,
    unexpected,
    put,
    verify,
    authenticate,
    observe,
    read,
    routes,
    spawn,
  };
}

export function writeEligibility(
  state: Awaited<ReturnType<typeof setupAdmission>>,
  runId: string,
) {
  const revision = scopeDigest(state.scope);

  const input: EligibilityInput = {
    scope: { revision, approvedIssueIds: ["#12"] },
    items: {
      "#12": {
        status: "found",
        value: {
          id: "#12",
          contextRevision: state.contextRevision,
          eligibleSinceMs: 1,
          dependenciesReconciled: true,
          dependencies: [],
          evidence: [],
          admission: {
            hold: "clear",
            owner: "clear",
            sharedArea: "clear",
            resources: "clear",
          },
        },
      },
    },
  };

  const runDir = path.join(state.config.root, "runs", runId);
  const admissionFile = path.join(runDir, "admission.json");
  writeFileSync(
    path.join(runDir, "eligibility.json"),
    JSON.stringify({
      frontier: ["#12"],
      scopeRevision: revision,
      scopeDocumentRevision: 1,
      input,
    }),
  );

  return admissionFile;
}
