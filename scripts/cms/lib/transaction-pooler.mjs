import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

async function freeLoopbackPort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  probe.close();
  await once(probe, "close");

  return port;
}

export async function startTransactionPooler({ server, login }) {
  const port = await freeLoopbackPort();
  const dir = mkdtempSync(path.join(tmpdir(), "cms-qualify-pooler-"));
  const config = path.join(dir, "pgbouncer.ini");
  const users = path.join(dir, "userlist.txt");
  const host = server.hostname === "[::1]" ? "::1" : "127.0.0.1";

  writeFileSync(users, `"${login.role}" "${login.password}"\n`, {
    mode: 0o600,
  });
  writeFileSync(
    config,
    `[databases]
* = host=${host} port=${server.port || "5432"}
[pgbouncer]
listen_addr = 127.0.0.1
listen_port = ${port}
unix_socket_dir =
pool_mode = transaction
max_prepared_statements = 0
auth_type = scram-sha-256
auth_file = ${users}
`,
  );

  const child = spawn("pgbouncer", [config], {
    stdio: ["ignore", "ignore", "pipe"],
    env: { PATH: process.env.PATH },
  });

  const closed = new Promise((resolve) => {
    child.once("close", resolve);
  });

  const stop = async () => {
    child.kill("SIGKILL");
    await closed;
    rmSync(dir, { recursive: true, force: true });
  };

  let log = "";
  let deadline;

  try {
    const version = await new Promise((resolve, reject) => {
      deadline = setTimeout(() => {
        reject(new Error("timed out waiting for the startup message"));
      }, 10_000);
      child.once("error", reject);
      child.stderr.on("data", (chunk) => {
        log += chunk;
        const up = /process up: (PgBouncer [\d.]+)/.exec(log);

        if (up) {
          resolve(up[1]);
        }
      });
      child.once("close", () => reject(new Error(log.trim())));
    });

    return { url: `postgresql://127.0.0.1:${port}/postgres`, version, stop };
  } catch (error) {
    await stop();
    throw new Error(`PgBouncer did not start: ${error.message}`, {
      cause: error,
    });
  } finally {
    clearTimeout(deadline);
  }
}
