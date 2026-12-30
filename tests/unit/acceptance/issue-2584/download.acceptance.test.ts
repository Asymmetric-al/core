import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import { clientOf } from "../issue-2552/harness";
import { stage, turnOn } from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { askForRows, REASONS } from "../issue-2567/after-confirm-scenarios";
import { knownPeople } from "../issue-2568/known-people";
import { importRun } from "../issue-2580/import-run";
import { viewOf } from "../issue-2580/rename-scenarios";
import { describeResultsDownload } from "./download-scenarios";
import { ORIGIN, rowsOfManifest } from "./file-parts";
import { resultsOf } from "./results-file";

const readPolicies = async () => await Promise.resolve(rowsOfManifest());

describeResultsDownload(
  "#2584 the results as a file",
  () => memoryWorld(),
  readPolicies,
);

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const foundImport = z.looseObject({
  outcomes: z.record(z.string(), z.number()),
});

const page = z
  .object({ rows: z.array(z.record(z.string(), z.json())) })
  .catchall(z.json());

const withOutcomes = (world: World, notAdded: number) =>
  clientOf(
    async (caller, name, args) => {
      const answer = await world.backend(caller, name, args);

      if (name !== "read_data_import" || !("data" in answer)) {
        return answer;
      }

      const found = foundImport.parse(answer.data);
      const outcomes = { ...found.outcomes, not_added: notAdded };

      return { data: z.json().parse({ ...found, outcomes }) };
    },
    { staffOf: world.A },
  );

const generated = (s: Stage, rowCount: number): Stage => {
  const { openReview } = s.ports;

  if (openReview === undefined) {
    throw new Error("No review");
  }

  let source: z.output<typeof page> | undefined;

  return {
    ...s,
    commands: createImportCommands({
      ...s.ports,
      openReview: (person) => {
        const review = openReview(person);

        return {
          ...review,
          readRows: async (args) => {
            source ??= page.parse(
              (await review.readRows({ ...args, p_after_row: 0 })).data,
            );
            const { rows, ...found } = source;
            const after = Math.max(Number(args.p_after_row), 1);
            const left = Math.max(rowCount + 1 - after, 0);

            const made = Array.from(
              { length: Math.min(left, Number(args.p_limit)) },
              (_none, index) => ({ ...rows[0], row: after + 1 + index }),
            );

            return { data: { ...found, rows: made }, error: null };
          },
        };
      },
    }),
  };
};

test("AC 8: gives 1,000,000 rows and refuses one more before anything is charged or written", async () => {
  const world = memoryWorld();
  await turnOn(world);
  const s = stage(world);
  knownPeople(s);
  s.permissions.grant(world.personOf(world.A), "export_records", {
    tenantId: world.A,
  });
  s.answers.next = ({ values }) =>
    values.some(({ value }) => value === "Nobody")
      ? { outcome: "refused", code: "owner_refused" }
      : undefined;

  const id = await importRun(world, s).imported([
    { first_name: "Ana" },
    { first_name: "Nobody" },
  ]);

  const results = resultsOf(world, readPolicies);

  const ask = async (rowCount: number) =>
    await results.ask(generated(s, rowCount), id, {
      caller: { ...s.caller(), client: withOutcomes(world, rowCount) },
      changes: { results: "not_added" },
    });

  await expect(ask(1_000_001)).resolves.toEqual({
    outcome: "refused",
    code: "download_over_limit",
  });
  expect(s.permissions.charges).toEqual([]);
  await expect(world.audited(id)).resolves.toEqual([]);

  const answer = await ask(1_000_000);

  if (answer.outcome === "refused") {
    throw new Error(answer.code);
  }

  const reader = answer.stream.getReader();
  const { value } = await reader.read();
  const lines = new TextDecoder().decode(value).split("\r\n");
  expect(lines[1]).toBe(`"2","Not added","${REASONS.unsaved}","",""`);
  await reader.cancel();
  await expect(world.audited(id)).resolves.toMatchObject([
    { facts: { rowCount: 1_000_000 } },
  ]);
}, 120_000);

const NEW_IN_ANSWERS = new Set([
  "people_saved",
  "rows_kept",
  "complete",
  "unsure",
  "added_record_id",
]);

const asBefore = <Answer extends object>(name: string, answer: Answer) =>
  "data" in answer && name.startsWith("read_")
    ? {
        ...answer,
        data: z
          .json()
          .parse(
            JSON.parse(
              JSON.stringify(answer.data, (key, value: unknown) =>
                NEW_IN_ANSWERS.has(key) ? undefined : value,
              ),
            ),
          ),
      }
    : answer;

const withoutThisMigration = (world: World): World => ({
  ...world,
  backend: async (caller, name, args) =>
    asBefore(name, await world.backend(caller, name, args)),
  work: {
    ...world.work,
    rpc: async (name, args) => asBefore(name, await world.work.rpc(name, args)),
  },
});

test("shows a finished import from a database without this migration, with no link and no download", async () => {
  const world = withoutThisMigration(memoryWorld());
  await turnOn(world);
  const s = stage(world);
  knownPeople(s);
  s.permissions.grant(world.personOf(world.A), "export_records", {
    tenantId: world.A,
  });
  s.answers.next = ({ values }) =>
    values.some(({ value }) => value === "Nobody")
      ? { outcome: "refused", code: "owner_refused" }
      : undefined;

  const id = await importRun(world, s).imported([
    { first_name: "Ana" },
    { first_name: "Nobody" },
  ]);

  const view = await viewOf(s, id);
  expect(view).toMatchObject({
    summary: [
      { code: "added", count: 1 },
      { code: "not_added", count: 1 },
    ],
  });

  for (const offer of ["peopleLink", "didNotComeIn", "resultsDownload"]) {
    expect(view).not.toHaveProperty(offer);
  }

  await expect(
    s.queries.readOutcomes(s.caller(), {
      importId: id,
      outcome: "added",
      afterRow: 0,
    }),
  ).resolves.toMatchObject({ outcome: "found", rows: [{ row: 2 }] });
  await expect(
    s.queries.readRows(s.caller(), {
      importId: id,
      planRevision: 1,
      group: "new",
      afterRow: 0,
    }),
  ).resolves.toMatchObject({
    outcome: "found",
    rows: [{ row: 2 }, { row: 3 }],
  });

  const refused = { outcome: "refused", code: "rows_no_longer_kept" };
  await expect(askForRows(world, s, id)).resolves.toMatchObject(refused);
  await expect(
    resultsOf(world, readPolicies).ask(s, id),
  ).resolves.toMatchObject(refused);
});
