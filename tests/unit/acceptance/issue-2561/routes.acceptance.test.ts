import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";

import {
  decidedAnswer,
  editRefusalAnswer,
  importAnswer,
  refusalAnswer,
  rowsAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import { HELD_ROW_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";
import {
  assignmentId,
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import { POST as decide } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/decisions/route";
import { GET as readImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/route";
import { GET as readRows } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/rows/route";
import { refusalBody } from "../issue-2545/harness";
import { answerRpc } from "../issue-2552/harness";
import {
  confirmHeader,
  saved,
  stage,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { fileOf, KIND_NAMES, knownPeople, NOW_VALUE } from "./people";

const PROFILE = "00000000-0000-4000-8000-000000000011";
const base = "http://localhost/api/admin/data-tools/imports";

describe("#2561 the routes of the review", () => {
  let s: Stage;
  let id: string;
  let record: Parameters<typeof confirmHeader>[1];
  let hidden: boolean;
  let searched: Json[];

  beforeEach(async () => {
    const world = memoryWorld(tenantId, PROFILE, { assignmentId, userId });
    hidden = false;
    searched = [];
    s = stage({
      ...world,
      work: {
        ...world.work,
        rpc: async (name, args) => {
          searched.push(args.p_search ?? null);

          return await world.work.rpc(name, args);
        },
      },
    });
    await turnOn(s.world);
    knownPeople(s);
    record = await toReview(s, fileOf(KIND_NAMES), 1);
    ({ id } = record);

    offlineCaller(
      async (_url, request) =>
        await answerRpc(s.world.backend, { staffOf: tenantId }, request),
    );
  });

  const ask = async (
    route: (request: NextRequest) => Promise<Response>,
    request: NextRequest,
  ) =>
    await runWithImportPorts(
      {
        ...s.ports,
        hidesValues: async () => await Promise.resolve(hidden),
        later: () => {},
      },
      async () => await route(request),
    );

  const rows = async (query: string, importId = id, encoded?: string) => {
    const headers = new Headers(callerHeaders());

    if (encoded !== undefined) {
      headers.set("x-import-search", encoded);
    }

    return await ask(
      readRows,
      new NextRequest(`${base}/${importId}/rows?${query}`, { headers }),
    );
  };

  const sendDecision = async (body: JsonObject, importId = id) =>
    await ask(
      decide,
      new NextRequest(`${base}/${importId}/decisions`, {
        method: "POST",
        headers: { ...callerHeaders(), "content-type": "application/json" },
        body: JSON.stringify({
          operationId: randomUUID(),
          planRevision: 1,
          ...body,
        }),
      }),
    );

  const codeIn = async (response: Response) => {
    const { code } = refusalBody.parse(await response.json());

    return [response.status, code];
  };

  it("answers the groups with the import, and the rows of one group by page", async () => {
    const shown = importAnswer.parse(
      await (
        await ask(
          readImport,
          new NextRequest(`${base}/${id}`, { headers: callerHeaders() }),
        )
      ).json(),
    );

    expect(shown.groups).toHaveLength(8);
    expect(shown.groups).toContainEqual({
      group: "needs_decision",
      label: "Needs your decision",
      rows: 5,
    });
    expect(shown.check).toBeNull();

    const response = await rows("planRevision=1&group=fill_in");
    expect(response.headers.get("cache-control")).toBe("no-store");

    expect(rowsAnswer.parse(await response.json())).toMatchObject({
      hidden: false,
      rows: [
        {
          row: 8,
          match: { how: "Same details" },
          changes: [
            {
              now: NOW_VALUE,
              note: "Will be added beside what is in Asym now.",
            },
          ],
        },
      ],
      nextAfterRow: null,
      notOpen: null,
      reasons: null,
    });

    const waiting = rowsAnswer.parse(
      await (await rows("planRevision=1&group=needs_decision")).json(),
    );

    expect(waiting.reasons).toMatchObject([
      { code: "shared_mailbox", rows: 3 },
      { code: "email_in_use", rows: 1 },
      { code: "uncertain_match", rows: 1 },
    ]);
    expect(waiting.rows.map(({ notPossible }) => notPossible?.length)).toEqual([
      0, 0, 0, 1, 1,
    ]);

    const kept = rowsAnswer.parse(
      await (await rows("planRevision=1&group=kept")).json(),
    );

    expect(kept.rows).toMatchObject([
      { changes: [{ note: "The value in Asym stays." }] },
    ]);
  });

  it.each([false, true])(
    "answers a held row with the sentence of #2570 alone, values hidden: %s",
    async (hides) => {
      hidden = hides;
      const response = await rows("planRevision=1&group=held");

      const shown = rowsAnswer
        .parse(await response.json())
        .rows.map(({ cells, ...row }) => ({ ...row, hides: cells === null }));

      expect(shown).toEqual([
        {
          row: 13,
          group: "held",
          hides,
          problems: [],
          reason: null,
          notice: HELD_ROW_WORDS,
          match: null,
          changes: null,
          decision: null,
          choices: null,
          notPossible: null,
        },
      ]);
    },
  );

  it("decides one row, or every row of one reason, and nothing wider", async () => {
    expect(
      decidedAnswer.parse(
        await (
          await sendDecision({
            row: 10,
            choice: "leave_out",
            seenDecision: null,
          })
        ).json(),
      ).decided,
    ).toBe(1);
    expect(
      decidedAnswer.parse(
        await (
          await sendDecision({
            reason: "email_in_use",
            choice: "use_match",
            seenRevision: 1,
          })
        ).json(),
      ),
    ).toMatchObject({ decided: 1, others: 0, notPossible: 0 });

    for (const body of [
      { choice: "leave_out" },
      { choice: "leave_out", group: "needs_decision" },
      {
        choice: "leave_out",
        row: 12,
        seenDecision: null,
        reason: "uncertain_match",
      },
      { choice: "leave_out", row: 12 },
      { choice: "leave_out", reason: "uncertain_match" },
      { choice: "accept_all", row: 12, seenDecision: null },
    ]) {
      await expect(codeIn(await sendDecision(body))).resolves.toEqual([
        400,
        "request_refused",
      ]);
    }

    await expect(
      codeIn(
        await sendDecision({
          row: 12,
          choice: "leave_out",
          seenDecision: null,
          planRevision: 7,
        }),
      ),
    ).resolves.toEqual([409, "changed_elsewhere"]);
  });

  it("refuses a decision over a newer one, with that decision", async () => {
    const press = { row: 10, choice: "leave_out", seenDecision: null };
    await sendDecision(press);
    const response = await sendDecision({ ...press, choice: "add_as_new" });

    expect(response.status).toBe(409);
    expect(refusalAnswer.parse(await response.json())).toMatchObject({
      code: "changed_elsewhere",
      present: {
        id: expect.any(Number) as unknown,
        choice: "leave_out",
        label: "Leave out",
        yours: true,
      },
    });
  });

  it("tells a decision over an older review who changed the import, and when", async () => {
    const tom = await s.seat("Tom Okoro");
    await s.seat("Maria Lopez");
    saved(await confirmHeader(s, record, 2));
    tom();

    for (const [name, words] of [
      [
        "Maria Lopez",
        /^Maria Lopez changed this at \d{2}:\d{2}\. Reload to see their changes\.$/u,
      ],
      [
        undefined,
        /^A colleague changed this at \d{2}:\d{2}\. Name not available\. Reload to see their changes\.$/u,
      ],
    ] as const) {
      hidden = name === undefined;

      for (const body of [
        { row: 12, choice: "leave_out", seenDecision: null },
        { reason: "email_in_use", choice: "use_match", seenRevision: 1 },
      ]) {
        const response = await sendDecision(body);
        const answer = editRefusalAnswer.parse(await response.json());
        expect(response.status).toBe(409);
        expect(answer.code).toBe("changed_elsewhere");
        expect(`${answer.error} ${answer.nextStep}`).toMatch(words);
      }
    }
  });

  it("finds rows by the word in the header, and hands every character on unchanged", async () => {
    const found = await rows(
      "planRevision=1&group=new",
      id,
      encodeURIComponent("Reyes"),
    );

    const all = await rows("planRevision=1&group=new");
    const none = { rows: [], nextAfterRow: null };

    expect(rowsAnswer.parse(await found.json()).rows.length).toBeGreaterThan(0);
    expect(rowsAnswer.parse(await all.json()).rows.length).toBeGreaterThan(0);

    for (const word of ["Zoë Müller-Åß", "50 % of", "ü".repeat(200), "%41"]) {
      const response = await rows(
        "planRevision=1&group=new",
        id,
        encodeURIComponent(word),
      );

      expect(response.status, word).toBe(200);
      expect(rowsAnswer.parse(await response.json())).toMatchObject(none);
      expect(searched, word).toContain(word);
    }
  });

  it("refuses a word that can't be read, is too long or stands in the address", async () => {
    const wanted = "planRevision=1&group=new";

    for (const encoded of ["%", "%E0%A4%A", "", "%20", "x".repeat(201)]) {
      await expect(
        codeIn(await rows(wanted, id, encoded)),
        encoded,
      ).resolves.toEqual([400, "request_refused"]);
    }

    for (const encoded of [undefined, "Reyes"]) {
      await expect(
        codeIn(await rows(`${wanted}&search=Reyes`, id, encoded)),
      ).resolves.toEqual([400, "request_refused"]);
    }
  });

  it("gives no value while values are hidden, and takes no search then", async () => {
    hidden = true;
    const texts: string[] = [];

    for (const group of ["needs_fixing", "needs_decision", "fill_in", "new"]) {
      texts.push(await (await rows(`planRevision=1&group=${group}`)).text());
    }

    for (const value of [
      "Reyes",
      "file.example.org",
      "asym.example.org",
      "Person ",
    ]) {
      expect(texts.join("\n")).not.toContain(value);
    }

    expect(texts.join("\n")).toContain(
      "This email address is marked as shared",
    );
    await expect(
      codeIn(await rows("planRevision=1&group=new", id, "Reyes")),
    ).resolves.toMatchObject([expect.any(Number), "search_hidden"]);
  });

  it("answers an unknown import and an unknown question like every other route", async () => {
    await expect(
      codeIn(await rows("planRevision=1&group=new", randomUUID())),
    ).resolves.toEqual([404, "import_not_found"]);
    await expect(
      codeIn(
        await sendDecision(
          { row: 2, choice: "leave_out", seenDecision: null },
          "nothing",
        ),
      ),
    ).resolves.toEqual([404, "import_not_found"]);

    for (const query of [
      "group=new",
      "planRevision=1",
      "planRevision=1&group=new&tenantId=x",
      "planRevision=1&group=new&afterRow=x",
      "planRevision=1&group=new&search=",
    ]) {
      await expect(codeIn(await rows(query)), query).resolves.toEqual([
        400,
        "request_refused",
      ]);
    }
  });
});
