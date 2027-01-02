import { readFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { isLoopbackDatabaseUrl } from "../../../packages/env/src/database-url.mjs";
import { loopbackEndpoint } from "../stored-file-copy/store.mts";

const filled = z.string().trim().min(1).max(200);
const variable = z.string().regex(/^[A-Z][A-Z0-9_]*$/);
const minutes = z.int().min(1).max(527_040);
const off = z.strictObject({ off: filled });

const person = z.strictObject({
  name: filled,
  email: z.string().trim().toLowerCase().pipe(z.email()),
});

const store = z.strictObject({
  endpoint: z.string(),
  region: filled.default("us-east-1"),
  bucket: filled,
  keyIdEnv: variable,
  keyEnv: variable,
  maxAgeMinutes: minutes,
});

const job = z.union([z.strictObject({ maxAgeMinutes: minutes }), off]);

const configSchema = z
  .strictObject({
    version: z.literal(1),
    environment: z.string().regex(/^[a-z0-9-]{1,40}$/),
    responsible: person,
    backup: person,
    stateDirectory: z
      .string()
      .refine((value) => path.isAbsolute(value), "must be absolute"),
    remindAfterHours: z.int().min(1).max(168).default(24),
    channel: z.strictObject({
      endpoint: z.string(),
      keyEnv: variable,
      from: z.email(),
    }),
    database: z.strictObject({ urlEnv: variable }),
    apps: z.union([
      z.strictObject({
        admin: z.string(),
        donor: z.string(),
        missionary: z.string(),
      }),
      off,
    ]),
    storedCopy: z.union([store, off]),
    journal: z.union([store, off]),
    jobs: z.strictObject({
      database_backup: job,
      stored_file_copy: job,
      outside_journal_write: job,
      restore_rehearsal: job,
    }),
    settled: z
      .array(
        z.strictObject({
          check: z.enum([
            "jobs_failed",
            "publication_failed",
            "mail_uncertain",
          ]),
          record: filled,
          reason: filled,
        }),
      )
      .default([]),
  })
  .refine(({ responsible, backup }) => responsible.email !== backup.email, {
    path: ["backup"],
    error: "must be another person than the responsible one",
  });

export type AlertConfig = z.infer<typeof configSchema>;

export type StoreConfig = z.infer<typeof store>;

export async function readConfig(file: string): Promise<AlertConfig> {
  let content: unknown;

  try {
    content = JSON.parse(await readFile(file, "utf-8"));
  } catch {
    throw new Error(`${file} can't be read as JSON.`);
  }

  const parsed = configSchema.safeParse(content);

  if (!parsed.success) {
    throw new Error(
      `${file} is not complete:\n${z.prettifyError(parsed.error)}`,
    );
  }

  const config = parsed.data;
  loopbackEndpoint("channel.endpoint", config.channel.endpoint);

  for (const [name, source] of [
    ["storedCopy", config.storedCopy],
    ["journal", config.journal],
  ] as const) {
    if (!("off" in source)) {
      loopbackEndpoint(`${name}.endpoint`, source.endpoint);
    }
  }

  if (!("off" in config.apps)) {
    for (const [name, address] of Object.entries(config.apps)) {
      loopbackEndpoint(`apps.${name}`, address);
    }
  }

  return config;
}

export function fromEnv(env: NodeJS.ProcessEnv, name: string) {
  const value = env[name];

  if (!value) {
    throw new Error(`${name} is named in the configuration and is not set.`);
  }

  return value;
}

export function databaseUrl(config: AlertConfig, env: NodeJS.ProcessEnv) {
  const url = fromEnv(env, config.database.urlEnv);

  if (!isLoopbackDatabaseUrl(url)) {
    throw new Error("The database must be on this machine.");
  }

  return url;
}
