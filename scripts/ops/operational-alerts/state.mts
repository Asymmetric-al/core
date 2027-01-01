import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { CODES, JOBS, ROLES } from "./catalog.mts";
import type { Job } from "./catalog.mts";

const time = z.iso.datetime();
const code = z.enum(CODES);
const kind = z.enum(["failing", "unknown"]);
const count = z.int().nonnegative().nullable();
const digest = z.string().regex(/^[0-9a-f]{64}$/);

const incident = z.strictObject({
  kind,
  count,
  organizations: count,
  since: time.nullable(),
  openedAt: time,
  clearOnce: z.boolean(),
  reached: z.partialRecord(z.enum(ROLES), digest).optional(),
  told: z.partialRecord(
    z.enum(ROLES),
    z.strictObject({ address: digest, at: time, kind, count }),
  ),
});

const message = z.strictObject({
  id: z.uuid(),
  role: z.enum(ROLES),
  address: digest,
  subject: z.string(),
  text: z.string(),
  codes: z.array(code),
  queuedAt: time,
  providerId: z.string().nullable(),
  attempted: z.boolean().optional(),
});

const contact = z.strictObject({
  address: digest,
  deliveredAt: time.nullable(),
  failedAt: time.nullable(),
});

const recovery = z.strictObject({
  address: digest,
  queuedAt: time.nullable(),
  awaiting: z.array(z.uuid()).optional(),
  due: z.boolean().optional(),
});

export type Recovery = z.infer<typeof recovery>;

export const recoveryDue = (entry: Recovery) =>
  entry.due ?? (!entry.awaiting || entry.queuedAt !== null);

export function makeRecovery(
  address: string,
  queuedAt: string | null,
  options?: { awaiting?: string[]; due?: boolean },
): Recovery {
  const entry: Recovery = { address, queuedAt };

  if (options?.awaiting && options.awaiting.length > 0) {
    entry.awaiting = options.awaiting;

    if (options.due && queuedAt === null) {
      entry.due = true;
    }
  }

  return entry;
}

const stateSchema = z.strictObject({
  version: z.literal(1),
  environment: z.string(),
  incidents: z.partialRecord(code, incident),
  recoveries: z
    .partialRecord(code, z.partialRecord(z.enum(ROLES), recovery))
    .default({}),
  messages: z.array(message),
  contacts: z.partialRecord(z.enum(ROLES), contact),
  lastRun: z.strictObject({ at: time, exitCode: z.int() }).nullable(),
});

export type Incident = z.infer<typeof incident>;

export type Message = z.infer<typeof message>;

export type State = z.infer<typeof stateSchema>;

const LOCK_IS_TAKEN = 75;

const jobSchema = z.strictObject({
  version: z.literal(1),
  job: z.enum(JOBS),
  finishedAt: time,
  succeeded: z.boolean(),
  lastSuccessAt: time.nullable(),
});

export type JobRecord = z.infer<typeof jobSchema>;

export const addressDigest = (address: string) =>
  createHash("sha256").update(address).digest("hex");

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

async function readJson<T>(file: string, schema: z.ZodType<T>) {
  let text: string;

  try {
    text = await readFile(file, "utf-8");
  } catch (error) {
    if (isMissing(error)) {
      return null;
    }

    throw error;
  }

  try {
    return schema.parse(JSON.parse(text));
  } catch {
    throw new Error(
      `${file} is damaged. Keep a copy, remove it and run confirm. Open problems are then told again.`,
    );
  }
}

async function writeJson(file: string, content: State | JobRecord) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const partial = `${file}.${process.pid}.partial`;
  const handle = await open(partial, "w", 0o600);

  try {
    await handle.writeFile(`${JSON.stringify(content, null, 2)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }

  await rename(partial, file);
  const directory = await open(path.dirname(file), "r");

  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

const stateFile = (directory: string) => path.join(directory, "state.json");

export async function readState(
  directory: string,
  environment: string,
): Promise<State> {
  const state = await readJson(stateFile(directory), stateSchema);

  if (state !== null && state.environment !== environment) {
    throw new Error(
      `${stateFile(directory)} belongs to ${state.environment}. Give each environment its own directory.`,
    );
  }

  return (
    state ?? {
      version: 1,
      environment,
      incidents: {},
      recoveries: {},
      messages: [],
      contacts: {},
      lastRun: null,
    }
  );
}

export const writeState = (directory: string, state: State) =>
  writeJson(stateFile(directory), stateSchema.parse(state));

const jobFile = (directory: string, job: Job) =>
  path.join(directory, "jobs", `${job}.json`);

export const readJob = (directory: string, job: Job) =>
  readJson(jobFile(directory, job), jobSchema);

export async function recordJob(
  directory: string,
  job: Job,
  succeeded: boolean,
  at: Date,
) {
  const finishedAt = at.toISOString();

  const earlier = succeeded
    ? null
    : await readJob(directory, job).catch(() => null);

  await writeJson(jobFile(directory, job), {
    version: 1,
    job,
    finishedAt,
    succeeded,
    lastSuccessAt: succeeded ? finishedAt : (earlier?.lastSuccessAt ?? null),
  });
}

function takeLock(descriptor: number, directory: string) {
  const { error, status } = spawnSync(
    "flock",
    ["--exclusive", "--nonblock", "-E", String(LOCK_IS_TAKEN), "3"],
    { stdio: ["ignore", "ignore", "ignore", descriptor] },
  );

  if (status === LOCK_IS_TAKEN) {
    throw new Error("Another run is under way.");
  }

  if (error || status !== 0) {
    throw new Error(
      `${directory} can't be locked. It must be on a local Linux disk, and flock must be installed.`,
    );
  }
}

export async function withLock<T>(directory: string, work: () => Promise<T>) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const handle = await open(directory, "r");

  try {
    takeLock(handle.fd, directory);

    return await work();
  } finally {
    await handle.close();
  }
}
