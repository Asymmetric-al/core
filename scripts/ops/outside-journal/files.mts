import { createHash } from "node:crypto";

import { z } from "zod";

import type { FileStore } from "../stored-file-copy/store.mts";

export const HANDOVER = "support_transferred";

const LOGIN_KINDS = [
  "login_closed",
  "login_locked",
  "operator_removed",
] as const;

const MOVES = ["account_moved", "account_moved_back"] as const;

export const IDENTITY_KINDS = [
  "person_erased",
  ...LOGIN_KINDS,
  "access_revoked",
  "admin_ended",
  "invitation_revoked",
  ...MOVES,
] as const;

export const KINDS = [
  "organization_closed",
  "monthly_gift_stopped",
  HANDOVER,
  ...IDENTITY_KINDS,
] as const;

type Kind = (typeof KINDS)[number];

const WITH_RELATED: readonly Kind[] = [
  "person_erased",
  "login_locked",
  "access_revoked",
  "admin_ended",
  ...MOVES,
];

const holds = (kinds: readonly Kind[], kind: Kind) => kinds.includes(kind);

export const isIdentity = (kind: Kind) => holds(IDENTITY_KINDS, kind);

export const isMove = (kind: Kind) => holds(MOVES, kind);

const GENERATION = "generation.json";
const HEAD = "head.json";
const RECORDS = "records/";

const version = z.literal(1);

const digest = z.string().regex(/^[0-9a-f]{64}$/);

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
  base: digest,
  digest,
  completeTo: z.iso.datetime(),
  startedAt: z.iso.datetime(),
});

const recordFile = z
  .strictObject({
    version,
    position: z.int().positive(),
    kind: z.enum(KINDS),
    organization: z.guid().nullable(),
    subject: z.guid(),
    related: z.guid().optional(),
    recordedAt: z.iso.datetime(),
  })
  .refine(
    ({ kind, organization, subject, related }) =>
      (organization === null) === holds(LOGIN_KINDS, kind) &&
      (related !== undefined) === holds(WITH_RELATED, kind) &&
      (kind !== "organization_closed" || subject === organization),
  );

export type Generation = Omit<z.infer<typeof generationFile>, "version">;

export type Head = Omit<z.infer<typeof headFile>, "version">;

export type JournalRecord = Omit<z.infer<typeof recordFile>, "version">;

export interface Receipt {
  position: number;
  digest: string;
}

export function readReceipt(text: string): Receipt {
  const [, position, chain] = /^(\d{1,12}):([0-9a-f]{64})$/.exec(text) ?? [];

  if (position === undefined || chain === undefined) {
    throw new Error(
      "--receipt must be a receipt that start or write printed, such as 12:<64 hexadecimal digits>.",
    );
  }

  return { position: Number(position), digest: chain };
}

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

export const firstLink = (journal: string) => sha256(journal);

const nextLink = (previous: string, record: JournalRecord) =>
  sha256(
    `${previous}\n${JSON.stringify(recordFile.parse({ version: 1, ...record }))}`,
  );

export function linkOver(from: string, records: readonly JournalRecord[]) {
  let link = from;

  for (const record of records) {
    link = nextLink(link, record);
  }

  return link;
}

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

async function readRange(store: FileStore, { first, last }: Head) {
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

export async function readRecords(
  store: FileStore,
  head: Head,
  receipts: readonly Receipt[] = [],
) {
  const records = await readRange(store, head);
  const links = new Map([[head.first - 1, head.base]]);
  let link = head.base;

  for (const record of records) {
    link = nextLink(link, record);
    links.set(record.position, link);
  }

  if (links.get(head.last) !== head.digest) {
    throw new Error(
      "A decision in the store is not the one that was written. Keep the target offline and find an intact copy.",
    );
  }

  for (const { position, digest: seen } of receipts) {
    if (position > head.last) {
      throw new Error(
        `This store ends at position ${head.last}, but it held position ${position} before. It is an old copy. Keep the target offline and find the current store.`,
      );
    }

    if (position < head.first - 1) {
      throw new Error(
        `The receipt for position ${position} is older than the store reaches. Use the newest receipt.`,
      );
    }

    if (links.get(position) !== seen) {
      throw new Error(
        `The decisions up to position ${position} are not the ones of the receipt. Keep the target offline and find the right store.`,
      );
    }
  }

  return records;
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
