import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";

import { z } from "zod";

import type { Ports } from "./ports";
import { EXIT, ProblemError, folderNotUsable, tryLater } from "./problem";

const OWNER_ONLY_FOLDER = 0o700;

const OWNER_ONLY_FILE = 0o600;

const ROOM_BYTES = 8192;

const LOCK_IS_DEAD_MS = 60_000;

const LOCK_IS_SURE_MS = 50_000;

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

export async function requireRoom(ports: Ports, address: string) {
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

const createLock = (lock: string, owner: string): Promise<boolean> =>
  writeFile(lock, owner, { flag: "wx", mode: OWNER_ONLY_FILE })
    .then(() => true)
    .catch(onlyWhen("EEXIST", false));

const ageOf = (lock: string): Promise<number> =>
  stat(lock)
    .then(({ mtimeMs }) => Date.now() - mtimeMs)
    .catch(() => 0);

const isDead = async (lock: string) => (await ageOf(lock)) > LOCK_IS_DEAD_MS;

async function guarded(
  lock: string,
  owner: string,
  change: () => Promise<boolean>,
): Promise<boolean> {
  const guard = `${lock}.dead`;

  if (!(await createLock(guard, owner))) {
    if (await isDead(guard)) {
      await rm(guard, { force: true });
    }

    return false;
  }

  try {
    return await change();
  } finally {
    await rm(guard, { force: true }).catch(() => null);
  }
}

async function takeLock(lock: string, owner: string): Promise<boolean> {
  if (await createLock(lock, owner)) {
    return true;
  }

  if (!(await isDead(lock))) {
    return false;
  }

  return await guarded(lock, owner, async () => {
    const isFree = await isDead(lock);

    if (isFree) {
      await replaceFile(lock, owner);
    }

    return isFree;
  });
}

const isOwn = async (lock: string, owner: string) =>
  (await readFile(lock, "utf-8").catch(() => "")) === owner;

async function keepLock(lock: string, owner: string): Promise<boolean> {
  if ((await ageOf(lock)) < LOCK_IS_SURE_MS) {
    return await isOwn(lock, owner);
  }

  return await guarded(lock, owner, async () => {
    const isKept = await isOwn(lock, owner);

    if (isKept) {
      const now = new Date();
      await utimes(lock, now, now);
    }

    return isKept;
  }).catch(() => false);
}

async function leaveLock(lock: string, owner: string) {
  if (await keepLock(lock, owner)) {
    await rm(lock, { force: true }).catch(() => null);
  }
}

export type StillAlone = <Answer>(
  step: () => Promise<Answer>,
) => Promise<Answer>;

export async function alone<Answer>(
  ports: Ports,
  address: string,
  work: (stillAlone: StillAlone) => Promise<Answer>,
): Promise<Answer> {
  const lock = `${fileOf(ports, address)}.lock`;
  const owner = randomUUID();
  const until = Date.now() + WAIT_FOR_LOCK_MS;

  await requireRoom(ports, address);

  while (!(await takeLock(lock, owner))) {
    if (Date.now() > until) {
      throw tryLater(address);
    }

    await pause(LOOK_AGAIN_MS);
  }

  const stillAlone: StillAlone = async (step) =>
    (await keepLock(lock, owner))
      ? await step()
      : await alone(ports, address, step);

  try {
    return await work(stillAlone);
  } finally {
    await leaveLock(lock, owner);
  }
}
