import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { guardChildren } from "./unit-network-children.mjs";

const stateKey = Symbol.for("core.unitNetwork");
const state = globalThis[stateKey] ?? {};

globalThis[stateKey] = state;

function permission(host, port) {
  if (
    !state.directory ||
    (host !== "127.0.0.1" && host !== "::1" && host !== "[::1]") ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535
  ) {
    return;
  }

  return path.join(
    state.directory,
    `${host === "127.0.0.1" ? "v4" : "v6"}-${port}`,
  );
}

export function allowUnitLoopback(origin) {
  const url = new URL(origin);
  const file = permission(url.hostname, Number(url.port));

  if (!file) {
    throw new Error("Expected a loopback IP and an explicit fixture port");
  }

  writeFileSync(file, "", { flag: "wx" });

  return () => {
    rmSync(file, { force: true });
  };
}

export function assertNoUnitNetworkRefusals() {
  if (!state.directory) {
    return;
  }

  const file = path.join(state.directory, "denied.log");

  if (existsSync(file)) {
    const evidence = readFileSync(file, "utf-8");
    const attempts = evidence.slice(state.reported);
    state.reported = evidence.length;

    if (attempts) {
      throw new Error(attempts);
    }
  }
}

function record(message) {
  appendFileSync(
    path.join(state.directory, "denied.log"),
    `[pid ${process.pid}] ${message}\n`,
  );
}

function check(transport, host, port) {
  if (!state.directory) {
    return;
  }

  const file = permission(host, port);

  if (!file || !existsSync(file)) {
    const label = /^[a-z0-9.[\]:_-]+$/i.test(host) ? host : "(invalid host)";
    const message = `Unit network denied (${transport}): ${label}:${port}`;
    record(message);

    throw new Error(message);
  }
}

function checkUrl(url) {
  check(
    "fetch",
    url.hostname,
    Number(url.port || (url.protocol === "https:" ? 443 : 80)),
  );
}

function guardFetch() {
  const original = globalThis.fetch;
  globalThis.fetch = async function fetch(input, init) {
    const request = input instanceof Request ? input : undefined;
    const url = new URL(request?.url ?? input);

    if (
      !state.directory ||
      url.protocol === "data:" ||
      url.protocol === "blob:"
    ) {
      return original(input, init);
    }

    checkUrl(url);

    if (!globalThis.Bun) {
      return original(input, init);
    }

    const redirect = init?.redirect ?? request?.redirect ?? "follow";

    const response = await original(input, {
      ...init,
      proxy: false,
      redirect: redirect === "follow" ? "manual" : redirect,
    });

    const location = response.headers.get("location");

    if (
      redirect === "follow" &&
      location &&
      [301, 302, 303, 307, 308].includes(response.status)
    ) {
      checkUrl(new URL(location, url));
      throw new Error("Use redirect: manual for Bun fixtures");
    }

    return response;
  };
}

function guardBun(bun) {
  const original = bun.connect;
  bun.connect = async function connect(options) {
    if (!options.unix) {
      check("socket", options.hostname, Number(options.port));
    }

    return original(options);
  };

  const proxy = bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket) {
        record("Unit network denied (Bun native fetch)");
        socket.terminate();
      },
    },
  });

  proxy.unref();

  for (const name of [
    "http_proxy",
    "HTTP_PROXY",
    "https_proxy",
    "HTTPS_PROXY",
  ]) {
    process.env[name] = `http://127.0.0.1:${proxy.port}`;
  }

  process.env.NO_PROXY = "";
  process.env.no_proxy = "";
}

function guardSockets() {
  const original = Socket.prototype.connect;
  Socket.prototype.connect = function connect(...args) {
    const [target, host] = Array.isArray(args[0]) ? args[0] : args;

    const options =
      typeof target === "object" ? target : { port: target, host };

    if (!options.path) {
      check("socket", options.host, Number(options.port));
    }

    return original.call(this, ...args);
  };
}

export function installUnitNetwork(inherited) {
  if (!state.installed) {
    state.installed = true;
    guardChildren(state);
    guardFetch();
    guardSockets();

    if (globalThis.Bun) {
      guardBun(globalThis.Bun);
    }
  }

  const directory =
    inherited ?? mkdtempSync(path.join(tmpdir(), "unit-network-"));

  state.directory = directory;
  state.reported = 0;

  return {
    reset() {
      for (const name of readdirSync(directory)) {
        if (/^v[46]-\d+$/.test(name)) {
          rmSync(path.join(directory, name), { force: true });
        }
      }

      assertNoUnitNetworkRefusals();
    },
    close() {
      try {
        assertNoUnitNetworkRefusals();
      } finally {
        state.directory = undefined;
        rmSync(directory, { recursive: true, force: true });
      }
    },
  };
}
