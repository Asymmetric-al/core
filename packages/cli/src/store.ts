import { createHash, randomUUID } from "node:crypto";
import { chmodSync, lstatSync, writeFileSync } from "node:fs";
import {
  chmod,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";

import { z } from "zod";

import type { Ports } from "./ports";
import {
  EXIT,
  ProblemError,
  folderNotUsable,
  lockNotUsable,
  tryLater,
} from "./problem";

const OWNER_ONLY_FOLDER = 0o700;

const OWNER_ONLY_FILE = 0o600;

const ROOM_BYTES = 8192;

const ANOTHER_HOLDS_IT = 5;

const WAIT_FOR_LOCK_MS = 30_000;

const LOOK_AGAIN_MS = 100;

const connectionSchema = z.object({
  loginId: z.union([z.guid(), z.hash("sha256")]).optional(),
  address: z.string(),
  issuer: z.url(),
  tokenEndpoint: z.url(),
  revocationEndpoint: z.url(),
  accessToken: z.string(),
  refreshToken: z.string().min(1),
  accessExpiresAt: z.number(),
  rights: z.array(z.string()),
});

const legacyLoginId = (refreshToken: string) =>
  createHash("sha256")
    .update("asym:legacy-login:")
    .update(refreshToken)
    .digest("hex");

const savedSchema = z
  .string()
  .transform((text, context) => {
    try {
      return z.json().parse(JSON.parse(text));
    } catch {
      context.addIssue("This is not JSON.");

      return z.NEVER;
    }
  })
  .pipe(connectionSchema)
  .transform((saved) => ({
    ...saved,
    loginId: saved.loginId ?? legacyLoginId(saved.refreshToken),
  }));

export type Connection = z.infer<typeof savedSchema>;

export function folderOf({ env, home }: Ports): string {
  const { ASYM_CONFIG_DIR: own = "", XDG_CONFIG_HOME: shared = "" } = env;

  if (own !== "" && !path.isAbsolute(own)) {
    throw new ProblemError(
      EXIT.invalid,
      "ASYM_CONFIG_DIR isn’t a whole path.",
      {
        code: "invalid_input",
        suggestion:
          "Write the path from the root of the disk, or leave it out.",
      },
    );
  }

  return own === ""
    ? path.join(
        path.isAbsolute(shared) ? shared : path.join(home, ".config"),
        "asym",
      )
    : own;
}

const fileOf = (ports: Ports, address: string) =>
  path.join(folderOf(ports), `${address}.json`);

const onlyWhen =
  <Instead>(code: string, instead: Instead) =>
  (error: NodeJS.ErrnoException): Instead => {
    if (error.code !== code) {
      throw error;
    }

    return instead;
  };

export async function savedAddresses(ports: Ports): Promise<string[]> {
  const names = await readdir(folderOf(ports)).catch(
    onlyWhen<string[]>("ENOENT", []),
  );

  return names
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .toSorted();
}

export async function readConnection(
  ports: Ports,
  address: string,
): Promise<Connection | null> {
  const text = await readFile(fileOf(ports, address), "utf-8").catch(
    onlyWhen("ENOENT", ""),
  );

  return savedSchema.safeParse(text).data ?? null;
}

async function writeDraft(file: string, text: string): Promise<string> {
  const draft = `${file}.${randomUUID()}`;

  try {
    await writeFile(draft, text, { flag: "wx", mode: OWNER_ONLY_FILE });
  } catch (error) {
    await rm(draft, { force: true });

    throw error;
  }

  return draft;
}

async function requireRoom(ports: Ports, address: string) {
  const folder = folderOf(ports);

  try {
    await mkdir(folder, { recursive: true, mode: OWNER_ONLY_FOLDER });
    await chmod(folder, OWNER_ONLY_FOLDER);
    await rm(await writeDraft(fileOf(ports, address), " ".repeat(ROOM_BYTES)));
  } catch {
    throw folderNotUsable(folder);
  }
}

async function replaceFile(file: string, text: string) {
  const draft = await writeDraft(file, text);

  try {
    await rename(draft, file);
  } catch (error) {
    await rm(draft, { force: true });

    throw error;
  }
}

export const saveConnection = (ports: Ports, connection: Connection) =>
  replaceFile(fileOf(ports, connection.address), JSON.stringify(connection));

export async function forgetLogin(
  ports: Ports,
  { address, loginId }: Connection,
): Promise<Connection | null> {
  const saved = await readConnection(ports, address);

  if (saved?.loginId !== loginId) {
    return saved;
  }

  await rm(fileOf(ports, address), { force: true });

  return null;
}

function openLock(file: string): DatabaseSync {
  const found = lstatSync(file, { throwIfNoEntry: false });

  if (!found) {
    writeFileSync(file, "", { flag: "a", mode: OWNER_ONLY_FILE });
  } else if (!found.isFile()) {
    throw lockNotUsable(file);
  }

  chmodSync(file, OWNER_ONLY_FILE);

  return new DatabaseSync(file, { timeout: 0 });
}

function takeLock(lock: DatabaseSync): boolean {
  try {
    lock.exec("BEGIN EXCLUSIVE");

    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      "errcode" in error &&
      error.errcode === ANOTHER_HOLDS_IT
    ) {
      return false;
    }

    throw error;
  }
}

async function waitForLock(
  ports: Ports,
  address: string,
): Promise<DatabaseSync> {
  const file = path.join(folderOf(ports), `${address}.lock`);
  const until = Date.now() + WAIT_FOR_LOCK_MS;
  let lock: DatabaseSync | undefined;

  try {
    lock = openLock(file);

    while (!takeLock(lock)) {
      if (Date.now() > until) {
        throw tryLater(address);
      }

      await pause(LOOK_AGAIN_MS);
    }

    return lock;
  } catch (error) {
    lock?.close();

    throw error instanceof ProblemError ? error : lockNotUsable(file);
  }
}

export async function alone<Answer>(
  ports: Ports,
  address: string,
  work: () => Promise<Answer>,
): Promise<Answer> {
  await requireRoom(ports, address);
  const lock = await waitForLock(ports, address);

  try {
    return await work();
  } finally {
    lock.close();
  }
}
