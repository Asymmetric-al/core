import { z } from "zod";

import { readHead } from "../outside-journal/files.mts";
import { requireLatestManifest } from "../stored-file-copy/manifest.mts";
import { createS3Store, loopbackEndpoint } from "../stored-file-copy/store.mts";
import { CLEAR, JOBS, OFF, UNKNOWN, failing } from "./catalog.mts";
import type { Code, Finding, Findings } from "./catalog.mts";
import { databaseUrl, fromEnv } from "./config.mts";
import type { AlertConfig, StoreConfig } from "./config.mts";
import { DATABASE_CHECKS } from "./database.mts";
import type { AlertDatabase, DatabaseCheck, Heads } from "./database.mts";
import { readJob } from "./state.mts";

const MINUTE = 60_000;
const CLOCK_DRIFT = 5 * MINUTE;
const ANSWER_LIMIT = 10_000;

export type Connect = (url: string) => Promise<AlertDatabase>;

export const settledFor = (config: AlertConfig, check: DatabaseCheck) =>
  config.settled
    .filter((entry) => entry.check === check)
    .map(({ record }) => record);

async function orUnknown(ask: () => Promise<Finding>): Promise<Finding> {
  try {
    return await ask();
  } catch {
    return UNKNOWN;
  }
}

function ageOf(at: string, maxAgeMinutes: number, now: Date): Finding {
  const age = now.getTime() - Date.parse(at);

  if (!Number.isFinite(age) || age < -CLOCK_DRIFT) {
    return UNKNOWN;
  }

  return age > maxAgeMinutes * MINUTE
    ? failing(new Date(at).toISOString())
    : CLEAR;
}

function headsFinding(supabase: Heads, payload: Heads): Finding {
  if (
    supabase.expected === null ||
    supabase.applied === null ||
    (payload.expected === null && payload.applied !== null)
  ) {
    return UNKNOWN;
  }

  return [supabase, payload].every(
    ({ expected, applied }) => expected === applied,
  )
    ? CLEAR
    : failing();
}

async function databaseFindings(
  config: AlertConfig,
  env: NodeJS.ProcessEnv,
  connect: Connect,
): Promise<[Code, Finding][]> {
  const codes: Code[] = [...DATABASE_CHECKS, "schema_mismatch"];

  let database: AlertDatabase;
  const url = databaseUrl(config, env);

  try {
    database = await connect(url);
  } catch {
    return codes.map((code): [Code, Finding] => [code, UNKNOWN]);
  }

  try {
    const findings: [Code, Finding][] = [];

    for (const check of DATABASE_CHECKS) {
      findings.push([
        check,
        await orUnknown(async () => {
          const { count, organizations, since } = await database.summary(
            check,
            settledFor(config, check),
          );

          return count === 0
            ? CLEAR
            : {
                state: "failing",
                count,
                organizations,
                since: since?.toISOString() ?? null,
              };
        }),
      ]);
    }

    findings.push([
      "schema_mismatch",
      await orUnknown(async () => {
        const { supabase, payload } = await database.heads();

        return headsFinding(supabase, payload);
      }),
    ]);

    return findings;
  } finally {
    await database.close().catch(() => undefined);
  }
}

const healthAnswer = z.object({
  status: z.enum(["ok", "behind", "unknown", "error"]),
});

async function askApp(name: string, address: string) {
  const answer = await fetch(
    `${loopbackEndpoint(`apps.${name}`, address)}/api/health/migrations`,
    { redirect: "manual", signal: AbortSignal.timeout(ANSWER_LIMIT) },
  );

  const { status } = healthAnswer.parse(await answer.json());

  if (status === "ok" && answer.ok) {
    return CLEAR;
  }

  return status === "behind" ? failing() : UNKNOWN;
}

async function appFinding(apps: AlertConfig["apps"]): Promise<Finding> {
  if ("off" in apps) {
    return OFF;
  }

  const answers = await Promise.all(
    Object.entries(apps).map(([name, address]) =>
      orUnknown(() => askApp(name, address)),
    ),
  );

  return (
    answers.find(({ state }) => state === "failing") ??
    answers.find(({ state }) => state === "unknown") ??
    CLEAR
  );
}

function openStore(settings: StoreConfig, env: NodeJS.ProcessEnv) {
  return createS3Store(
    {
      endpoint: loopbackEndpoint("endpoint", settings.endpoint),
      region: settings.region,
      bucket: settings.bucket,
      accessKeyId: fromEnv(env, settings.keyIdEnv),
      secretAccessKey: fromEnv(env, settings.keyEnv),
    },
    (address, options) =>
      fetch(address, {
        ...options,
        signal: AbortSignal.timeout(ANSWER_LIMIT),
      }),
  );
}

async function storeFinding(
  settings: StoreConfig | { off: string },
  env: NodeJS.ProcessEnv,
  now: Date,
  completeTo: (store: ReturnType<typeof openStore>) => Promise<string>,
): Promise<Finding> {
  if ("off" in settings) {
    return OFF;
  }

  const store = openStore(settings, env);

  return await orUnknown(async () =>
    ageOf(await completeTo(store), settings.maxAgeMinutes, now),
  );
}

async function jobFinding(
  config: AlertConfig,
  job: (typeof JOBS)[number],
  now: Date,
): Promise<Finding> {
  const settings = config.jobs[job];

  if ("off" in settings) {
    return OFF;
  }

  const record = await readJob(config.stateDirectory, job);

  if (record === null) {
    return UNKNOWN;
  }

  return record.succeeded
    ? ageOf(record.finishedAt, settings.maxAgeMinutes, now)
    : failing(record.lastSuccessAt);
}

export async function collect(
  config: AlertConfig,
  {
    env,
    connect,
    now,
  }: { env: NodeJS.ProcessEnv; connect: Connect; now: Date },
): Promise<Findings> {
  const [database, app, copy, journal, jobs] = await Promise.all([
    databaseFindings(config, env, connect),
    appFinding(config.apps),
    storeFinding(
      config.storedCopy,
      env,
      now,
      async (store) => (await requireLatestManifest(store)).manifest.completeTo,
    ),
    storeFinding(
      config.journal,
      env,
      now,
      async (store) => (await readHead(store)).completeTo,
    ),
    Promise.all(
      JOBS.map(async (job): Promise<[Code, Finding]> => [
        `${job}_failed`,
        await orUnknown(() => jobFinding(config, job, now)),
      ]),
    ),
  ]);

  return new Map<Code, Finding>([
    ...database,
    ["app_mismatch", app],
    ["stored_copy_old", copy],
    ["outside_journal_old", journal],
    ...jobs,
  ]);
}
