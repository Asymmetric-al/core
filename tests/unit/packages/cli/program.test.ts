import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { COMMANDS } from "../../../../packages/cli/src/commands";
import { EXIT_MEANINGS } from "../../../../packages/cli/src/problem";
import { asym, newHome, problemIn } from "./asym-and-core";

const CLI = path.resolve("packages/cli");

describe("AL-2898: what the asym command line says about itself", () => {
  it("names every command, every option for all of them, and every exit code", async () => {
    const { exit, out } = await asym(await newHome(), "");

    expect(exit).toBe(0);

    for (const { words } of COMMANDS) {
      expect(out).toContain(words.join(" "));
    }

    for (const word of [
      "--json",
      "--dry-run",
      "--idempotency-key",
      "--address",
      ...Object.keys(EXIT_MEANINGS),
    ]) {
      expect(out).toContain(word);
    }

    const lines = out.split("\n").map((line) => line.trimStart());
    expect(lines.some((line) => /\S\S{33}[A-Z]/.test(line))).toBe(false);
  });

  it("explains each option of a command, from the registry", async () => {
    expect(COMMANDS).not.toHaveLength(0);

    for (const { words, input } of COMMANDS) {
      const { out } = await asym(await newHome(), `${words.join(" ")} --help`);

      for (const { description } of Object.values(input.properties)) {
        expect(out).toContain(description);
      }
    }
  });

  it("gives a command's schema, and finds commands by what they do", async () => {
    const home = await newHome();
    const schema = await asym(home, "schema accounting report read --json");

    expect(JSON.parse(schema.out)).toMatchObject({
      command: "asym accounting report read",
      readOnly: true,
      options: { firstMonth: "--first-month", limit: "--limit" },
      input: { type: "object" },
      answer: { type: "object" },
    });

    const found = await asym(home, "tools search missing REPORT --json");

    expect(JSON.parse(found.out)).toEqual({
      commands: [
        expect.objectContaining({
          command: "asym accounting report-gaps read",
        }),
      ],
    });

    const none = await asym(home, "tools search payroll --json");
    expect(JSON.parse(none.out)).toEqual({ commands: [] });
  });

  it("explains how to read the balances and the counts before signing in", async () => {
    const home = await newHome();
    const report = await asym(home, "schema accounting report read --json");
    const gaps = await asym(home, "schema accounting report-gaps read --json");

    const balances: unknown = JSON.parse(report.out);
    const counts: unknown = JSON.parse(gaps.out);

    expect(balances).toHaveProperty(
      "description",
      expect.stringMatching(/working report/i),
    );

    for (const [field, meaning] of Object.entries({
      beforeCents:
        /debits minus credits.*negative.*0.*firstMonth.*openingDate/i,
      debitCents: /debits.*opening balances.*firstMonth.*openingDate/i,
      creditCents: /credits.*opening balances.*firstMonth.*openingDate/i,
    })) {
      expect(balances).toHaveProperty(
        `answer.properties.answer.oneOf.0.properties.report.properties.figures.items.properties.${field}.description`,
        expect.stringMatching(meaning),
      );
    }

    const meanings = {
      entries: /entries/i,
      openingRecorded: /opening balances.*false.*approved.*zero/i,
      giftsNotReleased: /gifts/i,
      giftsChanged: /posted gifts/i,
      termsNotDecided: /sets of donor terms/i,
      placedGiftsNotDecided: /gifts placed by staff.*decision by fund/i,
      giftsWithoutTerms: /gifts.*included in giftsNotReleased/i,
      currency: /currency of these books/i,
      sharedCostMonths: /months/i,
      sharedCostMonthStarts: /first day.*newest first.*24/i,
      moreSharedCostMonths:
        /true.*older.*newest 24.*whichever page.*nextCursor.*rest.*earlier lastMonth/i,
      feesNotReleased: /processing fees.*waiting for release.*absent/i,
      payoutsNotReleased: /payout steps.*waiting for release/i,
      activityLocation: /abroad/i,
    };

    expect(counts).toHaveProperty(
      "answer.properties.answer.properties.gaps.properties",
      {
        legalEntityId: { type: "string" },
        ...Object.fromEntries(
          Object.entries(meanings).map(([field, meaning]) => {
            const description: unknown = expect.stringMatching(meaning);

            return [field, expect.objectContaining({ description })];
          }),
        ),
      },
    );
  });

  it.each(["--help", "-h", "--help --json", "accounting report -h"])(
    "shows its help for `%s`",
    async (words) => {
      const { exit, out } = await asym(await newHome(), words);

      expect(exit).toBe(0);
      expect(out).toContain("auth login");
    },
  );

  it.each([
    "nope",
    "auth",
    "auth nope",
    "schema nope",
    "accounting report",
    "--bogus",
    "--json",
    "--json accounting report read",
  ])("stops with exit 2 for `%s`", async (words) => {
    const { exit, out, err } = await asym(await newHome(), words);

    expect(exit).toBe(2);
    expect(out).toBe("");
    expect(problemIn(err).suggestion).toContain("asym");
  });
});

describe("AL-2898: the asym program as one file under Node", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "asym-bundle-"));
  const file = path.join(folder, "asym.mjs");

  const start = (...args: string[]) =>
    spawnSync(process.execPath, [file, ...args], {
      encoding: "utf-8",
      env: { NODE_ENV: "test", PATH: process.env.PATH, HOME: folder },
      cwd: folder,
    });

  beforeAll(() => {
    const built = spawnSync(
      "bun",
      ["build", "src/bin.ts", "--target=node", `--outfile=${file}`],
      { cwd: CLI, encoding: "utf-8" },
    );

    if (built.status !== 0) {
      throw new Error(built.stderr);
    }
  });

  afterAll(() => rm(folder, { recursive: true, force: true }));

  it("answers on stdout with exit 0", () => {
    const { status, stdout, stderr } = start("auth", "status", "--json");

    expect({ status, stdout, stderr }).toEqual({
      status: 0,
      stdout: '{"connections":[]}\n',
      stderr: "",
    });
  });

  it("puts a problem on stderr alone, with its exit code", () => {
    const { status, stdout, stderr } = start("accounting", "report", "read");

    expect(status).toBe(10);
    expect(stdout).toBe("");
    expect(problemIn(stderr).code).toBe("not_connected");
  });
});
