import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runCli } from "../../../scripts/ops/operational-alerts.mts";
import type { Channel } from "../../../scripts/ops/operational-alerts/channel.mts";
import type {
  AlertDatabase,
  DatabaseCheck,
} from "../../../scripts/ops/operational-alerts/database.mts";
import { contactFinding } from "../../../scripts/ops/operational-alerts/decide.mts";
import {
  dropSupersededMail,
  readDeliveries,
} from "../../../scripts/ops/operational-alerts/deliver.mts";
import {
  addressDigest,
  readState,
  writeState,
} from "../../../scripts/ops/operational-alerts/state.mts";
import type {
  Message,
  State,
} from "../../../scripts/ops/operational-alerts/state.mts";
import { allowUnitLoopback } from "../../setup/unit-network.mjs";
import {
  BACKUP,
  RESPONSIBLE,
  SECRETS,
  alertConfig,
  startCapture,
} from "./operational-alerts-capture";
import type { Capture } from "./operational-alerts-capture";

const START = new Date("2027-01-04T08:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const JOBS = [
  "database_backup",
  "stored_file_copy",
  "outside_journal_write",
  "restore_rehearsal",
];

const SCRIPT = fileURLToPath(
  new URL("../../../scripts/ops/operational-alerts.mts", import.meta.url),
);

const STATE_MODULE = new URL(
  "../../../scripts/ops/operational-alerts/state.mts",
  import.meta.url,
).href;

const HOLD_LOCK = `
  import { withLock } from ${JSON.stringify(STATE_MODULE)};
  process.stdin.resume();
  try {
    await withLock(process.argv[1], async () => {
      console.log("held");
      await new Promise((resolve) => process.stdin.once("end", resolve));
    });
  } catch (error) {
    console.log(error.message);
    process.exit(3);
  }
`;

const startHolder = (directory: string) => {
  const child = spawn(
    process.execPath,
    ["--input-type=module", "-e", HOLD_LOCK, directory],
    { stdio: ["pipe", "pipe", "inherit"] },
  );

  return { child, said: once(child.stdout, "data").then(String) };
};

type Found = Awaited<ReturnType<AlertDatabase["summary"]>>;

const NONE: Found = { count: 0, organizations: 0, since: null };

