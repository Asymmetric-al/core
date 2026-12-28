import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, assert, describe, expect, it } from "vitest";
import { z } from "zod";

import claude from "../../../.claude/settings.json" with { type: "json" };
import manifest from "../../../package.json" with { type: "json" };
import components from "../../../packages/ui/components.json" with { type: "json" };
import snapshot from "../../../scripts/shadcn/mcp-snapshot.json" with { type: "json" };

import {
  SHADCN_MCP_PACKAGE,
  discoveryServer,
  installedShadcnCli,
  registryEnvironment,
  shadcnMcpSpawnSpec,
} from "../../../scripts/shadcn/mcp.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const launcher = "scripts/shadcn/mcp.mjs";

function read(relativePath: string) {
  return readFileSync(path.join(repoRoot, relativePath), "utf-8");
}

const pinned = manifest.devDependencies.shadcn;

function initialize(id: number, protocolVersion: string) {
  return {
    jsonrpc: "2.0",
    id,
    method: "initialize",
    params: {
      protocolVersion,
      clientInfo: { name: "core-test", version: "1" },
      capabilities: {},
    },
  };
}

function frames(messages: object[]) {
  return messages.map((message) => `${JSON.stringify(message)}\n`).join("");
}

const reply = z.looseObject({ id: z.union([z.number(), z.string()]) });

