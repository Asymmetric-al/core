import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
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
});

const contact = z.strictObject({
  address: digest,
  deliveredAt: time.nullable(),
  failedAt: time.nullable(),
});

const stateSchema = z.strictObject({
  version: z.literal(1),
  environment: z.string(),
  incidents: z.partialRecord(code, incident),
  messages: z.array(message),
  contacts: z.partialRecord(z.enum(ROLES), contact),
  lastRun: z.strictObject({ at: time, exitCode: z.int() }).nullable(),
});

export type Incident = z.infer<typeof incident>;

export type Message = z.infer<typeof message>;

export type State = z.infer<typeof stateSchema>;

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

function isRunning(pid: number) {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return !(
      error instanceof Error &&
      "code" in error &&
      error.code === "ESRCH"
    );
  }
}

async function takeLock(file: string) {
  for (const last of [false, true]) {
    try {
      const handle = await open(file, "wx", 0o600);
      await handle.writeFile(String(process.pid));
      await handle.close();

      return;
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "EEXIST"
      )) {
        throw error;
      }
    }

    const holder = Number(await readFile(file, "utf-8").catch(() => ""));

    if (last || !Number.isSafeInteger(holder) || holder < 1) {
      break;
    }

    if (isRunning(holder)) {
      break;
    }

    await rm(file, { force: true });
  }

  throw new Error(
    `Another run is under way. If none is, remove ${file} and run again.`,
  );
}

export async function withLock<T>(directory: string, work: () => Promise<T>) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, "lock");
  await takeLock(file);

  try {
    return await work();
  } finally {
    await rm(file, { force: true });
  }
}
