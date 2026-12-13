import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

export const ROUTE_APPS = Object.freeze(["admin", "donor", "missionary"]);
export const DYNAMIC_SEGMENT = "00000000-0000-0000-0000-000000000000";
export const CATCH_ALL_SEGMENT = "x";

export const UNASKABLE = Object.freeze({});

export const PROBE_BUDGET_MS = 6 * 60_000;
const REQUEST_TIMEOUT_MS = 20_000;
const NOT_ASKED = "was not asked: the probe's time budget was spent";
const ELSEWHERE = "resolves outside the deployment's origin; nothing was sent";

const ROUTE_FILE = /^route\.(ts|tsx|js|jsx|mjs)$/;
const APP_ROUTE = /^apps\/(admin|donor|missionary)\/app\/(.*)$/;

export function routeOfFile(file) {
  const match = APP_ROUTE.exec(file);

  if (!match) {
    return null;
  }

  const segments = match[2].split("/");

  if (!ROUTE_FILE.test(segments.pop())) {
    return null;
  }

  const parts = [];

  for (const segment of segments) {
    if (segment.startsWith("_")) {
      return null;
    }

    if (/^\(.*\)$/.test(segment) || segment.startsWith("@")) {
      continue;
    }

    if (/^\[\[?\.\.\./.test(segment)) {
      parts.push(CATCH_ALL_SEGMENT);
    } else if (/^\[.+\]$/.test(segment)) {
      parts.push(DYNAMIC_SEGMENT);
    } else {
      parts.push(segment);
    }
  }

  return { app: match[1], path: `/${parts.join("/")}`, file };
}

export function routesFromFiles(files, app) {
  const seen = new Map();

  for (const file of files) {
    const route = routeOfFile(file);

    if (!route || (app && route.app !== app)) {
      continue;
    }

    const key = `${route.app} ${route.path}`;

    if (Object.hasOwn(UNASKABLE, key)) {
      continue;
    }

    const earlier = seen.get(key);

    if (earlier) {
      throw new Error(
        `Two route files would be asked on one path, ${key}: ${earlier.file} and ${route.file}.`,
      );
    }

    seen.set(key, route);
  }

  return [...seen.values()].sort((left, right) =>
    left.app === right.app
      ? left.path < right.path
        ? -1
        : left.path > right.path
          ? 1
          : 0
      : left.app < right.app
        ? -1
        : 1,
  );
}

function filesUnder(root, relative) {
  let entries;

  try {
    entries = readdirSync(path.join(root, relative), { withFileTypes: true });
  } catch (error) {
    throw new Error(
      `the route probe could not read ${relative} (${error?.code ?? "unknown error"})`,
    );
  }

  return entries.flatMap((entry) => {
    const child = path.posix.join(relative, entry.name);

    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : filesUnder(root, child);
    }

    return entry.isFile() ? [child] : [];
  });
}

export function releaseRoutes(app, { root = ROOT } = {}) {
  return routesFromFiles(filesUnder(root, `apps/${app}/app`), app);
}

export function checkoutCommit({ root = ROOT } = {}) {
  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf-8",
  });

  const commit = result.status === 0 ? result.stdout.trim() : "";

  return /^[0-9a-f]{40}$/.test(commit) ? commit : null;
}

export function routeVerdict({ status, contentType, body, vercelError }) {
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    return "no answer";
  }

  if (status < 500) {
    return null;
  }

  const text = typeof body === "string" ? body.trim() : "";

  if (!text) {
    return `HTTP ${status} with an empty body`;
  }

  if (status !== 503) {
    return `HTTP ${status}`;
  }

  let parsed;

  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }

  const ownJson =
    !vercelError &&
    /\bapplication\/json\b/i.test(contentType ?? "") &&
    parsed !== null &&
    typeof parsed === "object" &&
    !Array.isArray(parsed);

  return ownJson
    ? null
    : `HTTP ${status} with a body that is not the route's own JSON`;
}

async function askOnce(request, target, init) {
  const response = await request(target, init);
  const status = response.status;

  if (!(status >= 500)) {
    await Promise.resolve(response.body?.cancel?.()).catch(() => undefined);

    return { status };
  }

  let body = "";

  try {
    body = (await response.text?.()) ?? "";
  } catch {
    body = "";
  }

  return {
    status,
    body,
    contentType: response.headers?.get?.("content-type") ?? null,
    vercelError: response.headers?.get?.("x-vercel-error") ?? null,
  };
}

const askAgain = (answer) =>
  answer.status === null ||
  answer.status === 502 ||
  answer.status === 504 ||
  (answer.status === 503 && routeVerdict(answer) !== null);

export async function probeRoutes({
  url,
  routes,
  pathPrefix = "",
  bypassSecret,
  request = fetch,
  concurrency = 6,
  timeoutMs = REQUEST_TIMEOUT_MS,
  deadline = Date.now() + PROBE_BUDGET_MS,
  now = Date.now,
}) {
  const base = new URL(url);

  if (bypassSecret && base.protocol !== "https:") {
    throw new Error(
      `The protection value is sent only over https; ${base.origin} is not.`,
    );
  }

  const failures = [];
  const queue = [...routes];
  let asked = 0;

  const ask = async (route) => {
    let target = null;

    try {
      target = new URL(`${base.origin}${pathPrefix}${route.path}`);
    } catch {
      target = null;
    }

    if (target?.origin !== base.origin) {
      failures.push({ path: route.path, status: null, reason: ELSEWHERE });

      return;
    }

    let answer = null;

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const left = deadline - now();

      if (left <= 0) {
        break;
      }

      if (attempt === 1) {
        asked += 1;
      }

      try {
        answer = await askOnce(request, target, {
          method: "GET",
          redirect: "manual",
          cache: "no-store",
          signal: AbortSignal.timeout(Math.min(timeoutMs, left)),
          headers: bypassSecret
            ? { "x-vercel-protection-bypass": bypassSecret }
            : {},
        });
      } catch {
        answer = { status: null };
      }

      if (!askAgain(answer)) {
        break;
      }
    }

    if (answer === null) {
      failures.push({ path: route.path, status: null, reason: NOT_ASKED });

      return;
    }

    const reason = routeVerdict(answer);

    if (reason) {
      failures.push({ path: route.path, status: answer.status, reason });
    }
  };

  const workers = Array.from(
    { length: Math.max(1, Math.min(concurrency, queue.length)) },
    async () => {
      for (let route = queue.shift(); route; route = queue.shift()) {
        await ask(route);
      }
    },
  );

  await Promise.all(workers);
  failures.sort((left, right) => (left.path < right.path ? -1 : 1));

  return { asked, failures };
}

export const describeFailures = (failures) =>
  failures
    .map(
      ({ path: route, reason }) =>
        `${route} ${
          reason === "no answer"
            ? "gave no answer"
            : reason.startsWith("HTTP")
              ? `answered ${reason}`
              : reason
        }`,
    )
    .join(", ");

export const SWITCH_ON_SENTENCE =
  "with CORE_SERVE_UNDER_PATHS on, the front answers before most handlers load, so this is not proof that they load.";