describe("AL-2683: operations alerts", () => {
  let capture: Capture;
  let folder = "";
  let now = START;
  let confirmed = -1;
  let printed: string[] = [];
  let found: Partial<Record<DatabaseCheck, Found | Error>> = {};
  let heads = { expected: "20270101000000", applied: "20270101000000" };
  let connection: Error | null = null;
  let paused: () => void = () => undefined;
  let clock: () => number = () => 0;
  let connecting: () => Promise<void> = () => Promise.resolve();
  let config: ReturnType<typeof alertConfig>;

  const connect = (): Promise<AlertDatabase> =>
    connection
      ? Promise.reject(connection)
      : Promise.resolve({
          summary: (check) => {
            const answer = found[check] ?? NONE;

            return answer instanceof Error
              ? Promise.reject(answer)
              : Promise.resolve(answer);
          },
          records: () => Promise.resolve([]),
          heads: () =>
            Promise.resolve({
              supabase: heads,
              payload: { expected: null, applied: null },
            }),
          close: () => Promise.resolve(),
        });

  const run = async (command: string, ...args: string[]) => {
    const file = path.join(folder, "alerts.json");
    await writeFile(file, JSON.stringify(config));

    return await runCli([command, "--config", file, ...args], {
      env: SECRETS,
      log: (text) => {
        printed.push(text);
      },
      now: () => now,
      pause: () => {
        paused();

        return Promise.resolve();
      },
      clock: () => clock(),
      connect: async () => {
        await connecting();

        return await connect();
      },
    });
  };

  const check = () => run("check", "--apply");
  const monitorStatus = () => run("status", "--max-age-minutes", "45");

  const later = (ms: number) => {
    now = new Date(now.getTime() + ms);
    capture.holdCopy(now);
    capture.holdJournal(now);
  };

  const recordJobs = async () => {
    for (const job of JOBS) {
      await run("record", "--job", job, "--result", "success");
    }
  };

  const stateText = () =>
    readFile(path.join(folder, "state", "state.json"), "utf-8");

  const textsTo = (address: string) =>
    capture.mails.filter(({ to }) => to === address).map(({ text }) => text);

  beforeEach(async () => {
    capture = await startCapture();
    allowUnitLoopback(capture.origin);
    folder = await mkdtemp(path.join(tmpdir(), "alerts-"));
    config = alertConfig(capture.origin, path.join(folder, "state"));
    now = START;
    printed = [];
    found = {};
    heads = { expected: "20270101000000", applied: "20270101000000" };
    connection = null;
    paused = () => undefined;
    clock = () => 0;
    connecting = () => Promise.resolve();
    later(0);
    await recordJobs();
    confirmed = await run("confirm");
    capture.takeMails();
  });

  afterEach(async () => {
    await capture.close();
    await rm(folder, { recursive: true, force: true });
  });

  it("stays quiet when everything works", async () => {
    expect(confirmed).toBe(0);
    await expect(check()).resolves.toBe(0);
    expect(capture.mails).toEqual([]);
  });

  it("tells both people once, reminds after a day, and says when it is over", async () => {
    found.gift_not_staged = {
      count: 3,
      organizations: 2,
      since: new Date(START.getTime() - 2 * HOUR),
    };

    await expect(check()).resolves.toBe(1);
    expect(capture.mails.map(({ to }) => to).sort()).toEqual([
      BACKUP,
      RESPONSIBLE,
    ]);
    const [told = ""] = textsTo(RESPONSIBLE);
    expect(told).toContain("gift_not_staged");
    expect(told).toContain("3 records in 2 organizations");
    expect(told).toContain("2027-01-04T06:00:00.000Z");
    expect(told).toContain("docs/ops/operational-alerts.md");

    later(15 * MINUTE);
    await recordJobs();
    await expect(check()).resolves.toBe(1);
    expect(capture.mails).toHaveLength(2);

    later(24 * HOUR);
    await recordJobs();
    await expect(check()).resolves.toBe(1);
    expect(capture.mails).toHaveLength(4);
    expect(textsTo(BACKUP)[1]).toContain("STILL OPEN");

    found = {};
    later(15 * MINUTE);
    await expect(check()).resolves.toBe(1);
    expect(capture.mails).toHaveLength(4);

    later(15 * MINUTE);
    await expect(check()).resolves.toBe(0);
    expect(capture.mails).toHaveLength(6);
    expect(textsTo(RESPONSIBLE)[2]).toContain("RECOVERED");

    later(15 * MINUTE);
    await expect(check()).resolves.toBe(0);
    expect(capture.mails).toHaveLength(6);
  });

  it("tells again when a problem has doubled", async () => {
    const since = START;
    found.jobs_overdue = { count: 2, organizations: 1, since };
    await check();
    found.jobs_overdue = { count: 3, organizations: 1, since };
    await check();
    expect(capture.mails).toHaveLength(2);
    found.jobs_overdue = { count: 4, organizations: 1, since };
    await check();
    expect(capture.mails).toHaveLength(4);
    expect(textsTo(BACKUP)[1]).toContain("WORSE");
  });

  it("does not take one good answer between two bad ones for a recovery", async () => {
    const bad: Found = { count: 1, organizations: 1, since: START };
    found.refund_uncertain = bad;
    await check();
    found = {};
    await check();
    found.refund_uncertain = bad;
    await check();
    found = {};
    await check();
    expect(capture.mails).toHaveLength(2);
  });

  it("reports a check that failed, and never reads it as good news", async () => {
    found.provider_uncertain = { count: 1, organizations: 1, since: START };
    await check();
    capture.takeMails();
    found.provider_uncertain = new Error("donor ada@example.test");
    found.jobs_failed = new Error("donor ada@example.test");

    await expect(check()).resolves.toBe(1);
    await expect(check()).resolves.toBe(1);
    await expect(check()).resolves.toBe(1);
    expect(capture.mails).toHaveLength(2);
    const [text = ""] = textsTo(RESPONSIBLE);
    expect(text).toContain("jobs_failed");
    expect(text).toContain("could not be checked");
    expect(text).not.toContain("RECOVERED");
  });

  it("reports every database check when the database does not answer", async () => {
    connection = new Error(SECRETS.DATABASE);
    await expect(check()).resolves.toBe(1);
    const [text = ""] = textsTo(BACKUP);

    for (const code of [
      "jobs_overdue",
      "jobs_failed",
      "payment_events_stuck",
      "gift_not_staged",
      "refund_uncertain",
      "provider_uncertain",
      "publication_failed",
      "journal_unwritten",
      "schema_mismatch",
    ]) {
      expect(text).toContain(code);
    }
  });

  it.each([
    ["behind", 503, "failing"],
    ["unknown", 503, "could not be checked"],
    ["error", 503, "could not be checked"],
    ["ok", 503, "could not be checked"],
    ["fine", 200, "could not be checked"],
  ])(
    "reads the answer %s with %i of an app as %s",
    async (status, code, said) => {
      capture.answers.health.set("/donor/api/health/migrations", {
        status: code,
        body: JSON.stringify({ status }),
      });
      await expect(check()).resolves.toBe(1);
      const [text = ""] = textsTo(RESPONSIBLE);
      expect(text).toContain("app_mismatch");
      expect(text.includes("could not be checked")).toBe(said !== "failing");
    },
  );

  it("reports a database that is not at the recorded migration", async () => {
    heads = { expected: "20270102000000", applied: "20270101000000" };
    await expect(check()).resolves.toBe(1);
    expect(textsTo(RESPONSIBLE)[0]).toContain("schema_mismatch");
  });

  it.each(JOBS)("reports a failed and a missing %s", async (job) => {
    await run("record", "--job", job, "--result", "exit-code");
    await expect(check()).resolves.toBe(1);
    expect(textsTo(BACKUP)[0]).toContain(`${job}_failed`);

    await run("record", "--job", job, "--result", "success");
    await check();
    await expect(check()).resolves.toBe(0);

    await rm(path.join(folder, "state", "jobs", `${job}.json`));
    await expect(check()).resolves.toBe(1);
    expect(capture.mails.at(-1)?.text).toContain(`${job}_failed`);
  });

  it("reports a backup that stopped running", async () => {
    later(27 * HOUR);
    await expect(check()).resolves.toBe(1);
    expect(textsTo(RESPONSIBLE)[0]).toContain("database_backup_failed");
    expect(textsTo(RESPONSIBLE)[0]).not.toContain("restore_rehearsal_failed");
  });

  it("reports an old, a broken and a future copy and journal", async () => {
    capture.holdCopy(new Date(now.getTime() - 27 * HOUR));
    capture.holdJournal(new Date(now.getTime() - 2 * HOUR));
    await check();
    expect(textsTo(RESPONSIBLE)[0]).toContain("stored_copy_old");
    expect(textsTo(RESPONSIBLE)[0]).toContain("outside_journal_old");

    later(0);
    await check();
    await expect(check()).resolves.toBe(0);

    capture.breakCopy();
    capture.holdJournal(new Date(now.getTime() + HOUR));
    capture.takeMails();
    await expect(check()).resolves.toBe(1);
    expect(textsTo(BACKUP)[0]).toContain("stored_copy_old");
    expect(textsTo(BACKUP)[0]).toContain("outside_journal_old");
    expect(textsTo(BACKUP)[0]).toContain("could not be checked");
  });

  it("keeps an alert that the channel refused, and sends it later", async () => {
    found.publication_failed = { count: 1, organizations: 1, since: START };
    capture.answers.send = "refuse";
    await expect(check()).resolves.toBe(2);
    expect(capture.mails).toEqual([]);

    capture.answers.send = "accept";
    await expect(check()).resolves.toBe(1);
    expect(capture.mails).toHaveLength(2);
    expect(textsTo(BACKUP)[0]).toContain("publication_failed");
  });

  it("does not send twice when the answer to a send was lost", async () => {
    found.publication_failed = { count: 1, organizations: 1, since: START };
    capture.answers.send = "accept and hang up";
    await expect(check()).resolves.toBe(2);
    capture.answers.send = "accept";
    await expect(check()).resolves.toBe(1);
    expect(capture.attempts.length).toBeGreaterThan(4);
    expect(capture.mails).toHaveLength(2);
  });

  it("follows no redirect of the channel", async () => {
    found.publication_failed = { count: 1, organizations: 1, since: START };
    capture.answers.send = "redirect";
    await expect(check()).resolves.toBe(2);
  });

  it.each(["bounced", "suppressed", "failed"])(
    "tells the other person when mail to one is %s",
    async (event) => {
      capture.answers.delivery.set(RESPONSIBLE, event);
      found.jobs_failed = { count: 1, organizations: 1, since: START };
      await check();
      later(15 * MINUTE);
      await expect(check()).resolves.toBe(1);
      expect(textsTo(BACKUP).at(-1)).toContain("alerts_to_responsible");
    },
  );

  it("tells the other person when delivery stays unconfirmed", async () => {
    capture.answers.delivery.set(BACKUP, "sent");
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    later(31 * MINUTE);
    await check();
    expect(textsTo(RESPONSIBLE).at(-1)).toContain("alerts_to_backup");
  });

  it("counts a run as failed when mail reaches nobody", async () => {
    capture.answers.delivery.set(RESPONSIBLE, "bounced");
    capture.answers.delivery.set(BACKUP, "bounced");
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    await expect(check()).resolves.toBe(2);
  });

  it.each(["unconfirmed", "refused"])(
    "goes on after mail was %s for three days",
    async (how) => {
      found.jobs_failed = { count: 1, organizations: 1, since: START };

      if (how === "refused") {
        capture.answers.send = "refuse";
      } else {
        capture.answers.delivery.set(BACKUP, "sent");
      }

      await check();
      later(73 * HOUR);
      await recordJobs();
      capture.takeMails();
      found.publication_failed = { count: 1, organizations: 1, since: START };
      const expected = how === "refused" ? 2 : 1;
      await expect(check()).resolves.toBe(expected);
      later(15 * MINUTE);
      await recordJobs();
      capture.answers.send = "accept";
      await expect(check()).resolves.toBe(expected);
      later(15 * MINUTE);
      await expect(check()).resolves.toBe(1);
      expect(textsTo(RESPONSIBLE).join("\n")).toContain("publication_failed");
      expect(textsTo(BACKUP).join("\n")).toContain("NEW: Background work");
      await expect(run("check")).resolves.toBe(1);
      await expect(monitorStatus()).resolves.toBe(0);
    },
  );

  it.each(["bounced", "failed", "suppressed"])(
    "tells the problem again after a %s alert, at most once an hour",
    async (event) => {
      capture.answers.delivery.set(RESPONSIBLE, event);
      capture.answers.delivery.set(BACKUP, event);
      found.gift_not_staged = { count: 1, organizations: 1, since: START };
      await check();
      capture.takeMails();

      for (let quiet = 0; quiet < 3; quiet += 1) {
        later(15 * MINUTE);
        await expect(check()).resolves.toBe(2);
        await expect(monitorStatus()).resolves.toBe(2);
      }

      expect(capture.mails).toEqual([]);
      later(15 * MINUTE);
      await recordJobs();
      await expect(check()).resolves.toBe(2);
      expect(capture.mails).toHaveLength(2);
      capture.answers.delivery.clear();
      later(15 * MINUTE);
      await expect(check()).resolves.toBe(1);
      expect(textsTo(RESPONSIBLE)[0]).toContain("NEW: Money was collected");
      expect(textsTo(BACKUP)[0]).toContain("NEW: Money was collected");
      expect(capture.mails).toHaveLength(2);
    },
  );

  it("tells a bounced problem in the first run after confirm succeeds", async () => {
    capture.answers.delivery.set(RESPONSIBLE, "bounced");
    capture.answers.delivery.set(BACKUP, "bounced");
    found.refund_uncertain = { count: 1, organizations: 1, since: START };
    await check();
    later(15 * MINUTE);
    await expect(check()).resolves.toBe(2);
    capture.answers.delivery.clear();
    later(MINUTE);
    await expect(run("confirm")).resolves.toBe(0);
    capture.takeMails();
    await expect(check()).resolves.toBe(1);
    expect(textsTo(RESPONSIBLE)[0]).toContain("NEW: The result of a refund");
    expect(textsTo(BACKUP)[0]).toContain("NEW: The result of a refund");
  });

  it("sends no recovery for a problem whose alert bounced", async () => {
    capture.answers.delivery.set(RESPONSIBLE, "bounced");
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    capture.takeMails();
    found = {};
    later(15 * MINUTE);
    await check();
    later(15 * MINUTE);
    await check();
    expect(textsTo(RESPONSIBLE)).toEqual([]);
    expect(textsTo(BACKUP).join("\n")).toContain("RECOVERED: Background work");
  });

  const openThenRecover = async () => {
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    later(15 * MINUTE);
    await check();
    found = {};
    later(15 * MINUTE);
    await check();
    capture.takeMails();
    later(15 * MINUTE);
    await check();
  };

  const recoveriesTo = (address: string) =>
    textsTo(address).filter((text) =>
      text.includes("RECOVERED: Background work"),
    );

  it("still owes recovery to a recipient whose first alert arrived before a reminder bounced", async () => {
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    later(15 * MINUTE);
    await check();
    capture.takeMails();
    later(24 * HOUR);
    await check();
    expect(textsTo(RESPONSIBLE)[0]).toContain("STILL OPEN");
    capture.answers.delivery.set(RESPONSIBLE, "bounced");
    found = {};
    later(15 * MINUTE);
    await check();
    later(15 * MINUTE);
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toEqual([]);
    expect(recoveriesTo(BACKUP)).toHaveLength(1);
    capture.answers.delivery.clear();
    later(MINUTE);
    await expect(run("confirm")).resolves.toBe(0);
    capture.takeMails();
    await check();
    later(15 * MINUTE);
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
    expect(recoveriesTo(BACKUP)).toEqual([]);
  });

  it("tells a bounced recovery again after confirm, only to the person who missed it", async () => {
    await openThenRecover();
    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
    expect(recoveriesTo(BACKUP)).toHaveLength(1);
    capture.answers.delivery.set(RESPONSIBLE, "bounced");
    later(15 * MINUTE);
    await check();
    capture.answers.delivery.clear();
    later(MINUTE);
    await expect(run("confirm")).resolves.toBe(0);
    capture.takeMails();

    for (let runs = 0; runs < 3; runs += 1) {
      await check();
      later(15 * MINUTE);
    }

    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
    expect(recoveriesTo(BACKUP)).toEqual([]);
  });

  it.each(["bounced", "failed", "suppressed"])(
    "tells a %s recovery again to both people, at most once an hour, until it arrives",
    async (event) => {
      await openThenRecover();
      capture.takeMails();
      capture.answers.delivery.set(RESPONSIBLE, event);
      capture.answers.delivery.set(BACKUP, event);

      for (let quiet = 0; quiet < 3; quiet += 1) {
        later(15 * MINUTE);
        await check();
      }

      expect(capture.mails).toEqual([]);
      later(15 * MINUTE);
      await recordJobs();
      await check();
      capture.answers.delivery.clear();

      for (let runs = 0; runs < 3; runs += 1) {
        later(15 * MINUTE);
        await recordJobs();
        await check();
      }

      expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
      expect(recoveriesTo(BACKUP)).toHaveLength(1);
      expect(JSON.parse(await stateText())).toMatchObject({
        incidents: {},
        messages: [],
      });
    },
  );

  it("does not repeat a recovery that is still on its way", async () => {
    await openThenRecover();
    capture.answers.delivery.set(RESPONSIBLE, "sent");

    for (let runs = 0; runs < 6; runs += 1) {
      later(15 * MINUTE);
      await recordJobs();
      await check();
    }

    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
  });

  it("never sends a refused recovery while the incident is open again, even during confirm", async () => {
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    later(15 * MINUTE);
    found = {};
    await check();
    capture.takeMails();
    later(15 * MINUTE);
    capture.answers.send = "refuse";
    await expect(check()).resolves.toBe(2);
    expect(capture.mails).toEqual([]);
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    capture.answers.send = "accept";
    later(MINUTE);
    await expect(run("confirm")).resolves.toBe(0);
    await check();

    for (const person of [RESPONSIBLE, BACKUP]) {
      expect(recoveriesTo(person)).toEqual([]);
      expect(textsTo(person).join("\n")).toContain("NEW: Background work");
    }

    found = {};
    later(15 * MINUTE);
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toEqual([]);
    later(15 * MINUTE);
    await check();
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
    expect(recoveriesTo(BACKUP)).toHaveLength(1);
  });

  it("rebuilds a mixed unsent digest without losing the other problem when an incident reopens", async () => {
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    later(15 * MINUTE);
    found = {};
    await check();
    capture.takeMails();
    found.refund_uncertain = { count: 1, organizations: 1, since: START };
    later(15 * MINUTE);
    capture.answers.send = "refuse";
    await expect(check()).resolves.toBe(2);
    capture.answers.send = "accept";
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    later(MINUTE);
    await check();

    for (const person of [RESPONSIBLE, BACKUP]) {
      expect(recoveriesTo(person)).toEqual([]);
      expect(textsTo(person)).toHaveLength(1);
      expect(textsTo(person)[0]).toContain("NEW: The result of a refund");
      expect(textsTo(person)[0]).toContain("NEW: Background work");
    }
  });

  it.each(["delivered", "bounced"] as const)(
    "checks a late %s opening after a worse notice bounced before recovery",
    async (outcome) => {
      found.jobs_failed = { count: 1, organizations: 1, since: START };
      await check();

      const opening =
        capture.mails.find(({ to }) => to === RESPONSIBLE)?.id ?? "";

      capture.answers.delivery.set(opening, "sent");
      capture.takeMails();
      later(15 * MINUTE);
      found.jobs_failed = { count: 2, organizations: 1, since: START };
      await check();

      const worse =
        capture.mails.find(({ to }) => to === RESPONSIBLE)?.id ?? "";

      capture.answers.delivery.set(worse, "bounced");
      found = {};
      later(15 * MINUTE);
      await check();
      later(15 * MINUTE);
      await check();
      expect(recoveriesTo(RESPONSIBLE)).toEqual([]);
      capture.answers.delivery.set(opening, outcome);
      later(15 * MINUTE);
      await check();
      later(MINUTE);
      await expect(run("confirm")).resolves.toBe(0);
      await check();
      later(15 * MINUTE);
      await check();
      expect(recoveriesTo(RESPONSIBLE)).toHaveLength(
        outcome === "delivered" ? 1 : 0,
      );
      expect(recoveriesTo(BACKUP)).toHaveLength(1);
    },
  );

  const latestTo = (address: string, said: string) => {
    const mail = capture.mails.findLast(
      ({ to, text }) => to === address && text.includes(said),
    );

    if (!mail) {
      throw new Error(`No mail to ${address} says ${said}.`);
    }

    return mail;
  };

  const openWithLateOpening = async () => {
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    const { id } = latestTo(RESPONSIBLE, "NEW: Background work");
    capture.answers.delivery.set(id, "sent");
    later(5 * MINUTE);
    found.jobs_failed = { count: 2, organizations: 1, since: START };
    await check();
    capture.answers.delivery.set(
      latestTo(RESPONSIBLE, "WORSE: Background work").id,
      "bounced",
    );
    found = {};
    later(5 * MINUTE);
    await check();
    later(5 * MINUTE);
    await check();
    later(MINUTE);
    await run("confirm");

    return id;
  };

  it.each([
    ["bounced", "delivered", 1],
    ["delivered", "bounced", 1],
    ["delivered", "delivered", 2],
    ["bounced", "bounced", 0],
  ])(
    "awaits the late openings of two incidents: %s, then %s",
    async (first, second, recoveries) => {
      const one = await openWithLateOpening();
      const two = await openWithLateOpening();
      expect(two).not.toBe(one);
      capture.takeMails();
      capture.answers.delivery.set(one, first);
      later(MINUTE);
      await check();
      later(MINUTE);
      await check();
      capture.answers.delivery.set(two, second);

      for (let runs = 0; runs < 3; runs += 1) {
        later(MINUTE);
        await check();
      }

      expect(recoveriesTo(RESPONSIBLE)).toHaveLength(recoveries);
      expect(recoveriesTo(BACKUP)).toEqual([]);
    },
  );

  it("still sends a recovery when an accepted opening stays unconfirmed for three days", async () => {
    await openWithLateOpening();
    capture.takeMails();
    later(73 * HOUR);
    await recordJobs();
    await check();
    later(MINUTE);
    await expect(run("confirm")).resolves.toBe(0);
    await check();
    later(5 * MINUTE);
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
    expect(recoveriesTo(BACKUP)).toEqual([]);
  });

  it("waits for a pending opening before sending recovery even without a bounced reminder", async () => {
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    const opening = latestTo(RESPONSIBLE, "NEW: Background work").id;
    capture.answers.delivery.set(opening, "sent");
    capture.takeMails();
    found = {};
    later(15 * MINUTE);
    await check();
    later(15 * MINUTE);
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toEqual([]);
    expect(recoveriesTo(BACKUP)).toHaveLength(1);
    later(15 * MINUTE);
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toEqual([]);
    capture.answers.delivery.set(opening, "delivered");
    later(15 * MINUTE);
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
  });

  it("drops an unsent recovery when an awaited opening delivers and the problem returns in the same run", async () => {
    const first = await openWithLateOpening();
    capture.answers.delivery.set(first, "delivered");
    later(MINUTE);
    capture.answers.send = "refuse";
    await expect(check()).resolves.toBe(2);

    const second = await (async () => {
      capture.answers.send = "accept";
      found.jobs_failed = { count: 1, organizations: 1, since: START };
      later(MINUTE);
      await check();
      const id = latestTo(RESPONSIBLE, "NEW: Background work").id;
      capture.answers.delivery.set(id, "sent");
      later(5 * MINUTE);
      found.jobs_failed = { count: 2, organizations: 1, since: START };
      await check();
      capture.answers.delivery.set(
        latestTo(RESPONSIBLE, "WORSE: Background work").id,
        "bounced",
      );
      found = {};
      later(5 * MINUTE);
      await check();
      later(5 * MINUTE);
      await check();
      later(MINUTE);
      await expect(run("confirm")).resolves.toBe(0);

      return id;
    })();

    capture.answers.send = "refuse";
    later(MINUTE);
    await expect(check()).resolves.toBe(2);
    capture.takeMails();
    capture.answers.delivery.set(second, "delivered");
    capture.answers.send = "accept";
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    later(MINUTE);
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toEqual([]);
    expect(textsTo(RESPONSIBLE).at(-1)).toContain("NEW: Background work");
  });

  it("still owes recovery when an accepted opening expires while the incident is still open", async () => {
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    const opening = latestTo(RESPONSIBLE, "NEW: Background work").id;
    capture.answers.delivery.set(opening, "sent");
    later(73 * HOUR);
    await recordJobs();
    await check();
    later(MINUTE);
    await expect(run("confirm")).resolves.toBe(0);
    found.jobs_failed = { count: 2, organizations: 1, since: START };
    await check();
    capture.answers.delivery.set(
      latestTo(RESPONSIBLE, "WORSE: Background work").id,
      "bounced",
    );
    found = {};
    later(5 * MINUTE);
    await check();
    later(5 * MINUTE);
    await check();
    capture.takeMails();
    later(MINUTE);
    await expect(run("confirm")).resolves.toBe(0);
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
  });

  it("keeps an earlier pending opening when a later occurrence reaches and closes first", async () => {
    const first = await openWithLateOpening();
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    later(5 * MINUTE);
    await check();
    later(5 * MINUTE);
    found = {};
    await check();
    capture.takeMails();
    later(5 * MINUTE);
    await check();
    later(5 * MINUTE);
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
    capture.answers.delivery.set(first, "delivered");
    later(5 * MINUTE);
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(2);
  });

  it("keeps an already-owed recovery when two reopened late openings both bounce", async () => {
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    later(5 * MINUTE);
    found.jobs_failed = { count: 2, organizations: 1, since: START };
    await check();
    capture.answers.delivery.set(
      latestTo(RESPONSIBLE, "WORSE: Background work").id,
      "bounced",
    );
    found = {};
    later(5 * MINUTE);
    await check();
    later(5 * MINUTE);
    await check();

    const beforeReopen = await readState(
      path.join(folder, "state"),
      "rehearsal",
    );

    expect(beforeReopen.recoveries.jobs_failed?.responsible).toEqual({
      address: addressDigest(RESPONSIBLE),
      queuedAt: null,
    });
    later(MINUTE);
    await expect(run("confirm")).resolves.toBe(0);
    capture.takeMails();
    const secondOpening = await openWithLateOpening();
    const thirdOpening = await openWithLateOpening();
    capture.takeMails();
    capture.answers.delivery.set(secondOpening, "bounced");
    later(MINUTE);
    await check();
    capture.answers.delivery.set(thirdOpening, "bounced");
    later(MINUTE);
    await check();
    later(MINUTE);
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
    expect(recoveriesTo(BACKUP)).toEqual([]);
  });

  it.each([
    ["delivered", "delivered", 1],
    ["delivered", "bounced", 0],
    ["bounced", "delivered", 2],
    ["bounced", "bounced", 1],
  ])(
    "keeps a late opening beside an earlier recovery: recovery %s, opening %s",
    async (earlier, opening, recoveries) => {
      await openThenRecover();
      const recovery = latestTo(RESPONSIBLE, "RECOVERED: Background work").id;
      capture.answers.delivery.set(recovery, "sent");
      later(MINUTE);
      const late = await openWithLateOpening();
      capture.takeMails();
      capture.answers.delivery.set(recovery, earlier);
      later(MINUTE);
      await check();

      const reconfirmed =
        earlier === "bounced"
          ? await (async () => {
              later(MINUTE);
              const result = await run("confirm");
              await check();
              later(MINUTE);
              await check();

              return result;
            })()
          : 0;

      expect(reconfirmed).toBe(0);

      capture.answers.delivery.set(late, opening);

      for (let runs = 0; runs < 3; runs += 1) {
        later(MINUTE);
        await check();
      }

      expect(recoveriesTo(RESPONSIBLE)).toHaveLength(recoveries);
      expect(recoveriesTo(BACKUP)).toEqual([]);
    },
  );

  it("preserves a newer pending opening when an older uncertain opening expires", async () => {
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    const older = latestTo(RESPONSIBLE, "NEW: Background work").id;
    capture.answers.delivery.set(older, "sent");
    later(24 * HOUR);
    await recordJobs();
    found.jobs_failed = { count: 2, organizations: 1, since: START };
    await check();
    const newer = latestTo(RESPONSIBLE, "WORSE: Background work").id;
    capture.answers.delivery.set(newer, "sent");
    later(5 * MINUTE);
    found.jobs_failed = { count: 4, organizations: 1, since: START };
    await check();
    capture.answers.delivery.set(
      latestTo(RESPONSIBLE, "WORSE: Background work").id,
      "bounced",
    );
    found = {};
    later(5 * MINUTE);
    await check();
    later(5 * MINUTE);
    await check();
    capture.takeMails();
    later(50 * HOUR);
    await recordJobs();
    await check();
    later(MINUTE);
    await expect(run("confirm")).resolves.toBe(0);
    await check();
    later(5 * MINUTE);
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
    capture.answers.delivery.set(newer, "delivered");

    for (let runs = 0; runs < 3; runs += 1) {
      later(MINUTE);
      await check();
    }

    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(2);
  });

  const refund = { count: 1, organizations: 1, since: START };

  const queueMixedDigest = async (send: Capture["answers"]["send"]) => {
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    later(5 * MINUTE);
    found = {};
    await check();
    capture.takeMails();
    later(5 * MINUTE);
    found.refund_uncertain = refund;
    capture.answers.send = send;
    const before = capture.attempts.length;
    await expect(check()).resolves.toBe(2);

    return capture.attempts.slice(before);
  };

  const refundTexts = (address: string, change: string) =>
    textsTo(address).filter((text) =>
      text.includes(`${change}: The result of a refund`),
    );

  const reopenJobsAndClearRefund = async () => {
    found = { jobs_failed: { count: 1, organizations: 1, since: START } };

    for (let runs = 0; runs < 4; runs += 1) {
      later(5 * MINUTE);
      await check();
    }
  };

  it("owes the recovery of an opening whose digest was accepted without an answer", async () => {
    const keys = await queueMixedDigest("accept and hang up");
    expect(new Set(keys).size).toBe(2);
    expect(refundTexts(RESPONSIBLE, "NEW")).toHaveLength(1);
    capture.takeMails();
    capture.answers.send = "accept";
    const before = capture.attempts.length;
    await reopenJobsAndClearRefund();

    for (const person of [RESPONSIBLE, BACKUP]) {
      expect(recoveriesTo(person)).toEqual([]);
      expect(refundTexts(person, "RECOVERED")).toHaveLength(1);
      expect(textsTo(person)[0]).toContain("NEW: Background work");
    }

    for (const key of capture.attempts.slice(before)) {
      expect(keys).not.toContain(key);
    }
  });

  it.each(["refuse", "timeout", "conflict"] as const)(
    "treats %s send responses as ambiguous and still owes recovery",
    async (send) => {
      await queueMixedDigest(send);
      capture.takeMails();
      capture.answers.send = "accept";
      await reopenJobsAndClearRefund();

      for (const person of [RESPONSIBLE, BACKUP]) {
        expect(refundTexts(person, "RECOVERED")).toHaveLength(1);
        expect(recoveriesTo(person)).toEqual([]);
      }
    },
  );

  it("still owes recovery when an awaited opening with a lost answer expires after three days", async () => {
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    capture.answers.send = "accept and hang up";
    await expect(check()).resolves.toBe(2);
    capture.answers.send = "accept";
    later(5 * MINUTE);
    found.jobs_failed = { count: 2, organizations: 1, since: START };
    await check();
    capture.answers.delivery.set(
      latestTo(RESPONSIBLE, "WORSE: Background work").id,
      "bounced",
    );
    found = {};
    later(5 * MINUTE);
    await check();
    later(5 * MINUTE);
    await check();
    capture.takeMails();
    later(73 * HOUR);
    await recordJobs();
    await check();
    later(MINUTE);
    await expect(run("confirm")).resolves.toBe(0);
    await check();
    later(5 * MINUTE);
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
  });

  it("owes no recovery of an opening whose digest was rejected", async () => {
    await queueMixedDigest("reject");
    expect(capture.mails).toEqual([]);
    capture.answers.send = "accept";
    await reopenJobsAndClearRefund();

    for (const person of [RESPONSIBLE, BACKUP]) {
      expect(textsTo(person)).toHaveLength(1);
      expect(textsTo(person)[0]).toContain("NEW: Background work");
      expect(textsTo(person)[0]).not.toContain("refund_uncertain");
    }
  });

  it("still owes the recovery when a retry of an unanswered digest is rejected", async () => {
    const keys = await queueMixedDigest("accept and hang up");
    capture.takeMails();
    capture.answers.send = "reject";
    const before = capture.attempts.length;
    later(MINUTE);
    await expect(check()).resolves.toBe(2);
    expect(capture.attempts.slice(before)).toEqual(keys);
    capture.answers.send = "accept";
    await reopenJobsAndClearRefund();

    for (const person of [RESPONSIBLE, BACKUP]) {
      expect(refundTexts(person, "RECOVERED")).toHaveLength(1);
      expect(recoveriesTo(person)).toEqual([]);
    }
  });

  it("tells an open problem again under a new key when its unanswered digest is obsolete", async () => {
    const keys = await queueMixedDigest("accept and hang up");
    capture.takeMails();
    capture.answers.send = "accept";
    const before = capture.attempts.length;
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    later(MINUTE);
    await check();
    await check();

    for (const person of [RESPONSIBLE, BACKUP]) {
      expect(textsTo(person)).toHaveLength(1);
      expect(refundTexts(person, "NEW")).toHaveLength(1);
      expect(recoveriesTo(person)).toEqual([]);
    }

    const rebuilt = capture.attempts.slice(before);
    expect(new Set([...keys, ...rebuilt]).size).toBe(4);
    capture.takeMails();
    await reopenJobsAndClearRefund();
    expect(refundTexts(RESPONSIBLE, "RECOVERED")).toHaveLength(1);
    expect(refundTexts(BACKUP, "RECOVERED")).toHaveLength(1);
  });

  describe("with many messages still waiting for a delivery answer", () => {
    const LOOKUP = 10_000;
    const BACKLOG = 66;

    const ADDRESSES = {
      responsible: addressDigest(RESPONSIBLE),
      backup: addressDigest(BACKUP),
    };

    const idOf = (index: number) =>
      `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

    const accepted = (
      index: number,
      changes: Partial<Message> = {},
    ): Message => ({
      id: idOf(index),
      role: "responsible",
      address: ADDRESSES.responsible,
      subject: "",
      text: "",
      codes: [],
      queuedAt: new Date(START.getTime() + index * 1000).toISOString(),
      providerId: `lost-${index}`,
      attempted: true,
      ...changes,
    });

    const stateWith = (messages: Message[]): State => ({
      version: 1,
      environment: "rehearsal",
      incidents: {},
      recoveries: {},
      messages,
      contacts: {},
      lastRun: null,
    });

    const saved = () => readState(path.join(folder, "state"), "rehearsal");

    const backlog = async (messages: Message[]) => {
      await writeState(path.join(folder, "state"), {
        ...(await saved()),
        messages,
      });
      capture.lookups.splice(0);
      clock = () => capture.lookups.length * LOOKUP;
    };

    const slowChannel = (answers: Record<string, "delivered" | "failed">) => {
      const asked: string[] = [];

      const channel: Channel = {
        send: () => Promise.reject(new Error("Nothing is sent here.")),
        delivery: (providerId) => {
          asked.push(providerId);

          const answer: "delivered" | "failed" | "pending" =
            answers[providerId] ?? "pending";

          return Promise.resolve(answer);
        },
      };

      return { asked, channel, clock: () => asked.length * LOOKUP };
    };

    it("stops asking in time, saves what it learned, and still tells a new problem", async () => {
      await backlog([
        accepted(0, { providerId: "mail-1" }),
        ...Array.from({ length: BACKLOG - 1 }, (_, at) => accepted(at + 1)),
      ]);
      later(2 * MINUTE);
      found.jobs_failed = { count: 1, organizations: 1, since: START };
      let beforeChecks: State | undefined;
      connecting = async () => {
        beforeChecks = await saved();
      };

      await expect(check()).resolves.toBe(1);

      expect(capture.lookups).toEqual([
        "mail-1",
        ...Array.from({ length: 11 }, (_, at) => `lost-${at + 1}`),
      ]);
      expect(beforeChecks?.messages.map(({ id }) => id).sort()).toEqual(
        Array.from({ length: BACKLOG - 1 }, (_, at) => idOf(at + 1)),
      );
      expect(beforeChecks?.contacts.responsible?.deliveredAt).toBe(
        START.toISOString(),
      );
      expect(textsTo(RESPONSIBLE)[0]).toContain("jobs_failed");
      expect(textsTo(BACKUP)[0]).toContain("jobs_failed");
    });

    it("asks about every message before it asks about one again", async () => {
      await backlog([
        ...Array.from({ length: BACKLOG - 1 }, (_, at) => accepted(at)),
        accepted(BACKLOG - 1, { providerId: "mail-1" }),
      ]);

      for (let runs = 0; runs < 6; runs += 1) {
        const before = capture.lookups.length;
        later(MINUTE);
        await check();
        expect(capture.lookups.length - before).toBe(12);
      }

      expect(capture.lookups).toEqual([
        ...Array.from({ length: BACKLOG - 1 }, (_, at) => `lost-${at}`),
        "mail-1",
        ...Array.from({ length: 6 }, (_, at) => `lost-${at}`),
      ]);
      const { messages } = await saved();
      expect(messages).toHaveLength(BACKLOG - 1);
      expect(messages.map(({ id }) => id)).not.toContain(idOf(BACKLOG - 1));
    });

    it("settles nothing that it did not ask about, and handles unsent mail without asking", async () => {
      const old = new Date(START.getTime() - 73 * HOUR).toISOString();
      const { asked, channel, clock: spent } = slowChannel({});

      const state = stateWith([
        accepted(1),
        accepted(2, { queuedAt: old }),
        accepted(3, { address: "f".repeat(64) }),
        accepted(4, { providerId: null, queuedAt: old }),
        accepted(5, { providerId: null }),
        accepted(6),
      ]);

      const outcomes = await readDeliveries(state, channel, ADDRESSES, START, {
        budget: LOOKUP,
        clock: spent,
      });

      expect(asked).toEqual(["lost-1"]);
      expect([...outcomes]).toEqual([[idOf(4), "failed"]]);
      expect(state.messages.map(({ id }) => id)).toEqual(
        [2, 6, 1, 5].map((index) => idOf(index)),
      );
    });

    it("names the oldest unconfirmed mail, whatever is asked about next", () => {
      const state = stateWith([accepted(9), accepted(1), accepted(5)]);

      expect(
        contactFinding(
          state,
          "responsible",
          ADDRESSES.responsible,
          new Date(START.getTime() + HOUR),
        ),
      ).toMatchObject({ state: "failing", since: accepted(1).queuedAt });
    });

    it("keeps the order and settles every answer when the time is enough", async () => {
      const old = new Date(START.getTime() - 73 * HOUR).toISOString();

      const {
        asked,
        channel,
        clock: spent,
      } = slowChannel({ "lost-2": "delivered", "lost-3": "failed" });

      const state = stateWith([
        accepted(1),
        accepted(2),
        accepted(3, { role: "backup", address: ADDRESSES.backup }),
        accepted(4, { address: "f".repeat(64) }),
        accepted(5, { queuedAt: old, codes: ["jobs_failed"] }),
        accepted(6, { providerId: null, queuedAt: old, attempted: false }),
        accepted(7, { providerId: null }),
        accepted(8),
      ]);

      state.recoveries = {
        jobs_failed: {
          responsible: {
            address: ADDRESSES.responsible,
            queuedAt: null,
            awaiting: [idOf(5)],
          },
        },
      };

      const outcomes = await readDeliveries(state, channel, ADDRESSES, START, {
        budget: 5 * LOOKUP,
        clock: spent,
      });

      expect(asked).toEqual(["lost-1", "lost-2", "lost-3", "lost-5", "lost-8"]);
      expect([...outcomes]).toEqual([
        [idOf(2), "delivered"],
        [idOf(3), "failed"],
        [idOf(5), "failed"],
        [idOf(6), "failed"],
      ]);
      expect(state.messages.map(({ id }) => id)).toEqual(
        [1, 7, 8].map((index) => idOf(index)),
      );
      expect(state.contacts.responsible).toEqual({
        address: ADDRESSES.responsible,
        deliveredAt: accepted(2).queuedAt,
        failedAt: old,
      });
      expect(state.contacts.backup?.failedAt).toBe(accepted(3).queuedAt);
      expect(state.recoveries.jobs_failed?.responsible).toEqual({
        address: ADDRESSES.responsible,
        queuedAt: null,
      });
    });
  });

  it("takes unsent mail of an older state file for possibly accepted", async () => {
    await queueMixedDigest("accept and hang up");
    capture.takeMails();
    const older = (await stateText()).replaceAll(/,\s*"attempted": \w+/g, "");
    expect(older).not.toContain("attempted");
    await writeFile(path.join(folder, "state", "state.json"), older);
    capture.answers.send = "accept";
    await reopenJobsAndClearRefund();
    expect(refundTexts(RESPONSIBLE, "RECOVERED")).toHaveLength(1);
    expect(refundTexts(BACKUP, "RECOVERED")).toHaveLength(1);
  });

  it.each([
    ["accept and hang up", 1],
    ["reject", 0],
  ] as const)(
    "gives up on an opening after three days of %s, and still closes it correctly",
    async (send, recoveries) => {
      found.refund_uncertain = refund;
      capture.answers.send = send;
      await expect(check()).resolves.toBe(2);
      capture.takeMails();
      found = {};
      later(73 * HOUR);
      await recordJobs();
      await check();
      capture.answers.send = "accept";

      for (let runs = 0; runs < 3; runs += 1) {
        later(5 * MINUTE);
        await check();
      }

      expect(refundTexts(RESPONSIBLE, "RECOVERED")).toHaveLength(recoveries);
      expect(refundTexts(BACKUP, "RECOVERED")).toHaveLength(recoveries);

      const { recoveries: owed } = await readState(
        path.join(folder, "state"),
        "rehearsal",
      );

      expect(owed.refund_uncertain ?? {}).toEqual({});
    },
  );

  it.each([
    [true, { address: "a".repeat(64), queuedAt: null }],
    [false, undefined],
  ])(
    "leaves no recovery waiting for a dropped digest: attempted %s",
    (attempted, expected) => {
      const at = START.toISOString();
      const address = "a".repeat(64);
      const id = "00000000-0000-4000-8000-000000000001";

      const state: State = {
        version: 1,
        environment: "rehearsal",
        incidents: {},
        recoveries: {
          jobs_failed: { backup: { address, queuedAt: at } },
          refund_uncertain: {
            backup: { address, queuedAt: null, awaiting: [id] },
          },
        },
        messages: [
          {
            id,
            role: "backup",
            address,
            subject: "",
            text: "",
            codes: ["jobs_failed", "refund_uncertain"],
            queuedAt: at,
            providerId: null,
            attempted,
          },
        ],
        contacts: {},
        lastRun: null,
      };

      dropSupersededMail(
        state,
        new Map([["jobs_failed", { state: "unknown" }]]),
      );
      expect(state.messages).toEqual([]);
      expect(state.recoveries.refund_uncertain?.backup).toEqual(expected);
      expect(state.recoveries.jobs_failed?.backup?.queuedAt).toBe(at);
    },
  );

  it("holds a missed recovery while the problem is open again", async () => {
    await openThenRecover();
    capture.answers.delivery.set(RESPONSIBLE, "bounced");
    capture.takeMails();
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    later(15 * MINUTE);
    await check();
    later(MINUTE);
    capture.answers.delivery.clear();
    await expect(run("confirm")).resolves.toBe(0);
    found = {};
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toEqual([]);
    expect(recoveriesTo(BACKUP)).toEqual([]);
    later(15 * MINUTE);
    await check();
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
    expect(recoveriesTo(BACKUP)).toHaveLength(1);
  });

  it("does not let an older recovery stand in for a newer one that bounced", async () => {
    await openThenRecover();
    const older = capture.mails.find(({ to }) => to === RESPONSIBLE)?.id ?? "";
    capture.answers.delivery.set(older, "sent");
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    later(5 * MINUTE);
    await check();
    expect(textsTo(RESPONSIBLE).at(-1)).toContain("NEW: Background work");
    found = {};
    later(5 * MINUTE);
    await check();
    capture.takeMails();
    later(5 * MINUTE);
    await check();
    const newer = capture.mails.find(({ to }) => to === RESPONSIBLE)?.id ?? "";
    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
    capture.answers.delivery.set(older, "delivered");
    capture.answers.delivery.set(newer, "bounced");
    later(5 * MINUTE);
    await check();
    capture.takeMails();
    later(HOUR);
    await recordJobs();
    await check();
    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
    expect(recoveriesTo(BACKUP)).toEqual([]);
  });

  it("tells again that a problem is no longer watched when that mail bounced", async () => {
    capture.holdJournal(new Date(now.getTime() - 2 * HOUR));
    await check();
    later(MINUTE);
    await check();
    Object.assign(config, { journal: { off: "No journal yet" } });
    later(MINUTE);
    await check();
    capture.answers.delivery.set(BACKUP, "bounced");
    later(MINUTE);
    await check();
    capture.answers.delivery.clear();
    capture.takeMails();
    later(HOUR);
    await recordJobs();
    await check();
    expect(textsTo(BACKUP).join("\n")).toContain("NOT WATCHED NOW");
    expect(textsTo(RESPONSIBLE).join("\n")).not.toContain("NOT WATCHED NOW");
  });

  it("goes on from a state file written before recoveries were kept", async () => {
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    const current = await stateText();
    const older = current.replace('  "recoveries": {},\n', "");
    expect(older).not.toBe(current);
    await writeFile(path.join(folder, "state", "state.json"), older);
    found = {};
    await check();
    await expect(check()).resolves.toBe(0);
    expect(recoveriesTo(RESPONSIBLE)).toHaveLength(1);
    expect(recoveriesTo(BACKUP)).toHaveLength(1);
  });

  it("keeps what a newer alert said when an older one fails", async () => {
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    const older = capture.mails.find(({ to }) => to === BACKUP)?.id ?? "";
    capture.answers.delivery.set(older, "sent");
    later(15 * MINUTE);
    found.jobs_failed = { count: 2, organizations: 1, since: START };
    await check();
    later(MINUTE);
    await check();
    capture.answers.delivery.set(older, "bounced");
    later(MINUTE);
    await expect(check()).resolves.toBe(1);
    expect(textsTo(BACKUP)).toHaveLength(2);
    expect(printed.at(-1)).not.toContain("alerts_to_backup");
  });

  it("counts mail that nobody's service confirms as reaching nobody", async () => {
    capture.answers.delivery.set(RESPONSIBLE, "sent");
    capture.answers.delivery.set(BACKUP, "sent");
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await expect(check()).resolves.toBe(1);
    later(31 * MINUTE);
    await expect(check()).resolves.toBe(2);
    await expect(monitorStatus()).resolves.toBe(2);
    capture.answers.delivery.delete(RESPONSIBLE);
    await expect(check()).resolves.toBe(1);
    await expect(monitorStatus()).resolves.toBe(0);
  });

  it("counts two people who were never confirmed as nobody", async () => {
    await rm(path.join(folder, "state", "state.json"));
    await expect(check()).resolves.toBe(2);
    await expect(check()).resolves.toBe(1);
  });

  it("confirm reports its own test, not an older message", async () => {
    capture.answers.delivery.set(BACKUP, "sent");
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    const older = capture.mails.find(({ to }) => to === BACKUP)?.id ?? "";
    capture.answers.delivery.set(older, "sent");
    capture.answers.delivery.set(BACKUP, "bounced");
    capture.answers.delivery.set(RESPONSIBLE, "sent");
    later(MINUTE);
    let pauses = 0;
    paused = () => {
      pauses += 1;
      capture.answers.delivery.set(older, "delivered");

      if (pauses === 2) {
        capture.answers.delivery.delete(RESPONSIBLE);
      }
    };

    await expect(run("confirm")).resolves.toBe(2);
    expect(pauses).toBe(2);
    expect(printed.at(-1)).toContain("responsible: delivered");
    expect(printed.at(-1)).toContain("backup: not confirmed");
    await check();
    expect(printed.at(-1)).toContain("alerts_to_backup");
  });

  it("tells a newly named person about what is open", async () => {
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    await check();
    capture.takeMails();
    config.backup.email = "third@example.test";
    await expect(check()).resolves.toBe(1);
    expect(textsTo("third@example.test")[0]).toContain("jobs_failed");
    expect(textsTo(RESPONSIBLE)[0]).not.toContain("jobs_failed");
  });

  it("confirm fails until the mail is delivered to both people", async () => {
    capture.answers.delivery.set(BACKUP, "sent");
    await expect(run("confirm")).resolves.toBe(2);
    expect(printed.at(-1)).toContain("backup: not confirmed");
    capture.answers.delivery.delete(BACKUP);
    await expect(run("confirm")).resolves.toBe(0);
  });

  it("writes and sends nothing without --apply", async () => {
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    const before = await stateText();
    await expect(run("check")).resolves.toBe(1);
    expect(printed.at(-1)).toContain("jobs_failed");
    expect(capture.mails).toEqual([]);
    await expect(stateText()).resolves.toBe(before);
  });

  it("keeps names, addresses, keys and provider text out of mail, state and output", async () => {
    found.jobs_failed = new Error("Ada Lovelace gave 50 dollars");
    connection = null;
    capture.breakCopy();
    capture.answers.send = "refuse";
    await check();
    capture.answers.send = "accept";
    await check();

    const everything = [
      ...capture.mails.map(({ subject, text }) => `${subject}\n${text}`),
      await stateText(),
      ...printed,
    ].join("\n");

    for (const secret of [
      "Lovelace",
      "dollars",
      "hidden-",
      "provider detail",
      "First Person",
      RESPONSIBLE,
      BACKUP,
    ]) {
      expect(everything).not.toContain(secret);
    }

    const { mode } = await stat(path.join(folder, "state", "state.json"));
    expect(mode % 0o1000).toBe(0o600);
  });

  it("still alerts on unwritten decisions when the outside store check is off with a reason", async () => {
    Object.assign(config, { journal: { off: "No journal yet" } });
    found.journal_unwritten = { count: 1, organizations: 1, since: START };
    await expect(check()).resolves.toBe(1);
    expect(textsTo(RESPONSIBLE)[0]).toContain("journal_unwritten");
    expect(textsTo(BACKUP)[0]).toContain("journal_unwritten");
    expect(printed.at(-1)).toContain("Not watched: outside_journal_old");
    Object.assign(config, { journal: { off: "" } });
    await expect(check()).rejects.toThrow("journal");
  });

  it("refuses to go on from a damaged state", async () => {
    await writeFile(path.join(folder, "state", "state.json"), "{");
    await expect(check()).rejects.toThrow("state.json");
    await expect(run("status", "--max-age-minutes", "45")).resolves.toBe(2);
  });

  it.each([
    ["the number of a live process", String(process.pid)],
    ["nothing", ""],
  ])(
    "is not stopped by an old lock file that holds %s",
    async (_name, held) => {
      await writeFile(path.join(folder, "state", "lock"), held);
      await expect(check()).resolves.toBe(0);
    },
  );

  it("does not run without a lock when flock is missing", async () => {
    vi.stubEnv("PATH", folder);

    try {
      await expect(check()).rejects.toThrow("flock must be installed");
    } finally {
      vi.unstubAllEnvs();
    }

    expect(capture.mails).toEqual([]);
  });

  it("lets exactly one of several starters run", async () => {
    const directory = path.join(folder, "state");
    await writeFile(path.join(directory, "lock"), "999999999");
    const holders = Array.from({ length: 4 }, () => startHolder(directory));

    try {
      const said = await Promise.all(holders.map((holder) => holder.said));
      expect(said.filter((text) => text === "held\n")).toHaveLength(1);
      expect(said.filter((text) => text.includes("under way"))).toHaveLength(3);
      await expect(check()).rejects.toThrow("under way");
    } finally {
      for (const { child } of holders) {
        child.stdin.end();
      }

      await Promise.all(
        holders.map(async ({ child }) => {
          if (child.exitCode === null) {
            await once(child, "exit");
          }
        }),
      );
    }

    await expect(check()).resolves.toBe(0);
  });

  it("goes on after a run was killed while it sent, without a second mail", async () => {
    now = new Date();
    later(0);
    await recordJobs();
    await expect(run("confirm")).resolves.toBe(0);
    capture.takeMails();
    const before = capture.attempts.length;
    capture.answers.send = "accept and stall";

    const child = spawn(
      process.execPath,
      [SCRIPT, "confirm", "--config", path.join(folder, "alerts.json")],
      { env: { ...process.env, ...SECRETS }, stdio: "inherit" },
    );

    const exited = once(child, "exit");

    try {
      await expect
        .poll(() => capture.attempts.length, { timeout: 10_000 })
        .toBe(before + 1);
      await expect(check()).rejects.toThrow("under way");
    } finally {
      child.kill("SIGKILL");
      await exited;
    }

    expect(JSON.parse(await stateText())).toMatchObject({
      messages: [
        { role: "responsible", providerId: null, attempted: true },
        { role: "backup", providerId: null, attempted: false },
      ],
    });
    capture.answers.send = "accept";
    now = new Date();
    await expect(check()).resolves.toBe(0);
    expect(capture.mails.map(({ to }) => to)).toEqual([RESPONSIBLE, BACKUP]);
    expect(capture.attempts).toHaveLength(before + 3);
  });

  it("status notices a monitor that stopped or could not tell anybody", async () => {
    await expect(monitorStatus()).resolves.toBe(2);
    await check();
    await expect(monitorStatus()).resolves.toBe(0);
    later(46 * MINUTE);
    await expect(monitorStatus()).resolves.toBe(2);
    found.jobs_failed = { count: 1, organizations: 1, since: START };
    capture.answers.send = "refuse";
    await check();
    await expect(monitorStatus()).resolves.toBe(2);
  });

  it.each([
    ["a missing backup person", { backup: undefined }, "backup"],
    [
      "the same person twice",
      { backup: { name: "Other", email: " Responsible@Example.test" } },
      "backup",
    ],
    [
      "an unnamed person",
      { responsible: { name: " ", email: BACKUP } },
      "responsible",
    ],
    ["an unknown setting", { extra: true }, "extra"],
    ["a missing source", { jobs: {} }, "database_backup"],
    [
      "a settled record of a money check",
      {
        settled: [
          { check: "refund_uncertain", record: "x", reason: "Looked at it" },
        ],
      },
      "settled",
    ],
  ])("refuses %s", async (_name, change, message) => {
    Object.assign(config, change);
    await expect(check()).rejects.toThrow(message);
    expect(capture.mails).toEqual([]);
  });

  it("refuses every address that is not on this machine", async () => {
    config.channel.endpoint = "https://api.example.test";
    await expect(check()).rejects.toThrow("channel.endpoint");
    config.channel.endpoint = capture.origin;
    config.apps.donor = "https://donor.example.test";
    await expect(check()).rejects.toThrow("apps.donor");
  });

  it.each([
    [[], "Usage:"],
    [["watch"], "Usage:"],
    [["check"], "--config is missing"],
    [["check", "--config", "nowhere.json"], "nowhere.json"],
    [["record", "--config", "x", "--job", "other"], "--job"],
    [["status", "--config", "x"], "--max-age-minutes"],
  ])("refuses the command line %j", async (args, message) => {
    await expect(
      runCli(args, { env: SECRETS, log: () => undefined }),
    ).rejects.toThrow(message);
  });
});
