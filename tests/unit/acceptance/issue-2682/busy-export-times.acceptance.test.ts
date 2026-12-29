import { writeFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { together } from "./at-the-same-time";
import type { Work } from "./at-the-same-time";
import {
  askBehind,
  busyExportWorld,
  localConnection,
} from "./busy-export-world";
import type { Clerk } from "./busy-export-world";
import { GET as reportPage } from "../../../../packages/api/src/admin/crm/reports";
import { readFile, withoutOldGifts } from "./exported-file";
import { comparedToQuiet, middle, ORDERS, stackTime } from "./paired-times";
import type { Condition } from "./paired-times";

const timesFile = (process.env.BUSY_EXPORT_TIMES ?? "").trim();

const PLANTED_MS = 250;

const SEEN_MS = 200;

const GIFTS_PER_FILE = 25;

const ROUNDS = 4;

const ROUNDS_OF = { quiet: ROUNDS, "quiet again": ROUNDS, "held up": 1 };

const OURS = ["Ben Giver 4000 1", "Ada Giver 3500 2"];

const BESIDE: Record<Condition, Work[]> = {
  quiet: [],
  "quiet again": [],
  "held up": [],
  busy: ["export", "import", "mail"],
};

const CONDITIONS = ["quiet", "quiet again", "held up", "busy"] as const;

const QUESTIONS = ["export", "report page"] as const;

const CLOCKS = ["answerMs", "stackMs"] as const;

type Question = (typeof QUESTIONS)[number];

type Answer = Record<(typeof CLOCKS)[number], number> & {
  block: number;
  condition: Condition;
  question: Question;
  at: number;
  met: Work[];
};

const numberOfBlocks = z.coerce
  .number()
  .int()
  .multipleOf(ORDERS.length)
  .min(ORDERS.length)
  .max(48);

const pageSchema = z.object({
  rows: z.array(
    z.object({
      label: z.string(),
      amountCents: z.number(),
      giftCount: z.number(),
    }),
  ),
});

const readPage = (page: string) =>
  pageSchema
    .parse(JSON.parse(page))
    .rows.map(
      ({ label, amountCents, giftCount }) =>
        `${label} ${amountCents} ${giftCount}`,
    );

const compare = (answers: readonly Answer[]) =>
  QUESTIONS.flatMap((question) =>
    CLOCKS.flatMap((clock) => {
      const times = answers.flatMap((answer) =>
        answer.question === question ? [{ ...answer, ms: answer[clock] }] : [],
      );

      return CONDITIONS.map((condition) => ({
        question,
        clock,
        condition,
        middleMs: middle(
          times.flatMap((time) =>
            time.condition === condition ? [time.ms] : [],
          ),
        ),
        timesQuiet: comparedToQuiet(times, condition),
      }));
    }),
  );

describe.runIf(timesFile !== "" && !process.env.CI)(
  "Measurement: the times of our export and our report page, beside a busy neighbour and beside a quiet one (runs only when BUSY_EXPORT_TIMES names a file for the times) @manual",
  () => {
    it("gives the same answers in every condition, and the times show a hold-up that was planted", async () => {
      const blocks = numberOfBlocks.parse(
        process.env.BUSY_EXPORT_BLOCKS?.trim() || "24",
      );

      const receipts = blocks * 6;

      const world = await busyExportWorld({
        ours: { "Ada Giver": [2500, 1000], "Ben Giver": [4000] },
        theirs: { "Ada Giver": [12_000] },
        many: 10_000,
        receipts,
      });

      const { clerk, theirClerk, theirSecondClerk, mail } = world;

      const theirs = [
        "Grace Giver 159985000 10000",
        `Mae Giver ${receipts * 9900} ${receipts}`,
        "Ada Giver 12000 1",
      ];

      await expect(world.printReceipts()).resolves.toMatchObject({
        ready: receipts,
        failed: 0,
      });

      const stranger = await localConnection();
      const answers: Answer[] = [];
      const files = new Set<string>();
      const pages = new Set<string>();
      const theirFiles = new Set<string>();
      const theirSecondFiles = new Set<string>();
      const done = { files: 0, gifts: 0, mails: 0 };
      let giftsAskedFor = 0;

      const ask = {
        export: async () => {
          files.add(await world.exportFile(clerk));
        },
        "report page": async () => {
          const { status, text } = await world.ask(
            clerk,
            reportPage,
            "?slice=donors",
          );

          expect(status, text).toBe(200);
          pages.add(text.replace(/"requestId":"[^"]*"/, '"requestId":""'));
        },
      };

      async function time(question: Question) {
        const start = performance.now();
        const { upstreamMs } = await world.measured(ask[question]);

        return { start, end: performance.now(), upstreamMs };
      }

      async function timeHeldUp(question: Question) {
        await stranger.query("begin");
        await stranger.query(
          "lock table public.posted_gifts in access exclusive mode",
        );

        const { waited, answer } = await askBehind(
          world.db,
          stranger,
          () => time(question),
          PLANTED_MS,
        );

        expect(waited, "our answer waits for the planted lock").toBe(true);

        return answer;
      }

      async function askBoth(block: number, condition: Condition) {
        for (const question of QUESTIONS) {
          const { start, end, upstreamMs } = await (condition === "held up"
            ? timeHeldUp(question)
            : time(question));

          answers.push({
            block,
            condition,
            question,
            at: performance.timeOrigin + start,
            answerMs: end - start,
            stackMs: stackTime(upstreamMs),
            met: world.metBetween(start, end),
          });
        }
      }

      async function besideTheNeighbour(weAsk: () => Promise<void>) {
        const enough = new AbortController();

        const keepAt = async (work: Work, run: () => Promise<void>) => {
          do {
            await world.during(work, run);
          } while (!enough.signal.aborted);
        };

        const keepExporting = async (who: Clerk, found: Set<string>) => {
          await keepAt("export", async () => {
            const file = await world.exportFile(who);
            found.add(withoutOldGifts(file, giftsAskedFor));
            done.files += 1;
          });
        };

        const weKeepAsking = async () => {
          const giftsBefore = done.gifts;
          let rounds = 0;

          while (
            !enough.signal.aborted &&
            (rounds < ROUNDS || done.gifts === giftsBefore)
          ) {
            await weAsk();
            rounds += 1;
          }

          enough.abort();
        };

        await together(enough, [
          keepExporting(theirClerk, theirFiles),
          keepExporting(theirSecondClerk, theirSecondFiles),
          keepAt("import", async () => {
            giftsAskedFor += GIFTS_PER_FILE;
            await world.importGifts(theirClerk, GIFTS_PER_FILE);
            done.gifts += GIFTS_PER_FILE;
          }),
          keepAt("mail", async () => {
            const { sent, failures, error } = await mail.work(1);
            expect({ failures, error }).toEqual({ failures: 0 });
            done.mails += sent;
          }),
          weKeepAsking(),
        ]);
      }

      for (const question of QUESTIONS) {
        await ask[question]();
        await ask[question]();
      }

      const loadBefore = loadavg();

      for (let block = 0; block < blocks; block += 1) {
        for (const condition of ORDERS[block % ORDERS.length] ?? []) {
          if (condition === "busy") {
            await besideTheNeighbour(() => askBoth(block, condition));
            continue;
          }

          for (let round = 0; round < ROUNDS_OF[condition]; round += 1) {
            await askBoth(block, condition);
          }
        }
      }

      const loadAfter = loadavg();

      expect([...files].map((file) => readFile(file))).toEqual([OURS]);
      expect([...pages].map((page) => readPage(page))).toEqual([OURS]);

      for (const found of [theirFiles, theirSecondFiles]) {
        expect([...found].map((file) => readFile(file))).toEqual([theirs]);
      }

      expect(readFile(await world.exportFile(theirClerk))).toContain(
        `Old Giver ${done.gifts * 2500} ${done.gifts}`,
      );

      for (const { question, condition, met } of answers) {
        expect(met, `${question}, ${condition}`).toEqual(BESIDE[condition]);
      }

      const heldUp = answers.flatMap(({ condition, answerMs, stackMs }) =>
        condition === "held up" ? [answerMs, stackMs] : [],
      );

      expect(heldUp).toHaveLength(blocks * QUESTIONS.length * CLOCKS.length);
      expect(Math.min(...heldUp)).toBeGreaterThan(SEEN_MS);

      const result = {
        machine: { processors: availableParallelism(), loadBefore, loadAfter },
        neighbour: { ...done, mailsLeft: receipts - done.mails },
        compared: compare(answers),
        answers,
      };

      writeFileSync(timesFile, JSON.stringify(result, null, 2));
    }, 600_000);
  },
);
