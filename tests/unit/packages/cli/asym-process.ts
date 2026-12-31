import { once } from "node:events";
import fs from "node:fs";
import { appendFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import process from "node:process";
import { setTimeout as pause } from "node:timers/promises";

import { run } from "../../../../packages/cli/src/run";

const CORE = "https://admin.asymmetric.al";

const {
  ASYM_HOME: home = "",
  STOP_AT: stopAt,
  CLOCK_SPEED: speed = "1",
  BUSY_CORE_LOG: busyLog = "",
} = process.env;

async function reach(place: string) {
  const goOn = place === stopAt ? once(process, "message") : null;
  process.send?.(place);
  await goOn;
}

const { rename, rm } = fs.promises;

fs.promises.rename = async (from, to) => {
  await reach(`save ${path.basename(String(to))}`);
  await rename(from, to);
};

fs.promises.rm = async (target, options) => {
  await reach(`remove ${path.basename(String(target))}`);
  await rm(target, options);
};

syncBuiltinESMExports();

const realNow = Date.now;

const start = realNow();

Date.now = () => start + (realNow() - start) * Number(speed);

function answer({ host, pathname }: URL): Response {
  switch (pathname) {
    case "/.well-known/oauth-protected-resource/api/mcp": {
      return Response.json({
        resource: `https://${host}/api/mcp`,
        authorization_servers: [CORE],
        scopes_supported: ["accounting.view"],
      });
    }

    case "/.well-known/oauth-authorization-server": {
      return Response.json({
        issuer: CORE,
        authorization_endpoint: `${CORE}/oauth/authorize`,
        token_endpoint: `${CORE}/oauth/token`,
        revocation_endpoint: `${CORE}/oauth/revoke`,
      });
    }

    case "/oauth/token": {
      return Response.json({
        access_token: "access",
        refresh_token: `from ${process.pid}`,
        expires_in: 600,
        scope: "accounting.view",
      });
    }

    default: {
      return Response.json({
        result: { isError: false, structuredContent: {} },
      });
    }
  }
}

async function standInForCore(text: string) {
  const url = new URL(text);
  await reach(url.pathname);

  if (busyLog === "") {
    return answer(url);
  }

  await appendFile(busyLog, `in ${process.pid}\n`);
  await pause(30);
  await appendFile(busyLog, `out ${process.pid}\n`);

  return new Response(null, { status: 503 });
}

process.exitCode = await run(process.argv.slice(2), {
  fetch: standInForCore,
  out: (text) => {
    process.stdout.write(`${text}\n`);
  },
  err: (text) => {
    process.stderr.write(`${text}\n`);
  },
  env: {},
  home,
});
