import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import type { CustomPromisify } from "node:util";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect } from "node:net";
import { Worker } from "node:worker_threads";
import { assert, expect, test } from "vitest";
import {
  allowUnitLoopback,
  assertNoUnitNetworkRefusals,
} from "../../setup/unit-network.mjs";

const runFile: CustomPromisify<typeof execFile.__promisify__> = execFile;
const execute = promisify(runFile);

async function listener() {
  let connections = 0;

  const server = createServer((_, response) => {
    response.end("fixture");
  });

  server.on("connection", () => {
    connections += 1;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address instanceof Object);

  return {
    server,
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
    connections: () => connections,
  };
}

test.each([
  "http://localhost:9000",
  "http://0.0.0.0:9000",
  "http://127.0.0.1",
  "http://127.0.0.1.example.test:9000",
])("rejects registration of %s before opening a socket", (origin) => {
  expect(() => allowUnitLoopback(origin)).toThrow("Expected a loopback IP");
});

test("refuses both fetch and raw TCP before an unregistered listener accepts a socket", async () => {
  const fixture = await listener();

  try {
    await expect(fetch(fixture.url)).rejects.toThrow("Unit network denied");
    expect(() => connect(fixture.port, "127.0.0.1")).toThrow(
      "Unit network denied",
    );

    expect(fixture.connections()).toBe(0);
    expect(assertNoUnitNetworkRefusals).toThrow(
      `[pid ${process.pid}] Unit network denied (socket): 127.0.0.1:${fixture.port}`,
    );
  } finally {
    await fixture.server[Symbol.asyncDispose]();
  }
});

test("grants only the registered local port and revokes it even for a pooled fetch", async () => {
  const fixture = await listener();
  const other = await listener();

  try {
    const revoke = allowUnitLoopback(fixture.url);
    const response = await fetch(new Request(fixture.url));
    await expect(response.text()).resolves.toBe("fixture");
    await expect(fetch(other.url)).rejects.toThrow("Unit network denied");
    expect(other.connections()).toBe(0);
    revoke();
    await expect(fetch(fixture.url)).rejects.toThrow("Unit network denied");
    expect(fixture.connections()).toBe(1);
    expect(assertNoUnitNetworkRefusals).toThrow(
      `Unit network denied (fetch): 127.0.0.1:${fixture.port}`,
    );
  } finally {
    await fixture.server[Symbol.asyncDispose]();
    await other.server[Symbol.asyncDispose]();
  }
});

test("a Node worker records a swallowed refusal before any request reaches the listener", async () => {
  const fixture = await listener();

  try {
    const worker = new Worker(
      `const { workerData } = require("node:worker_threads");
      fetch(workerData).catch(() => {});`,
      { eval: true, workerData: fixture.url },
    );

    await expect(once(worker, "exit")).resolves.toEqual([0]);
    expect(fixture.connections()).toBe(0);
    expect(assertNoUnitNetworkRefusals).toThrow(
      `[pid ${process.pid}] Unit network denied (fetch): 127.0.0.1:${fixture.port}`,
    );
  } finally {
    await fixture.server[Symbol.asyncDispose]();
  }
});

test("a Node child keeps worker-compatible defaults when the parent has a heap limit", async () => {
  const fixture = await listener();

  try {
    const inner = `
      const { workerData } = require("node:worker_threads");
      console.log(process.execArgv.includes("--no-warnings"));
      fetch(workerData).catch(() => {});
    `;

    const { stdout } = await execute(process.execPath, [
      "--max-old-space-size=512",
      "--no-warnings",
      "-e",
      `const { Worker } = require("node:worker_threads");
      new Worker(${JSON.stringify(inner)}, { eval: true, workerData: "${fixture.url}" });`,
    ]);

    expect(stdout.trim()).toBe("true");
    expect(fixture.connections()).toBe(0);
    expect(assertNoUnitNetworkRefusals).toThrow(
      `Unit network denied (fetch): 127.0.0.1:${fixture.port}`,
    );
  } finally {
    await fixture.server[Symbol.asyncDispose]();
  }
});

test("nested Node workers preserve environment sharing, flags and fixture permissions", async () => {
  const approved = await listener();
  const other = await listener();

  try {
    allowUnitLoopback(approved.url);

    const inner = `
      const { workerData } = require("node:worker_threads");
      const { connect } = require("node:net");
      process.env.MARKER += "-nested";
      try {
        connect(workerData, "127.0.0.1").destroy();
      } catch {}
    `;

    const worker = new Worker(
      `const { SHARE_ENV, Worker, workerData, parentPort } = require("node:worker_threads");
      const inner = new Worker(workerData.inner, {
        eval: true, env: SHARE_ENV, execArgv: [], workerData: workerData.port,
      });
      inner.on("exit", async (code) => {
        const response = await fetch(workerData.url);
        parentPort.postMessage([code, process.env.MARKER, process.execArgv.includes("--no-warnings"), await response.text()]);
      });`,
      {
        eval: true,
        env: { MARKER: "parent" },
        execArgv: ["--no-warnings"],
        workerData: { inner, port: other.port, url: approved.url },
      },
    );

    const exit = once(worker, "exit");

    await expect(once(worker, "message")).resolves.toEqual([
      [0, "parent-nested", true, "fixture"],
    ]);
    await expect(exit).resolves.toEqual([0]);
    expect(approved.connections()).toBe(1);
    expect(other.connections()).toBe(0);
    expect(assertNoUnitNetworkRefusals).toThrow(
      `Unit network denied (socket): 127.0.0.1:${other.port}`,
    );
  } finally {
    await approved.server[Symbol.asyncDispose]();
    await other.server[Symbol.asyncDispose]();
  }
});

const probe = `
  const { connect } = require("node:net");
  async function test() {
    try {
      await fetch(process.env.ORIGIN + "/private?key=secret");
    } catch (error) {
      console.log(error.message);
    }
    try {
      connect({ host: "127.0.0.1", port: Number(new URL(process.env.ORIGIN).port) }).destroy();
    } catch (error) {
      console.log(error.message);
    }
  }
  test();
`;

test.each([process.execPath, "bun"])(
  "guards %s with a replacement environment and records swallowed attempts",
  async (runtime) => {
    const fixture = await listener();

    try {
      const { stdout } = await execute(runtime, ["-e", probe], {
        timeout: 5000,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          ORIGIN: fixture.url,
        },
      });

      expect(fixture.connections()).toBe(0);
      expect(stdout).toContain(
        `Unit network denied (fetch): 127.0.0.1:${fixture.port}`,
      );
      expect(stdout).toContain(
        `Unit network denied (socket): 127.0.0.1:${fixture.port}`,
      );
      expect(stdout).not.toContain("secret");
      expect(assertNoUnitNetworkRefusals).toThrow(
        `Unit network denied (socket): 127.0.0.1:${fixture.port}`,
      );
    } finally {
      await fixture.server[Symbol.asyncDispose]();
    }
  },
);