function repliesById(stdout: string) {
  return stdout
    .trim()
    .split("\n")
    .map((line) => reply.parse(JSON.parse(line)))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

const initialized = { jsonrpc: "2.0", method: "notifications/initialized" };
const list = { jsonrpc: "2.0", id: "list", method: "tools/list" };

function request(
  id: number,
  method: string,
  params?:
    | { level: string }
    | { name: string; arguments: Record<string, never> },
) {
  return { jsonrpc: "2.0", id, method, params };
}

describe("shadcn MCP discovery", () => {
  it("keeps direct startup for missing installs and stale snapshots", () => {
    expect(discoveryServer(null, snapshot)).toBeNull();
    expect(discoveryServer(installedShadcnCli(), null)).toBeNull();
    expect(
      discoveryServer(installedShadcnCli(), { ...snapshot, version: "0.0.1" }),
    ).toBeNull();
    expect(
      discoveryServer(installedShadcnCli(), { ...snapshot, list: {} }),
    ).toBeNull();
  });

  it("negotiates unsupported versions and lists tools without launching Node", () => {
    const stdout = execFileSync("bun", [launcher], {
      cwd: repoRoot,
      encoding: "utf-8",
      env: {
        ...process.env,
        NODE_OPTIONS: "--require=unexpected-shadcn-start",
      },
      input: frames([initialize(0, "2099-01-01"), initialized, list]),
      timeout: 30_000,
    });

    expect(repliesById(stdout)).toEqual([
      { jsonrpc: "2.0", id: 0, result: snapshot.initialize },
      { jsonrpc: "2.0", id: "list", result: snapshot.list },
    ]);
  });

  it("matches the pinned CLI through discovery, first tool use, errors and EOF", () => {
    const cli = installedShadcnCli();
    assert.isNotNull(cli);

    const input = frames([
      request(1, "server/discover"),
      initialize(2, "2025-11-25"),
      initialize(3, "2024-10-07"),
      initialize(4, "2099-01-01"),
      initialized,
      list,
      request(5, "ping"),
      request(6, "resources/list"),
      request(7, "resources/templates/list"),
      request(8, "prompts/list"),
      request(9, "unknown"),
      request(10, "logging/setLevel", { level: "warning" }),
      request(11, "logging/setLevel", { level: "invalid" }),
      request(12, "tools/call", { name: "get_audit_checklist", arguments: {} }),
      request(13, "tools/call", { name: "unknown", arguments: {} }),
      request(14, "ping"),
    ]);

    const options = { input, encoding: "utf-8", timeout: 90_000 } as const;

    const direct = repliesById(
      execFileSync(process.execPath, [cli, "mcp"], {
        ...options,
        cwd: path.join(repoRoot, "packages/ui"),
      }),
    );

    expect(snapshot.version).toBe(pinned);
    expect(direct).toHaveLength(15);
    expect(direct.find(({ id }) => id === 2)?.result).toEqual(
      snapshot.initialize,
    );
    expect(direct.find(({ id }) => id === "list")?.result).toEqual(
      snapshot.list,
    );

    const launched = execFileSync("bun", [launcher], {
      ...options,
      cwd: repoRoot,
    });

    expect(repliesById(launched)).toEqual(direct);
  }, 200_000);
});

const cliBin = z.union([
  z.string().transform((shadcn) => ({ shadcn })),
  z.object({ shadcn: z.string() }),
]);

const studioParams = {
  email: `\${SHADCN_STUDIO_EMAIL}`,
  license_key: `\${SHADCN_STUDIO_LICENSE_KEY}`,
};

describe("shadcn MCP launcher", () => {
  const env = { SHADCN_STUDIO_EMAIL: "owner@example.test" };

  const options = {
    cwd: path.join(repoRoot, "packages/ui"),
    env,
    shell: false,
    stdio: "inherit",
  };

  it("takes its pin from the root devDependency", () => {
    expect(SHADCN_MCP_PACKAGE).toBe(`shadcn@${pinned}`);
  });

  it("runs the workspace-installed CLI from the components.json directory", () => {
    const entry = path.join(repoRoot, "node_modules/shadcn/dist/index.js");
    expect(
      shadcnMcpSpawnSpec({
        env,
        execPath: "/opt/bun/bin/bun",
        versions: { ...process.versions, bun: "1.4.3" },
        installedCli: entry,
      }),
    ).toEqual({ command: "node", args: [entry, "mcp"], options });
  });

  it("falls back to bun x with the same pin before dependencies are installed", () => {
    expect(
      shadcnMcpSpawnSpec({
        env,
        execPath: "/opt/bun/bin/bun",
        versions: { ...process.versions, bun: "1.4.3" },
        installedCli: null,
      }),
    ).toEqual({
      command: "/opt/bun/bin/bun",
      args: ["x", SHADCN_MCP_PACKAGE, "mcp"],
      options,
    });
  });

  it("falls back to bun on PATH when started by another runtime", () => {
    const spec = shadcnMcpSpawnSpec({
      env: {},
      execPath: "/usr/bin/node",
      versions: { ...process.versions, bun: undefined, node: "24.0.0" },
      installedCli: null,
    });

    expect(spec.command).toBe("bun");
    expect(spec.args).toEqual(["x", SHADCN_MCP_PACKAGE, "mcp"]);
  });
});

describe("installed shadcn CLI detection", () => {
  let fixture: string | undefined;

  afterEach(() => {
    if (fixture) {
      rmSync(fixture, { recursive: true, force: true });
    }

    fixture = undefined;
  });

  function installed(
    pkg: { version: string; bin: z.input<typeof cliBin> },
    entryFile?: string,
  ) {
    fixture = mkdtempSync(path.join(os.tmpdir(), "shadcn-cli-"));
    writeFileSync(path.join(fixture, "package.json"), JSON.stringify(pkg));

    if (entryFile) {
      mkdirSync(path.dirname(path.join(fixture, entryFile)), {
        recursive: true,
      });
      writeFileSync(path.join(fixture, entryFile), "");
    }

    return fixture;
  }

  it("uses the declared bin in string or object form", () => {
    for (const bin of ["dist/cli.js", { shadcn: "dist/cli.js" }]) {
      const dir = installed({ version: pinned, bin }, "dist/cli.js");
      expect(installedShadcnCli(dir)).toBe(path.join(dir, "dist/cli.js"));
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects a stale version, a missing entry file, or no package", () => {
    const stale = installed({ version: "0.0.1", bin: "a.js" }, "a.js");
    expect(installedShadcnCli(stale)).toBeNull();
    rmSync(stale, { recursive: true, force: true });
    const missing = installed({ version: pinned, bin: "a.js" });
    expect(installedShadcnCli(missing)).toBeNull();
    expect(installedShadcnCli(path.join(missing, "absent"))).toBeNull();
  });

  it.skipIf(!existsSync(path.join(repoRoot, "node_modules/shadcn")))(
    "resolves the real workspace install from its manifest",
    () => {
      const dir = path.join(repoRoot, "node_modules/shadcn");

      const { bin } = z
        .object({ bin: cliBin })
        .parse(
          JSON.parse(readFileSync(path.join(dir, "package.json"), "utf-8")),
        );

      const entry = path.join(dir, bin.shadcn);
      expect(installedShadcnCli()).toBe(entry);
      expect(existsSync(entry)).toBe(true);
    },
  );
});

describe("registry environment", () => {
  const shadcnSection = /^\[mcp_servers\.shadcn\]\r?\n([\s\S]*?)(?=^\[)/m;

  const fixtureComponents = JSON.stringify({
    style: "base-maia",
    registries: {
      "@a": { url: "https://a.test/{name}", params: { key: `\${A_KEY}` } },
      "@b": { headers: { Authorization: `Bearer \${B_TOKEN}` } },
    },
  });

  it("fills only missing registry names from the root .env.local", () => {
    expect(
      registryEnvironment({
        env: { A_KEY: "from-env", PATH: "/bin" },
        envFile: 'A_KEY=from-file\nB_TOKEN="file token"\nSTRIPE_SECRET_KEY=x\n',
        components: fixtureComponents,
      }),
    ).toEqual({ A_KEY: "from-env", B_TOKEN: "file token", PATH: "/bin" });
  });

  it("passes the environment through when there is no .env.local", () => {
    const env = { A_KEY: "from-env" };
    expect(
      registryEnvironment({
        env,
        envFile: null,
        components: fixtureComponents,
      }),
    ).toEqual(env);
  });

  it("is the shadcn entry for every agent client, never npx", () => {
    expect(JSON.parse(read(".mcp.json"))).toHaveProperty(
      ["mcpServers", "shadcn"],
      {
        command: "bun",
        args: [launcher],
      },
    );
    // Cursor documents no stdio cwd, so it passes the project root explicitly.
    expect(JSON.parse(read(".cursor/mcp.json"))).toHaveProperty(
      ["mcpServers", "shadcn"],
      {
        command: "bun",
        args: [`\${workspaceFolder}/${launcher}`],
      },
    );

    const codex = read(".codex/config.toml");

    const section = shadcnSection.exec(codex)?.[1];
    assert.isDefined(section);

    expect(section).toMatch(/^command = "bun"$/m);
    expect(section.replaceAll(/\s+/g, "")).toContain(`args=["${launcher}",]`);
    expect(section).not.toMatch(/npx/);
  });

  it("gives Claude Code the same startup allowance as Codex for a cold bun x", () => {
    const section = shadcnSection.exec(read(".codex/config.toml"))?.[1];
    assert.isDefined(section);

    const codexSeconds = Number(
      /^startup_timeout_sec = (\d+)$/m.exec(section)?.[1],
    );

    expect(codexSeconds).toBeGreaterThanOrEqual(120);
    expect(Number(claude.env.MCP_TIMEOUT)).toBe(codexSeconds * 1000);
  });
});

describe("shadcn Studio registries", () => {
  it("keeps the Maia style and every existing registry", () => {
    expect(components.style).toBe("base-maia");
    expect(Object.keys(components.registries)).toEqual(
      expect.arrayContaining([
        "@shadcnblocks",
        "@ss-components",
        "@ss-themes",
        "@ss-blocks",
        "@efferd",
        "@reactbits-starter",
        "@reactbits-pro",
        "@shadcnuikit",
        "@reui",
      ]),
    );
  });

  it("adds the owner-specified Studio namespaces", () => {
    const { registries } = components;

    expect(registries["@shadcn-studio"]).toBe(
      "https://shadcnstudio.com/r/{style}/{name}.json",
    );
    expect(registries["@ss-pages"]).toEqual({
      url: "https://shadcnstudio.com/r/pages/{style}/{name}.json",
      params: studioParams,
    });
    expect(registries["@ss-illustrations"]).toEqual({
      url: "https://shadcnstudio.com/r/illustrations/{name}.json",
      params: studioParams,
    });
  });
});
