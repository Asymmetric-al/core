import { fork, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { setTimeout as pause } from "node:timers/promises";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { HOST } from "../api/agent-endpoint/endpoint-requests";
import { CORE, backTo, newHome, problemIn } from "./asym-and-core";

const PROGRAM = path.join(
  mkdtempSync(path.join(tmpdir(), "asym-process-")),
  "asym.mjs",
);

const REPORT = "accounting report read --json";

const LOGIN = `auth login --address ${HOST}`;

const LOGOUT = "auth logout";

const TIME_TO_PASS_MS = 1500;

const SOONER_THAN_THE_LONGEST_WAIT_MS = 20_000;

const waitingSchema = z.object({ waiting: z.object({ open: z.url() }) });

const running = new Set<ChildProcess>();

function start(home: string, words: string, env: Record<string, string> = {}) {
  const child = fork(PROGRAM, words.split(" "), {
    env: { NODE_ENV: "test", PATH: process.env.PATH, ASYM_HOME: home, ...env },
    execArgv: [],
    silent: true,
  });

  const reached: string[] = [];
  const texts = { out: "", err: "" };
  running.add(child);
  child.on("message", (place) => {
    reached.push(z.string().parse(place));
  });
  child.stdout?.on("data", (chunk) => {
    texts.out += String(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    texts.err += String(chunk);
  });

  const ended = Promise.withResolvers<number | null>();
  child.on("error", ended.reject);
  child.on("close", (exit) => {
    running.delete(child);
    ended.resolve(exit);
  });

  return {
    child,
    reached,
    texts,
    ended: ended.promise,
    savesAs: `from ${child.pid}`,
    reaches: (place: string) =>
      expect
        .poll(() => reached, { timeout: 30_000, message: texts.err })
        .toContain(place),
    goOn: () => child.send("go on"),
    asksThePerson: () =>
      expect.poll(() => texts.err, { timeout: 30_000 }).toContain("\n"),
    allow: async () => {
      const { waiting } = waitingSchema.parse(JSON.parse(texts.err));

      await backTo(new URL(waiting.open), { code: "a code" });
    },
  };
}

const folderIn = (home: string) => path.join(home, ".config", "asym");

const fileIn = (home: string) => path.join(folderIn(home), `${HOST}.json`);

async function homeWithEndedAccess() {
  const home = await newHome();
  await mkdir(folderIn(home), { recursive: true });
  await writeFile(
    fileIn(home),
    JSON.stringify({
      loginId: "50000000-0000-4000-8000-000000000001",
      address: HOST,
      issuer: CORE,
      tokenEndpoint: `${CORE}/oauth/token`,
      revocationEndpoint: `${CORE}/oauth/revoke`,
      accessToken: "access",
      refreshToken: "from before",
      accessExpiresAt: 0,
      rights: ["accounting.view"],
    }),
  );

  return home;
}

const savedBy = async (home: string) =>
  z
    .object({ refreshToken: z.string() })
    .parse(JSON.parse(await readFile(fileIn(home), "utf-8"))).refreshToken;

async function letTimePass(home: string) {
  const then = new Date(Date.now() - 120_000);
  const names = await readdir(folderIn(home));

  await Promise.all(
    names.map((name) => utimes(path.join(folderIn(home), name), then, then)),
  );
}

describe.skipIf(process.platform === "win32")(
  "AL-2898: asym commands in several processes change a connection one at a time",
  () => {
    beforeAll(() => {
      const built = spawnSync(
        "bun",
        [
          "build",
          path.join(import.meta.dirname, "asym-process.ts"),
          "--target=node",
          `--outfile=${PROGRAM}`,
        ],
        { encoding: "utf-8" },
      );

      if (built.status !== 0) {
        throw new Error(built.stderr);
      }
    });

    afterEach(() => {
      for (const child of running) {
        child.kill("SIGKILL");
      }
    });

    afterAll(() => rm(path.dirname(PROGRAM), { recursive: true, force: true }));

    it.each([
      { command: LOGOUT, change: `remove ${HOST}.json` },
      { command: REPORT, change: `save ${HOST}.json` },
    ])(
      "leaves the newer sign-in in place when `$command` rests before its change for longer than any age",
      async ({ command, change }) => {
        const home = await homeWithEndedAccess();
        const newer = start(home, LOGIN);
        await newer.asksThePerson();
        const resting = start(home, command, { STOP_AT: change });
        await resting.reaches(change);
        await letTimePass(home);
        await newer.allow();
        await newer.reaches("/oauth/token");
        await Promise.race([newer.ended, pause(TIME_TO_PASS_MS)]);
        resting.goOn();

        await expect(newer.ended, newer.texts.err).resolves.toBe(0);
        await expect(resting.ended, resting.texts.err).resolves.toBe(0);
        await expect(savedBy(home)).resolves.toBe(newer.savesAs);
      },
    );

    it("goes on at once after the command that held the place was killed", async () => {
      const home = await homeWithEndedAccess();
      const killed = start(home, LOGOUT, { STOP_AT: "/oauth/revoke" });
      await killed.reaches("/oauth/revoke");
      killed.child.kill("SIGKILL");
      await killed.ended;

      const since = Date.now();
      const next = start(home, REPORT);

      await expect(next.ended).resolves.toBe(0);
      expect(Date.now() - since).toBeLessThan(SOONER_THAN_THE_LONGEST_WAIT_MS);
      await expect(savedBy(home)).resolves.toBe(next.savesAs);
    });

    it("gives up and writes nothing while the command that holds the place is stopped", async () => {
      const home = await homeWithEndedAccess();
      const stopped = start(home, LOGOUT, { STOP_AT: "/oauth/revoke" });
      await stopped.reaches("/oauth/revoke");
      stopped.child.kill("SIGSTOP");
      await letTimePass(home);
      const names = await readdir(folderIn(home));

      const other = start(home, REPORT, { CLOCK_SPEED: "20" });
      const login = start(home, LOGIN, { CLOCK_SPEED: "20" });

      await expect(login.ended).resolves.toBe(40);
      expect(problemIn(login.texts.err).code).toBe("unavailable");
      expect(login.reached).not.toContain("/oauth/token");
      await expect(other.ended).resolves.toBe(40);
      expect(problemIn(other.texts.err).code).toBe("unavailable");
      expect(other.reached).not.toContain("/oauth/token");
      await expect(savedBy(home)).resolves.toBe("from before");
      expect((await readdir(folderIn(home))).toSorted()).toEqual(
        names.toSorted(),
      );

      stopped.child.kill("SIGCONT");
      stopped.goOn();
      await expect(stopped.ended).resolves.toBe(0);
    });

    it("never lets two of many commands ask Core at the same time", async () => {
      const home = await homeWithEndedAccess();
      const log = path.join(home, "log");

      const commands = Array.from({ length: 10 }, (_, index) =>
        start(home, index % 2 === 0 ? REPORT : LOGOUT, { BUSY_CORE_LOG: log }),
      );

      await Promise.all(commands.map(({ ended }) => ended));

      const lines = (await readFile(log, "utf-8")).trimEnd().split("\n");
      const order = lines.filter((line) => line.startsWith("in "));

      expect(order.toSorted()).toEqual(
        commands.map(({ child }) => `in ${child.pid}`).toSorted(),
      );
      expect(lines).toEqual(
        order.flatMap((line) => [line, line.replace("in", "out")]),
      );
    });
  },
);
