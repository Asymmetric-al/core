import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";

import { GET as readOutcomes } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/outcomes/route";
import { GET as readRows } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/rows/route";
import {
  HIDE_VALUES_COOKIE,
  hiddenFor,
  hidesValues,
} from "../../../../packages/api/src/admin/imports-migration/hide-values";
import {
  outcomesAnswer,
  rowsAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import {
  ADDITION_WORDS,
  EMAIL_LEFT_OUT_WORDS,
  restrictionsNotSaved,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import {
  assignmentId,
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import { answerRpc } from "../issue-2552/harness";
import { stage, turnOn } from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { idOf, knownPeople } from "../issue-2568/known-people";
import { importRun } from "../issue-2580/import-run";
import type { ImportRun } from "../issue-2580/import-run";
import { personCreated } from "../issue-2586/receipts";

const PERSON = "00000000-0000-4000-8000-000000000011";
const SESSION = "session-signal";
const UNSAVED = restrictionsNotSaved(["No mail"]);

type Route = (request: NextRequest) => Promise<Response>;

describe("#2584 what a note may say while values are hidden", () => {
  let s: Stage;
  let people: ReturnType<typeof knownPeople>;
  let run: ImportRun;

  beforeEach(async () => {
    const world = memoryWorld(tenantId, PERSON, { assignmentId, userId });
    await turnOn(world);
    s = stage(world);
    people = knownPeople(s);
    run = importRun(world, s);

    offlineCaller(
      async (_url, request) =>
        await answerRpc(world.backend, { staffOf: tenantId }, request),
    );
  });

  const ask = async (route: Route, path: string, isHidden: boolean) => {
    const response = await runWithImportPorts(
      {
        ...s.ports,
        hidesValues: async (request, subject) =>
          await Promise.resolve(
            hidesValues(
              request.cookies.get(HIDE_VALUES_COOKIE)?.value,
              subject,
              SESSION,
            ),
          ),
        later: () => {},
      },
      async () =>
        await route(
          new NextRequest(
            `http://localhost/api/admin/data-tools/imports/${path}`,
            {
              headers: {
                ...callerHeaders(),
                ...(isHidden && {
                  cookie: `${HIDE_VALUES_COOKIE}=${hiddenFor(s.caller().subject, SESSION)}`,
                }),
              },
            },
          ),
        ),
    );

    expect(response.status).toBe(200);
    const body: unknown = await response.json();

    return body;
  };

  const results = async (id: string, outcome: string, isHidden: boolean) =>
    outcomesAnswer.parse(
      await ask(readOutcomes, `${id}/outcomes?outcome=${outcome}`, isHidden),
    ).rows;

  const review = async (id: string, group: string, isHidden: boolean) =>
    rowsAnswer.parse(
      await ask(readRows, `${id}/rows?planRevision=1&group=${group}`, isHidden),
    ).rows;

  it("doesn't repeat what the file says about No mail in the results", async () => {
    const ana = people.know("Ana");

    const { id } = await run.planned([
      { first_name: "Ana", phone: "555-0199", no_mail: "yes" },
    ]);

    s.crm.gone.add(ana);
    await run.confirm(id);
    await run.drainAll();

    const [open] = await results(id, "not_filled_in", false);
    expect(open).toMatchObject({ row: 2, notes: [UNSAVED] });
    await expect(results(id, "not_filled_in", true)).resolves.toEqual([
      { ...open, notes: [] },
    ]);
  });

  it("doesn't say that a person asked not to be contacted", async () => {
    people.know("Ana");
    people.askNoContact("Ana");

    const { id } = await run.planned([
      { first_name: "Ana", phone: "555-0199" },
    ]);

    const [planned] = await review(id, "fill_in", false);
    expect(planned?.notice).toBe(ADDITION_WORDS.doNotContact);
    const [hidden] = await review(id, "fill_in", true);
    expect(hidden).toMatchObject({ row: 2, group: "fill_in" });
    expect(hidden?.notice).toBeUndefined();

    await run.confirm(id);
    await run.drainAll();

    const [open] = await results(id, "filled_in", false);
    expect(open?.notes).toEqual([ADDITION_WORDS.doNotContact]);
    await expect(results(id, "filled_in", true)).resolves.toEqual([
      { ...open, notes: [] },
    ]);
  });

  it("hides the evidence for a shared address and household while keeping the row numbers", async () => {
    Object.assign(s.owners, {
      addressClaims: async () =>
        await Promise.resolve([
          { row: 2, claims: [] },
          { row: 3, claims: ["legacy_payer"] },
        ]),
    });

    const { id } = await run.planned(
      [
        {
          first_name: "Ana",
          last_name: "Li",
          email: "x@e.org",
          donor: "1",
          household: "H1",
        },
        {
          first_name: "Ana",
          last_name: "Lee",
          email: "x@e.org",
          donor: "2",
          household: "H1",
        },
      ],
      "SiteStacker",
    );

    const shown = await review(id, "new", false);
    expect(shown[1]?.related?.household).toContain("likely spouses");
    expect(shown[1]?.sharedAddress?.evidence).toContain(
      "active recurring gift",
    );
    const hidden = await review(id, "new", true);
    expect(hidden[1]?.related?.row).toBe(2);
    expect.soft(hidden[1]?.related?.household).toBeUndefined();
    expect.soft(hidden[1]?.sharedAddress?.evidence).toBeUndefined();
  });

  it("doesn't say that nobody shares the household ID", async () => {
    const { id } = await run.planned([{ first_name: "Ana", household: "H1" }]);

    const [planned] = await review(id, "new", false);
    expect(planned?.notice).toBe(ADDITION_WORDS.householdAlone);
    const [hidden] = await review(id, "new", true);
    expect(hidden).toMatchObject({ row: 2, group: "new" });
    expect(hidden?.notice).toBeUndefined();

    await run.confirm(id);
    await run.drainAll();

    const [open] = await results(id, "added", false);
    expect(open?.notes).toEqual([ADDITION_WORDS.householdAlone]);
    await expect(results(id, "added", true)).resolves.toEqual([
      { ...open, notes: [] },
    ]);
  });

  describe("a person who came in without the email address", () => {
    beforeEach(() => {
      s.answers.next = () => ({
        outcome: "added",
        personId: idOf("Ben"),
        leftOut: ["email"],
        effects: [personCreated(idOf("Ben"))],
      });
    });

    it("still says that an email address was left out", async () => {
      const id = await run.imported([{ first_name: "Ben" }]);

      await expect(results(id, "added", true)).resolves.toMatchObject([
        { row: 2, notes: [EMAIL_LEFT_OUT_WORDS.inResultsAlone] },
      ]);
    });

    it("still says that somebody in Asym has the email address", async () => {
      s.crm.emails.set("ben@example.org", people.know("Ana"));

      const { id } = await run.planned([
        { first_name: "Ben", email: "ben@example.org" },
      ]);

      const decided = await s.commands.decideRow(s.caller(), {
        operationId: randomUUID(),
        importId: id,
        planRevision: 1,
        row: 2,
        seenDecision: null,
        choice: "add_as_new",
      });

      expect(decided.outcome).toBe("recorded");
      await run.confirm(id);
      await run.drainAll();

      await expect(results(id, "added", true)).resolves.toMatchObject([
        { row: 2, notes: [EMAIL_LEFT_OUT_WORDS.inResults] },
      ]);
    });
  });

  it.each([
    ["the first page", 0],
    ["a later page without a row", 9],
  ])(
    "says on %s of the results and of Review that values are hidden",
    async (_, after) => {
      const { id } = await run.planned([{ first_name: "Ana" }]);
      const rows = `${id}/rows?planRevision=1&group=new&afterRow=${after}`;

      const reviewed = async (isHidden: boolean) =>
        rowsAnswer.parse(await ask(readRows, rows, isHidden));

      await expect(reviewed(true)).resolves.toMatchObject({
        hidden: true,
        valuesHidden: true,
      });
      await expect(reviewed(false)).resolves.not.toHaveProperty("valuesHidden");

      await run.confirm(id);
      await run.drainAll();

      const ended = async (isHidden: boolean) =>
        outcomesAnswer.parse(
          await ask(
            readOutcomes,
            `${id}/outcomes?outcome=added&afterRow=${after}`,
            isHidden,
          ),
        );

      const hidden = await ended(true);
      expect(hidden).toMatchObject({ valuesHidden: true });
      expect(hidden.rows).toHaveLength(after === 0 ? 1 : 0);
      await expect(ended(false)).resolves.not.toHaveProperty("valuesHidden");
    },
  );
});
