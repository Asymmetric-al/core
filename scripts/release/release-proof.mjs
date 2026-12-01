import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const RELEASE_PROOF_ENV = "ASYM_RELEASE_PRODUCTION_PROOF";
export const RELEASE_PROOF_FILE = "proof.json";
export const RELEASE_PROOF_MAX_AGE_MS = 15 * 60_000;
export const RELEASE_PROFILE = "ci:preflight -- --full";

const FULL_COMMIT = /^[0-9a-f]{40}$/u;
const OTHERS_MAY_TOUCH = 0o077;

export function addressDigest(address) {
  return createHash("sha256").update(String(address)).digest("hex");
}

export function createReleaseProofDirectory() {
  const directory = mkdtempSync(path.join(tmpdir(), "core-release-proof-"));
  process.on("exit", () => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

export function writeReleaseProof({
  directory,
  commit,
  passedAt,
  remote,
  address,
  writer = process.pid,
}) {
  const file = path.join(directory, RELEASE_PROOF_FILE);
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      commit,
      profile: RELEASE_PROFILE,
      passedAt: new Date(passedAt).toISOString(),
      remote,
      address: addressDigest(address),
      writer,
    }),
    { mode: 0o600, flag: "wx" },
  );
  return file;
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function notPrivate(entry, owner) {
  return (
    owner !== undefined &&
    (entry.uid !== owner || (entry.mode & OTHERS_MAY_TOUCH) !== 0)
  );
}

const isText = (value) => typeof value === "string" && value.length > 0;

export function readReleaseProof({
  file,
  commit,
  remote,
  address,
  now = Date.now(),
  isAlive = processIsAlive,
  owner = process.getuid?.(),
}) {
  const refuse = (reason) => ({ ok: false, reason });
  if (
    typeof file !== "string" ||
    !path.isAbsolute(file) ||
    path.basename(file) !== RELEASE_PROOF_FILE
  ) {
    return refuse("the proof is not named by the path the command gives it");
  }
  let proof;
  try {
    const entry = lstatSync(file);
    const directory = lstatSync(path.dirname(file));
    if (!entry.isFile() || !directory.isDirectory()) {
      return refuse("the proof is not a plain file in a directory");
    }
    if (notPrivate(entry, owner) || notPrivate(directory, owner)) {
      return refuse("the proof or its directory is open to another user");
    }
    proof = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return refuse("the proof cannot be read");
  }
  if (proof?.version !== 1 || proof.profile !== RELEASE_PROFILE) {
    return refuse("the proof is not of the full profile");
  }
  if (!FULL_COMMIT.test(String(commit ?? "")) || proof.commit !== commit) {
    return refuse("the proof names another commit than the one pushed");
  }
  if (
    !isText(remote) ||
    !isText(address) ||
    proof.remote !== remote ||
    proof.address !== addressDigest(address)
  ) {
    return refuse("the proof was written for a push to another remote");
  }
  const passedAt = Date.parse(proof.passedAt);
  if (
    Number.isNaN(passedAt) ||
    passedAt > now + 1_000 ||
    now - passedAt > RELEASE_PROOF_MAX_AGE_MS
  ) {
    return refuse("the proof is older than fifteen minutes, or has no time");
  }
  if (
    !Number.isInteger(proof.writer) ||
    proof.writer <= 0 ||
    !isAlive(proof.writer)
  ) {
    return refuse("the command that wrote the proof is no longer running");
  }
  return { ok: true, commit, passedAt: proof.passedAt };
}

export function consumeReleaseProof(file) {
  rmSync(file, { force: true });
}
