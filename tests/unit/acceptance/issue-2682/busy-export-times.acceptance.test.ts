import { writeFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { setTimeout as pause } from "node:timers/promises";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  busyExportWorld,
  connection,
  holdsUpARequest,
} from "./busy-export-world";
import type { Clerk, Work } from "./busy-export-world";
import { GET as reportPage } from "../../../../packages/api/src/admin/crm/reports";
import { endClean } from "../issue-2681/wp8a-p2r1a-harness";
import { comparedToQuiet, middle, ORDERS } from "./paired-times";
import type { Condition } from "./paired-times";

const timesFile = process.env.BUSY_EXPORT_TIMES ?? "";

const blocks = z.coerce
  .number()
  .int()
  .min(1)
  .max(48)
  .default(24)
  .parse(process.env.BUSY_EXPORT_BLOCKS);

const PLANTED_MS = 250;

const SEEN_MS = 200;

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

describe.runIf(timesFile !== "")(
  "Measurement: the times of our export and our report page, beside a busy neighbour and beside a quiet one (runs only when BUSY_EXPORT_TIMES names a file for the times) @manual",
  () => {
    const db = connection();
    const stranger = connection();

    beforeAll(() => Promise.all([db.connect(), stranger.connect()]));

    afterAll(async () => {
      await stranger.end();
      await endClean(db);
    });

    it(
      "gives the same answers in every condition, and the times show a hold-up that was planted",
      async () => {
        const world = await busyExportWorld(db, {
          ours: { "Ada Giver": [2500, 1000], "Ben Giver": [4000] },
          theirs: { "Ada Giver": [12_000] },
          many: 10_000,
          receipts: 6 + blocks,
        });

        const { clerk, theirClerk, theirSecondClerk, mail } = world;
        await world.printReceipts();

        const ask = {
          export: () => world.exportFile(clerk),
          "report page": () => world.ask(clerk, reportPage, "?slice=donors"),
        };

        const answers: Answer[] = [];
        const texts = { export: new Set(), "report page": new Set() };
        const theirs = { files: 0, gifts: 0 };
        const over = new AbortController();

        const theyAreAllAtWork = () => {
          over.signal.throwIfAborted();
          const now = performance.now();
          const met = world.metBetween(now, now);

          return BESIDE.busy.every((work) => met.has(work));
        };

        const lockEverybodysGifts = async () => {
          await stranger.query("begin");
          await stranger.query(
            "lock table public.posted_gifts in access exclusive mode",
          );
        };

        const letGoLater = async () => {
          await vi.waitUntil(() => holdsUpARequest(db, stranger), {
            interval: 5,
            timeout: 30_000,
          });
          await pause(PLANTED_MS);
          await stranger.query("rollback");
        };

        async function time(
          block: number,
          condition: Condition,
          question: Question,
        ) {
          if (condition === "busy") {
            await vi.waitUntil(theyAreAllAtWork, {
              interval: 1,
              timeout: 30_000,
            });
          }

          if (condition === "held up") {
            await lockEverybodysGifts();
          }

          const stackTime = world.ourStackTime();
          const start = performance.now();

          const [{ status, text, end }] = await Promise.all([
            ask[question]().then((answer) => ({
              ...answer,
              end: performance.now(),
            })),
            condition === "held up" ? letGoLater() : null,
          ]);

          expect(status, `${question}, ${condition}`).toBe(200);
          texts[question].add(text.replace(/"requestId":"[^"]*"/, ""));
          answers.push({
            block,
            condition,
            question,
            at: performance.timeOrigin + start,
            answerMs: end - start,
            stackMs: world.ourStackTime() - stackTime,
            met: [...world.metBetween(start, end)].toSorted(),
          });
        }

        async function measure() {
          const loadBefore = loadavg();

          for (let block = 0; block < blocks; block += 1) {
            for (const condition of ORDERS[block % ORDERS.length] ?? []) {
              if (condition === "busy") {
                world.letTheNeighbourWork();
              }

              for (const question of QUESTIONS) {
                await time(block, condition, question);
              }

              await world.holdTheNeighbour();
            }
          }

          return {
            machine: {
              processors: availableParallelism(),
              loadBefore,
              loadAfter: loadavg(),
            },
            neighbour: { ...theirs, mails: mail.sent.length },
            compared: compare(answers),
            answers,
          };
        }

        const allDay = async (work: Work, run: () => Promise<void>) => {
          while (!over.signal.aborted) {
            await world.during(work, run);
          }
        };

        const exporting = async (who: Clerk) => {
          await allDay("export", async () => {
            const { status } = await world.exportFile(who);
            expect(status, "the neighbour may export too").toBe(200);
            theirs.files += 1;
          });
        };

        for (const question of QUESTIONS) {
          await ask[question]();
          await ask[question]();
        }

        await world.holdTheNeighbour();
        const measuring = measure();

        const day = [
          exporting(theirClerk),
          exporting(theirSecondClerk),
          allDay("import", async () => {
            await world.importGifts(theirClerk, 25);
            theirs.gifts += 25;
          }),
          allDay("mail", async () => {
            const { called } = await mail.work();
            expect(called, "receipts are left to mail").toBeGreaterThan(0);
          }),
          measuring,
        ].map(async (work) => {
          try {
            await work;
          } finally {
            over.abort();
            world.letTheNeighbourWork();
          }
        });

        await Promise.allSettled(day);
        await Promise.all(day);

        writeFileSync(timesFile, JSON.stringify(await measuring, null, 2));

        expect(texts.export.size).toBe(1);
        expect(texts["report page"].size).toBe(1);

        for (const { question, condition, met } of answers) {
          expect(met, `${question}, ${condition}`).toEqual(BESIDE[condition]);
        }

        const heldUp = answers.flatMap(({ condition, answerMs, stackMs }) =>
          condition === "held up" ? [answerMs, stackMs] : [],
        );

        expect(heldUp).toHaveLength(blocks * QUESTIONS.length * CLOCKS.length);
        expect(Math.min(...heldUp)).toBeGreaterThan(SEEN_MS);
      },
      60_000 + blocks * 15_000,
    );
  },
);
