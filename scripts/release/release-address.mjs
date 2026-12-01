import { spawnSync } from "node:child_process";

import { RELEASE_HOST, RELEASE_REPO } from "./release-blockers.mjs";

const REPOSITORY_PATH = new RegExp(`^/?${RELEASE_REPO}(?:\\.git)?/?$`, "iu");
const SCP_LIKE = /^(?:([^@/:\s]+)@)?([^@/:\s]+):(?!\/\/)(\S+)$/u;
const HTTPS_ADDRESS = `https://${RELEASE_HOST}/${RELEASE_REPO}.git`;

function defaultRun(command, args) {
  return spawnSync(command, args, {
    encoding: "utf8",
    timeout: 15_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

const linesOf = (text) =>
  String(text ?? "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);

export function parseReleaseAddress(address) {
  const text = String(address ?? "").trim();
  if (/^https:\/\//iu.test(text) || /^ssh:\/\//iu.test(text)) {
    let url;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    if (url.search || url.hash || !REPOSITORY_PATH.test(url.pathname)) {
      return null;
    }
    if (url.protocol === "https:") {
      return url.hostname.toLowerCase() === RELEASE_HOST && url.port === ""
        ? { transport: "https" }
        : null;
    }
    return {
      transport: "ssh",
      user: decodeURIComponent(url.username),
      host: url.hostname,
      port: url.port,
    };
  }
  const scp = SCP_LIKE.exec(text);
  if (scp && REPOSITORY_PATH.test(scp[3])) {
    return { transport: "ssh", user: scp[1] ?? "", host: scp[2], port: "" };
  }
  return null;
}

function sshProblem({ user, host, port }, { run, env }) {
  if (env.GIT_SSH_COMMAND || env.GIT_SSH) {
    return "Git is told to use another SSH program (GIT_SSH_COMMAND or GIT_SSH), which cannot be asked where it connects";
  }
  const configured = run("git", ["config", "--get", "core.sshCommand"]);
  if (configured?.error || linesOf(configured?.stdout).length > 0) {
    return "Git is told to use another SSH program (core.sshCommand), which cannot be asked where it connects";
  }
  const answer = run("ssh", [
    "-G",
    ...(port ? ["-p", port] : []),
    user ? `${user}@${host}` : host,
  ]);
  if (answer?.error || answer?.status !== 0) {
    return "the SSH client could not say where it connects for that address";
  }
  const settings = new Map(
    linesOf(answer.stdout).map((line) => {
      const [name, ...value] = line.split(/\s+/u);
      return [name.toLowerCase(), value.join(" ")];
    }),
  );
  const routed = ["proxycommand", "proxyjump"].some(
    (name) => settings.has(name) && settings.get(name).toLowerCase() !== "none",
  );
  if (settings.get("hostname")?.toLowerCase() !== RELEASE_HOST || routed) {
    return `the SSH client would not connect to ${RELEASE_HOST} itself for that address`;
  }
  return "";
}

export function releaseAddressProblem(
  address,
  { run = defaultRun, env = process.env } = {},
) {
  const parsed = parseReleaseAddress(address);
  if (!parsed) return `it is not ${RELEASE_REPO} on ${RELEASE_HOST}`;
  return parsed.transport === "ssh" ? sshProblem(parsed, { run, env }) : "";
}

export function assertReleaseAddresses(
  remote,
  { run = defaultRun, env = process.env } = {},
) {
  for (const [use, flags] of [
    ["push", ["--push", "--all"]],
    ["fetch", ["--all"]],
  ]) {
    const answer = run("git", ["remote", "get-url", ...flags, remote]);
    const addresses =
      answer?.error || answer?.status !== 0 ? [] : linesOf(answer.stdout);
    const problem =
      addresses.length === 1
        ? releaseAddressProblem(addresses[0], { run, env })
        : `it has ${addresses.length} ${use} addresses, not one`;
    if (problem) {
      throw new Error(
        `production release reads from and pushes to ${RELEASE_REPO} on ${RELEASE_HOST} only; the ${use} address of remote "${remote}" is refused: ${problem}. The address is not printed: it may hold a secret. Use ${HTTPS_ADDRESS} for it.`,
      );
    }
  }
}
