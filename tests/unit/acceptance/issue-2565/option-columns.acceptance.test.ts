import { describe, expect, it } from "vitest";

import { z } from "zod";

import type { PeopleField } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { drain } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  pressConfirm,
  readImport,
  saved,
  target,
} from "../issue-2557/harness";
import {
  cellWorld,
  checkedWith,
  FIELDS,
  matchedWith,
  problemsOf,
  stagedImport,
} from "../issue-2559/harness";

const frequency = (label: string): PeopleField => ({
  key: "frequency",
  label: "Frequency",
  kind: "option",
  cardinality: "single",
  required: false,
  options: {
    allowsOpenValues: true,
    choices: [{ id: "freq_m", label }],
  },
});

const matches = matchedWith({}, ["name", "frequency"]);

const source = z.object({ mapping: z.json() }).catchall(z.json());

async function withChoices(optionId: string) {
  const stored = cellWorld();

  const s = await stagedImport({
    ...stored,
    work: {
      ...stored.work,
      rpc: async (name, args) => {
        const reply = await stored.work.rpc(name, args);

        if (name !== "read_import_plan_chunk" || !("data" in reply)) {
          return reply;
        }

        const { data } = source.safeParse(reply.data);

        if (data === undefined) {
          return reply;
        }

        return {
          data: {
            ...data,
            option_choices: [
              {
                column: 2,
                field: "frequency",
                choices: [
                  { source: "Monthly", optionId },
                  { source: "Yearly", optionId: null },
                ],
              },
            ],
          },
        };
      },
    },
  });

  s.offer([...FIELDS, frequency("Every month")]);

  return s;
}

describe("#2565 checking a mapped code column", () => {
  it("holds every unknown value even when the field permits new ones and even when the label or ID is in the file", async () => {
    const s = await stagedImport();
    s.offer([...FIELDS, frequency("Monthly")]);

    const result = await checkedWith(
      s,
      "Name,Frequency\nAna,Weekly\nBen,Monthly\nCass,freq_m\nDi,",
      matches,
    );

    expect(result.plan).toMatchObject({ rows: 4, new: 1, needsFixing: 3 });
    expect(s.matched.map(({ values }) => values)).toEqual([
      [{ field: "name", value: "Di" }],
    ]);

    const problems = await problemsOf(s, result.id);
    expect(problems).toEqual(
      [2, 3, 4].map((row) => ({
        row,
        problems: [
          {
            column: 2,
            field: "frequency",
            happened: "This value has no matching option.",
            nextStep:
              "Choose an existing option in Values or leave this value out.",
          },
        ],
      })),
    );
  });

  it("takes a stored match through the file check by ID after the label changes", async () => {
    const s = await withChoices("freq_m");

    const result = await checkedWith(
      s,
      "Name,Frequency\nAna,MONTHLY.\nBen,Yearly",
      matches,
    );

    expect(result.plan).toMatchObject({ new: 2, needsFixing: 0 });
    expect(s.matched.map(({ values }) => values)).toEqual([
      [
        { field: "name", value: "Ana" },
        { field: "frequency", value: "freq_m" },
      ],
      [{ field: "name", value: "Ben" }],
    ]);
    expect(JSON.stringify(await s.world.recorded())).not.toContain(
      "Every month",
    );
  });

  it("uses neither the option match nor a missing choice while the column is ignored, then restores both", async () => {
    const s = await withChoices("freq_m");

    const initial = await checkedWith(
      s,
      "Name,Frequency\nAna,Monthly\nBen,Yearly\nCy,Unknown",
      matches,
    );

    const setMode = async (mode: "fill_empty" | "ignore") => {
      const current = await readImport(s, initial.id);

      const changed = saved(
        await s.commands.chooseMode(s.caller(), {
          ...target(current),
          planRevision: current.plan?.revision,
          column: 2,
          mode,
        }),
      );

      return await checkRows(s, target(changed));
    };

    expect(initial.plan).toMatchObject({ new: 2, needsFixing: 1 });
    const first = s.matched.length;
    expect((await setMode("ignore")).plan).toMatchObject({
      new: 3,
      needsFixing: 0,
    });
    expect(s.matched.slice(first).map(({ values }) => values)).toEqual([
      [{ field: "name", value: "Ana" }],
      [{ field: "name", value: "Ben" }],
      [{ field: "name", value: "Cy" }],
    ]);
    const again = s.matched.length;
    expect((await setMode("fill_empty")).plan).toMatchObject({
      new: 2,
      needsFixing: 1,
    });
    expect(s.matched.slice(again).map(({ values }) => values)).toEqual([
      [
        { field: "name", value: "Ana" },
        { field: "frequency", value: "freq_m" },
      ],
      [{ field: "name", value: "Ben" }],
    ]);
  });

  it("writes only the chosen ID after another rename, and no default on blanks or a value left out", async () => {
    const s = await withChoices("freq_m");

    const result = await checkedWith(
      s,
      "Name,Frequency\nAna,MONTHLY.\nBen,Yearly\nCy,",
      matches,
    );

    s.offer([...FIELDS, frequency("Twelve times a year")]);

    const answer = await pressConfirm(s, result.id);

    if (answer.outcome === "refused" || answer.job === undefined) {
      throw new Error(answer.outcome === "refused" ? answer.code : "No job");
    }

    const job = createPeopleImportJob({
      owners: s.owners,
      access: s.ports.access,
      registry: REGISTRY,
    });

    await sendJob(answer.job, s.planBox.dispatcher);
    await drain(s.world.work, job, s.planBox);

    expect(s.asked.map(({ values }) => values)).toEqual([
      [
        { field: "name", value: "Ana" },
        { field: "frequency", value: "freq_m" },
      ],
      [{ field: "name", value: "Ben" }],
      [{ field: "name", value: "Cy" }],
    ]);
  });

  it("refuses a stale option instead of falling back to a label or to raw text", async () => {
    const s = await withChoices("retired");
    const result = await checkedWith(s, "Name,Frequency\nAna,Monthly", matches);

    expect(result.plan).toMatchObject({ new: 0, needsFixing: 1 });
    expect(s.matched).toEqual([]);
  });
});
