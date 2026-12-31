import { readFile, readdir, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { alone } from "../../../../packages/cli/src/store";
import { newHome } from "./asym-and-core";

const ADDRESS = "give.sample-mission.org";

const LONGEST_WAIT_MS = 2000;

async function lockedHome() {
  const home = await newHome();
  const folder = path.join(home, ".config", "asym");
  const lock = path.join(folder, `${ADDRESS}.json.lock`);

  return {
    folder,
    lock,
    ports: { env: {}, home, fetch, out: vi.fn(), err: vi.fn() },
    makeOlder: async (ms: number, file = lock) => {
      const then = new Date(Date.now() - ms);
      await utimes(file, then, then);
    },
    ageOf: async () => Date.now() - (await stat(lock)).mtimeMs,
  };
}

describe("AL-2898: one asym command at a time changes a saved connection", () => {
  it.each([55_000, 120_000])(
    "makes its own lock young again before a step when it is %i ms old",
    async (age) => {
      const { ageOf, folder, lock, makeOlder, ports } = await lockedHome();
      const start = Date.now();

      const seen = await alone(ports, ADDRESS, async (stillAlone) => {
        const owner = await readFile(lock, "utf-8");
        await makeOlder(age);

        return await stillAlone(async () => ({
          age: await ageOf(),
          isOwn: (await readFile(lock, "utf-8")) === owner,
        }));
      });

      expect(seen.age).toBeLessThan(LONGEST_WAIT_MS);
      expect(seen.isOwn).toBe(true);
      expect(Date.now() - start).toBeLessThan(LONGEST_WAIT_MS);
      await expect(readdir(folder)).resolves.toEqual([]);
    },
  );

  it("takes over the lock of a dead run without ever leaving the place free", async () => {
    const { folder, lock, makeOlder, ports } = await lockedHome();

    await alone(ports, ADDRESS, async () => {
      await writeFile(lock, "a dead run");
      await makeOlder(120_000);
      const before = await stat(lock);

      await alone(ports, ADDRESS, async () => {
        await expect(readFile(lock, "utf-8")).resolves.not.toBe("a dead run");
        expect((await stat(lock)).ino).not.toBe(before.ino);
      });
    });

    await expect(readdir(folder)).resolves.toEqual([]);
  });

  it("leaves an old lock alone while another run decides about it", async () => {
    const { folder, lock, makeOlder, ports } = await lockedHome();

    await alone(ports, ADDRESS, async () => {
      await makeOlder(120_000);
      await writeFile(`${lock}.dead`, "another run");
    });

    await expect(readdir(folder)).resolves.toEqual([
      `${ADDRESS}.json.lock`,
      `${ADDRESS}.json.lock.dead`,
    ]);
  });

  it("takes away what a run left that died while it decided about a lock", async () => {
    const { folder, lock, makeOlder, ports } = await lockedHome();

    await alone(ports, ADDRESS, async () => {
      await writeFile(lock, "a dead run");
      await makeOlder(120_000);
      await writeFile(`${lock}.dead`, "a dead run");
      await makeOlder(120_000, `${lock}.dead`);

      await expect(alone(ports, ADDRESS, async () => "worked")).resolves.toBe(
        "worked",
      );
    });

    await expect(readdir(folder)).resolves.toEqual([]);
  });
});
