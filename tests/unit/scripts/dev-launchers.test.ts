import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  inngestDevArgs,
  npmInvocation,
} from "../../../scripts/dev/inngest-dev.mjs";
import {
  devPortVariable,
  nextDevArgs,
} from "../../../scripts/dev/next-dev.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const roots: string[] = [];

afterEach(() => {
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function temporaryDirectory(prefix: string) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);

  return dir;
}

const packageScripts = z.object({ scripts: z.record(z.string(), z.string()) });

function scriptsOf(file: string) {
  return packageScripts.parse(
    JSON.parse(readFileSync(path.join(repoRoot, file), "utf-8")),
  ).scripts;
}

const APPS = [
  ["admin", 3030],
  ["donor", 3000],
  ["missionary", 4000],
] as const;

describe("next-dev launcher", () => {
  it.each(APPS)(
    "keeps %s on its default port %i unless CORE_DEV_<APP>_PORT moves it",
    (app, port) => {
      expect(scriptsOf(`apps/${app}/package.json`).dev).toBe(
        `node ../../scripts/dev/next-dev.mjs ${app} ${port}`,
      );
      expect(nextDevArgs({ app, defaultPort: port, env: {} })).toEqual([
        "dev",
        "--port",
        String(port),
      ]);
      expect(
        nextDevArgs({
          app,
          defaultPort: port,
          extra: ["--turbopack"],
          env: { [devPortVariable(app)]: "4310" },
        }),
      ).toEqual(["dev", "--port", "4310", "--turbopack"]);
    },
  );

  it("names the variable for each app", () => {
    expect(devPortVariable("admin")).toBe("CORE_DEV_ADMIN_PORT");
    expect(devPortVariable("missionary")).toBe("CORE_DEV_MISSIONARY_PORT");
  });

  it.each(["0", "abc", "70000", "30.5"])(
    "refuses CORE_DEV_ADMIN_PORT=%s and names the variable",
    (value) => {
      expect(() =>
        nextDevArgs({
          app: "admin",
          defaultPort: 3030,
          env: { CORE_DEV_ADMIN_PORT: value },
        }),
      ).toThrow(/CORE_DEV_ADMIN_PORT must be a TCP port/);
    },
  );

  it.skipIf(process.platform === "win32")(
    "starts the app's own Next.js CLI from the app directory on the configured port, on the Node that ran the launcher",
    () => {
      const app = temporaryDirectory("core-next-dev-");
      const bin = path.join(app, "node_modules", "next", "dist", "bin");
      mkdirSync(bin, { recursive: true });
      writeFileSync(path.join(app, "package.json"), "{}");
      writeFileSync(
        path.join(app, "node_modules", "next", "package.json"),
        JSON.stringify({ name: "next", version: "0.0.0-test" }),
      );
      writeFileSync(
        path.join(bin, "next"),
        "console.log(JSON.stringify({ args: process.argv.slice(2), runtime: process.execPath, bun: Boolean(process.versions.bun) }));\n",
      );

      const result = spawnSync(
        process.execPath,
        [path.join(repoRoot, "scripts/dev/next-dev.mjs"), "donor", "3000"],
        {
          cwd: app,
          encoding: "utf-8",
          timeout: 10_000,
          env: { ...process.env, CORE_DEV_DONOR_PORT: "3105" },
        },
      );

      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout.trim())).toEqual({
        args: ["dev", "--port", "3105"],
        runtime: process.execPath,
        bun: false,
      });
    },
  );
});

describe("inngest-dev launcher", () => {
  const DEFAULT_COMMAND =
    "exec --yes --ignore-scripts=false --package=inngest-cli@1.47.0 -- inngest dev --host 127.0.0.1 --no-discovery -u http://127.0.0.1:3030/api/inngest";

  it("is what dev:workflows runs, and without overrides runs today's exact npm exec", () => {
    expect(scriptsOf("package.json")["dev:workflows"]).toBe(
      "node scripts/dev/inngest-dev.mjs",
    );
    expect(inngestDevArgs({}).join(" ")).toBe(DEFAULT_COMMAND);
  });

  it("takes its port from CORE_DEV_INNGEST_PORT and the admin URL from CORE_DEV_ADMIN_PORT", () => {
    const args = inngestDevArgs({
      CORE_DEV_INNGEST_PORT: "8388",
      CORE_DEV_ADMIN_PORT: "3130",
    });

    expect(
      args.slice(args.indexOf("--port"), args.indexOf("--port") + 2),
    ).toEqual(["--port", "8388"]);
    expect(args.at(-1)).toBe("http://127.0.0.1:3130/api/inngest");
    expect(args).toContain("--no-discovery");
  });

  it("refuses a port that is not one", () => {
    expect(() => inngestDevArgs({ CORE_DEV_INNGEST_PORT: "x" })).toThrow(
      /CORE_DEV_INNGEST_PORT must be a TCP port/,
    );
  });

  it("starts npm through cmd.exe on Windows and directly elsewhere", () => {
    expect(npmInvocation(["exec"], "linux", {})).toEqual({
      command: "npm",
      args: ["exec"],
    });
    expect(npmInvocation(["exec"], "win32", {})).toEqual({
      command: "cmd.exe",
      args: ["/d", "/s", "/c", "npm", "exec"],
    });
  });

  it.skipIf(process.platform === "win32")(
    "hands npm the arguments without a shell",
    () => {
      const dir = temporaryDirectory("core-inngest-dev-");
      writeFileSync(
        path.join(dir, "npm"),
        `#!${process.execPath}\nconsole.log(JSON.stringify(process.argv.slice(2)));\n`,
        { mode: 0o755 },
      );

      const result = spawnSync(
        process.execPath,
        [path.join(repoRoot, "scripts/dev/inngest-dev.mjs")],
        {
          cwd: repoRoot,
          encoding: "utf-8",
          timeout: 10_000,
          env: {
            ...process.env,
            PATH: `${dir}${path.delimiter}${process.env.PATH ?? ""}`,
            CORE_DEV_ADMIN_PORT: "",
            CORE_DEV_INNGEST_PORT: "",
          },
        },
      );

      expect(result.status, result.stderr).toBe(0);
      expect(
        z.array(z.string()).parse(JSON.parse(result.stdout.trim())).join(" "),
      ).toBe(DEFAULT_COMMAND);
    },
  );
});
