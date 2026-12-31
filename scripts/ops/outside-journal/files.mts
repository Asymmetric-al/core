import { z } from "zod";

import type { FileStore } from "../stored-file-copy/store.mts";

export const HANDOVER = "support_transferred";

export const KINDS = [
  "organization_closed",
  "monthly_gift_stopped",
  HANDOVER,
] as const;

const GENERATION = "generation.json";
const HEAD = "head.json";
const RECORDS = "records/";

const version = z.literal(1);

const generationFile = z.strictObject({
  version,
  journal: z.uuid(),
  generation: z.int().positive(),
});

const headFile = z.strictObject({
  version,
  writer: z.string().min(1),
  checkpoint: z.uuid().nullable(),
  first: z.int().positive(),
  last: z.int().nonnegative(),
  completeTo: z.iso.datetime(),
  startedAt: z.iso.datetime(),
});

const recordFile = z
  .strictObject({
    version,
    position: z.int().positive(),
    kind: z.enum(KINDS),
    organization: z.guid(),
    subject: z.guid(),
    recordedAt: z.iso.datetime(),
  })
  .refine(
    ({ kind, organization, subject }) =>
      kind !== "organization_closed" || subject === organization,
  );

export type Generation = Omit<z.infer<typeof generationFile>, "version">;

export type Head = Omit<z.infer<typeof headFile>, "version">;

export type JournalRecord = Omit<z.infer<typeof recordFile>, "version">;

const recordKey = (position: number) =>
  `${RECORDS}${String(position).padStart(12, "0")}.json`;

const textOf = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

async function readText(store: FileStore, key: string) {
  const file = await store.read(key);

  if (file === "unreadable") {
    throw new Error(`The store cannot read ${key}.`);
  }

  return file === null ? null : textOf(file.bytes);
}

async function findFile<T>(
  store: FileStore,
  key: string,
  schema: z.ZodType<T>,
) {
  const text = await readText(store, key);

  if (text === null) {
    return null;
  }

  let content: unknown;

  try {
    content = JSON.parse(text);
  } catch {
    throw new Error(`The store holds invalid JSON at ${key}.`);
  }

  const parsed = schema.safeParse(content);

  if (!parsed.success) {
    throw new Error(`This version of the script cannot read ${key}.`);
  }

  return parsed.data;
}

async function readFile<T>(
  store: FileStore,
  key: string,
  schema: z.ZodType<T>,
) {
  const file = await findFile(store, key, schema);

  if (file === null) {
    throw new Error(`The store holds no ${key}.`);
  }

  return file;
}

async function writeFile<T>(
  store: FileStore,
  key: string,
  schema: z.ZodType<T>,
  content: T,
) {
  const text = JSON.stringify(schema.parse(content));
  await store.write(key, new TextEncoder().encode(text), "application/json");

  if ((await readText(store, key)) !== text) {
    throw new Error(`The store did not keep ${key} as it was written.`);
  }
}

export async function requireEmptyStore(store: FileStore) {
  const held = await store.list("");

  if ([...held.keys()].some((key) => key !== GENERATION)) {
    throw new Error("A journal starts in an empty bucket. This one is not.");
  }
}

export const readGeneration = (store: FileStore) =>
  readFile(store, GENERATION, generationFile);

export const writeGeneration = (store: FileStore, generation: Generation) =>
  writeFile(store, GENERATION, generationFile, { version: 1, ...generation });

export const readHead = (store: FileStore) => readFile(store, HEAD, headFile);

export const writeHead = (store: FileStore, head: Head) =>
  writeFile(store, HEAD, headFile, { version: 1, ...head });

export async function findRecord(store: FileStore, position: number) {
  const record = await findFile(store, recordKey(position), recordFile);

  if (record !== null && record.position !== position) {
    throw new Error(`The store holds another record at position ${position}.`);
  }

  return record;
}

export async function matchesRecordRange(
  store: FileStore,
  first: number,
  next: number,
) {
  const held = await store.list(RECORDS);

  for (let position = first; position < next; position += 1) {
    if (!held.has(recordKey(position))) {
      return false;
    }
  }

  for (const key of held.keys()) {
    const position = Number(key.slice(RECORDS.length, -".json".length));

    if (
      !Number.isSafeInteger(position) ||
      position < 1 ||
      position >= next ||
      key !== recordKey(position)
    ) {
      return false;
    }
  }

  return true;
}

export async function readRecords(store: FileStore, { first, last }: Head) {
  const records: JournalRecord[] = [];

  for (let position = first; ; position += 1) {
    const record = await findRecord(store, position);

    if (record !== null) {
      records.push(record);
    } else if (position > last) {
      if (!(await matchesRecordRange(store, first, position))) {
        throw new Error(
          `The store listing disagrees with the records read up to ${recordKey(position)}. Keep the target offline.`,
        );
      }

      return records;
    } else {
      throw new Error(`The store holds no ${recordKey(position)}.`);
    }
  }
}

export async function addRecord(store: FileStore, record: JournalRecord) {
  const content = { version: 1 as const, ...record };
  const key = recordKey(record.position);
  const held = await readText(store, key);

  if (held === null) {
    await writeFile(store, key, recordFile, content);
  } else if (held !== JSON.stringify(recordFile.parse(content))) {
    throw new Error(
      `The store holds another record at position ${record.position}. Another database writes to it.`,
    );
  }
}

export async function removeRecordsBefore(store: FileStore, position: number) {
  const old = [...(await store.list(RECORDS)).keys()].filter(
    (key) => key < recordKey(position),
  );

  for (const key of old) {
    await store.remove(key);
  }

  return old.length;
}
