import {
  chmod,
  mkdir,
  readFile,
  readdir,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { setTimeout as pause } from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";

import { alone, savedAddresses } from "../../../../packages/cli/src/store";
import { newHome } from "./asym-and-core";

const ADDRESS = "give.sample-mission.org";

const OTHER_ADDRESS = "give.other-mission.org";

const OWNER_ONLY = process.platform === "win32" ? {} : { mode: 0o600 };

const LOCK = `${ADDRESS}.lock`;

async function newFolder() {
  const home = await newHome();
  const folder = path.join(home, ".config", "asym");
  await mkdir(folder, { recursive: true });

  return {
    folder,
    lock: path.join(folder, LOCK),
    ports: { env: {}, home, fetch, out: vi.fn(), err: vi.fn() },
  };
}

describe("AL-2898: one asym command at a time changes a saved connection", () => {
  it("leaves an empty lock file that only this user can read, and lists no address for it", async () => {
    const { folder, lock, ports } = await newFolder();

    await expect(alone(ports, ADDRESS, async () => "worked")).resolves.toBe(
      "worked",
    );

    await expect(readdir(folder)).resolves.toEqual([LOCK]);
    await expect(readFile(lock, "utf-8")).resolves.toBe("");
    await expect(savedAddresses(ports)).resolves.toEqual([]);
    expect({ mode: (await stat(lock)).mode & 0o777 }).toMatchObject(OWNER_ONLY);
  });

  it.each(["no file", "a file that others may read", "a read-only file"])(
    "lets commands in one process work one after another when they find %s",
    async (found) => {
      const { lock, ports } = await newFolder();

      if (found !== "no file") {
        await writeFile(lock, "");
        await chmod(lock, found === "a read-only file" ? 0o400 : 0o644);
      }

      const order: string[] = [];

      const work = (name: string) =>
        alone(ports, ADDRESS, async () => {
          order.push(`${name} in`);
          await pause(50);
          order.push(`${name} out`);
        });

      await Promise.all(["a", "b", "c"].map(work));

      const names = order.flatMap((step) =>
        step.endsWith(" in") ? [step.slice(0, 1)] : [],
      );

      expect(names.toSorted()).toEqual(["a", "b", "c"]);
      expect(order).toEqual(
        names.flatMap((name) => [`${name} in`, `${name} out`]),
      );
    },
  );

  it("lets a command work at one address while another works at a second one", async () => {
    const { ports } = await newFolder();

    await expect(
      alone(ports, ADDRESS, () =>
        alone(ports, OTHER_ADDRESS, async () => "worked"),
      ),
    ).resolves.toBe("worked");
  });

  it("lets the next command work after one that failed, and passes its error on", async () => {
    const { ports } = await newFolder();
    const failed = new Error("failed");

    await expect(
      alone(ports, ADDRESS, () => Promise.reject(failed)),
    ).rejects.toBe(failed);
    await expect(alone(ports, ADDRESS, async () => "worked")).resolves.toBe(
      "worked",
    );
  });

  it.each([
    ["is damaged", (lock: string) => writeFile(lock, "not a lock")],
    ["is a folder", (lock: string) => mkdir(lock)],
    ["is a link", (lock: string) => symlink("elsewhere", lock)],
  ])(
    "never works without the lock when its file %s, and names the file",
    async (_what, spoil) => {
      const { lock, ports } = await newFolder();
      await spoil(lock);
      const work = vi.fn(async () => "worked");

      await expect(alone(ports, ADDRESS, work)).rejects.toMatchObject({
        exit: 1,
        message: `asym can’t use its lock file ${lock}.`,
        details: { code: "lock_not_usable" },
      });
      expect(work).not.toHaveBeenCalled();
    },
  );

  it("changes nothing about a file that a link in the lock's place leads to", async () => {
    const { folder, lock, ports } = await newFolder();
    const other = path.join(folder, "other");
    await writeFile(other, "");
    await chmod(other, 0o644);
    const before = await stat(other);
    await symlink(other, lock);

    await expect(
      alone(ports, ADDRESS, async () => "worked"),
    ).rejects.toMatchObject({ details: { code: "lock_not_usable" } });
    expect((await stat(other)).mode).toBe(before.mode);
  });

  it("works beside a file that an early version of asym used as its lock", async () => {
    const { folder, ports } = await newFolder();
    await writeFile(path.join(folder, `${ADDRESS}.json.lock`), "an old run");

    await expect(alone(ports, ADDRESS, async () => "worked")).resolves.toBe(
      "worked",
    );
  });
});