test("records every child's PID when a grandchild swallows a refusal with no inherited environment", async () => {
  const fixture = await listener();

  try {
    const { stdout } = await execute(
      process.execPath,
      [
        "-e",
        `
      const { spawnSync } = require("node:child_process");
      const child = spawnSync(process.execPath, ["-e", ${JSON.stringify(probe)}], {
        env: { ORIGIN: "${fixture.url}" },
        encoding: "utf-8",
      });
      console.log(child.pid);
      process.exitCode = child.status;
    `,
      ],
      { timeout: 5000 },
    );

    expect(fixture.connections()).toBe(0);
    expect(assertNoUnitNetworkRefusals).toThrow(
      `[pid ${stdout.trim()}] Unit network denied (fetch): 127.0.0.1:${fixture.port}`,
    );
  } finally {
    await fixture.server[Symbol.asyncDispose]();
  }
});

test("Bun run executes the requested script and enforces the preload", async () => {
  const fixture = await listener();
  const dir = mkdtempSync(path.join(tmpdir(), "guard-bun-"));

  try {
    const script = path.join(dir, "probe.cjs");
    writeFileSync(script, probe);

    const { stdout } = await execute("bun", ["run", script], {
      timeout: 5000,
      env: { ...process.env, ORIGIN: fixture.url },
    });

    expect(fixture.connections()).toBe(0);
    expect(stdout).toContain("Unit network denied (fetch)");
    expect(assertNoUnitNetworkRefusals).toThrow("Unit network denied (fetch)");
  } finally {
    await fixture.server[Symbol.asyncDispose]();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Bun native fetch and TCP cannot reach an unregistered listener", async () => {
  const fixture = await listener();

  try {
    const { stdout } = await execute(
      "bun",
      [
        "-e",
        `try {
        await Bun.fetch("${fixture.url}");
      } catch {
        console.log("fetch refused");
      }
      try {
        await Bun.connect({
          hostname: "127.0.0.1",
          port: ${fixture.port},
          socket: { data() {}, open(socket) { socket.end(); } },
        });
      } catch {
        console.log("TCP refused");
      }`,
      ],
      { timeout: 5000 },
    );

    expect(fixture.connections()).toBe(0);
    expect(stdout).toContain("fetch refused");
    expect(stdout).toContain("TCP refused");
    expect(assertNoUnitNetworkRefusals).toThrow(/native fetch[\s\S]*socket/);
  } finally {
    await fixture.server[Symbol.asyncDispose]();
  }
});

test.each([process.execPath, "bun"])(
  "%s can fetch the approved fixture but cannot follow it to another port",
  async (runtime) => {
    const target = await listener();

    const redirect = createServer((_, response) => {
      response.writeHead(302, { Location: target.url });
      response.end();
    });

    try {
      redirect.listen(0, "127.0.0.1");
      await once(redirect, "listening");
      const address = redirect.address();
      assert(address instanceof Object);

      const origin = `http://127.0.0.1:${address.port}`;
      allowUnitLoopback(origin);

      const { stdout } = await execute(
        runtime,
        [
          "-e",
          `
        (async () => {
          console.log((await fetch("${origin}", { redirect: "manual" })).status);
          await fetch("${origin}").catch(() => console.log("refused"));
        })();
      `,
        ],
        { timeout: 5000 },
      );

      expect(target.connections()).toBe(0);
      expect(stdout).toContain("302");
      expect(stdout).toContain("refused");
      expect(assertNoUnitNetworkRefusals).toThrow(`127.0.0.1:${target.port}`);
    } finally {
      await redirect[Symbol.asyncDispose]();
      await target.server[Symbol.asyncDispose]();
    }
  },
);

test("an unobserved refusal fails Vitest after the granting test has ended", async () => {
  const fixture = await listener();
  const dir = mkdtempSync(path.join(tmpdir(), "guard-vitest-"));

  try {
    const config = path.join(dir, "vitest.config.mjs");
    const setup = path.resolve("tests/setup/unit-env.ts");
    const helper = path.resolve("tests/setup/unit-network.mjs");
    writeFileSync(
      config,
      `export default {test: {globals: true, setupFiles: [${JSON.stringify(setup)}]}};`,
    );
    writeFileSync(
      path.join(dir, "network.test.mjs"),
      `import { execFileSync } from "node:child_process";
      test("grant", async () => {
        execFileSync(process.execPath, ["--input-type=module", "-e", ${JSON.stringify(`import { allowUnitLoopback } from "${pathToFileURL(helper).href}"; allowUnitLoopback("${fixture.url}");`)}]);
        expect(await (await fetch("${fixture.url}")).text()).toBe("fixture");
      });
      test("probe", async () => {
        await fetch("${fixture.url}/?secret=redacted").catch(() => {});
      });`,
    );

    const child = spawn(
      process.execPath,
      [
        path.resolve("node_modules/vitest/vitest.mjs"),
        "run",
        "--root",
        dir,
        "--config",
        config,
      ],
      { timeout: 10_000 },
    );

    let output = "";

    const append = (chunk: Buffer) => {
      output += chunk.toString("utf-8");
    };

    child.stdout.on("data", append);
    child.stderr.on("data", append);
    await once(child, "close");
    expect(child.exitCode, output).toBe(1);
    expect(output).toContain("1 passed");
    expect(output).toContain(
      `Unit network denied (fetch): 127.0.0.1:${fixture.port}`,
    );
    expect(output).not.toContain("secret=redacted");
    expect(fixture.connections()).toBe(1);
  } finally {
    await fixture.server[Symbol.asyncDispose]();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("skips the unit network guard only for live API contract tests while keeping pure and unit tests guarded", async () => {
  const fixture = await listener();
  const dir = mkdtempSync(path.join(tmpdir(), "guard-vitest-live-"));

  try {
    allowUnitLoopback(fixture.url);
    const config = path.join(dir, "vitest.config.mjs");
    const setup = path.resolve("tests/setup/unit-env.ts");

    const helper = pathToFileURL(
      path.resolve("tests/setup/unit-network.mjs"),
    ).href;

    mkdirSync(path.join(dir, "tests/integration/api-contract"), {
      recursive: true,
    });
    mkdirSync(path.join(dir, "tests/unit"), { recursive: true });
    writeFileSync(
      config,
      `export default {test: {globals: true, fileParallelism: false, maxWorkers: 1, setupFiles: [${JSON.stringify(setup)}]}};`,
    );
    writeFileSync(
      path.join(dir, "tests/integration/api-contract/a-pure.test.ts"),
      `import { assertNoUnitNetworkRefusals } from ${JSON.stringify(helper)};
      test("pure api-contract stays guarded", async () => {
        await expect(fetch(${JSON.stringify(fixture.url)})).rejects.toThrow("Unit network denied");
        expect(assertNoUnitNetworkRefusals).toThrow("Unit network denied");
      });`,
    );
    writeFileSync(
      path.join(dir, "tests/integration/api-contract/b-live.live.test.ts"),
      `import { once } from "node:events";
      import { connect } from "node:net";
      test("live api-contract reaches loopback over HTTP and TCP", async () => {
        expect(await (await fetch(${JSON.stringify(fixture.url)})).text()).toBe("fixture");
        const socket = connect(${fixture.port}, "127.0.0.1");
        await once(socket, "connect");
        socket.end();
      });`,
    );
    writeFileSync(
      path.join(dir, "tests/unit/c-unit.live.test.ts"),
      `import { assertNoUnitNetworkRefusals } from ${JSON.stringify(helper)};
      test("unit test with live suffix stays guarded", async () => {
        await expect(fetch(${JSON.stringify(fixture.url)})).rejects.toThrow("Unit network denied");
        expect(assertNoUnitNetworkRefusals).toThrow("Unit network denied");
      });`,
    );

    const child = spawn(
      process.execPath,
      [
        path.resolve("node_modules/vitest/vitest.mjs"),
        "run",
        "--root",
        dir,
        "--config",
        config,
      ],
      { timeout: 20_000 },
    );

    let output = "";

    const append = (chunk: Buffer) => {
      output += chunk.toString("utf-8");
    };

    child.stdout.on("data", append);
    child.stderr.on("data", append);
    await once(child, "close");
    expect(child.exitCode, output).toBe(0);
    expect(output).toContain("3 passed");
    expect(fixture.connections()).toBe(2);
  } finally {
    await fixture.server[Symbol.asyncDispose]();
    rmSync(dir, { recursive: true, force: true });
  }
});
