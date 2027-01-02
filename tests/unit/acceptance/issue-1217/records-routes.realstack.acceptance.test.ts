import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { GET as overviewRoute } from "../../../../packages/api/src/field-accounts/records";
import {
  fieldRecordListSchema,
  fieldRecordsSchema,
  holdPlacedSchema,
  resultsRecordedSchema,
} from "../../../../packages/api/src/field-accounts/records/answer";
import { POST as holdRoute } from "../../../../packages/api/src/field-accounts/records/holds";
import { GET as listRoute } from "../../../../packages/api/src/field-accounts/records/list";
import { POST as periodRoute } from "../../../../packages/api/src/field-accounts/records/period";
import { POST as releaseRoute } from "../../../../packages/api/src/field-accounts/records/release";
import { POST as resultsRoute } from "../../../../packages/api/src/field-accounts/records/results";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { missionary, peopleOrg } from "../issue-1133/people-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  endedOn,
  held,
  holding,
  kindOf,
  period,
  plantSchedule,
  recording,
  releasingHold,
} from "./records-harness";

const refusalSchema = z.object({ code: z.string(), error: z.string() });

const NOT_FOUND = "not_permitted_or_not_found";

const REUSED = [
  409,
  "semantic_conflict",
  "This request was already used for something else. Reload the page and try again.",
];

const NOTHING_TO_READ = [404, NOT_FOUND, "These records weren’t found."];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1217 the records routes", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  let signedIn: FieldAccountCaller | null = null;
  let asked: string[] = [];
  let answersAreLost = false;

  const requests = staffRequests("caller-token", async (url, request) => {
    if (!signedIn) {
      throw new Error("Select a person first");
    }

    const who = signedIn;

    const answer = await staffRpc(
      url,
      request,
      who.user,
      who.tenant,
      async (name, args) => {
        asked.push(name);

        return await callFieldAccounts(db, who, name, args);
      },
    );

    return answersAreLost && url.pathname.includes("field_record")
      ? new Response("upstream timed out", { status: 504 })
      : answer;
  });

  const signIn = (
    who: FieldAccountCaller,
    as: "finance" | "development" = "finance",
  ) => {
    signedIn = who;
    requests.select(fieldAccountCallerOf(who, as));
  };

  const PAGE = "https://admin.example.test/api/admin/field-accounts/records";

  const get = async (handler: typeof listRoute, query: string) =>
    await handler(
      new NextRequest(`${PAGE}${query}`, { headers: requests.headers() }),
    );

  const about = (scope: Record<string, string>) =>
    `?${new URLSearchParams(scope)}`;

  const post = async (handler: typeof periodRoute, body: JsonObject) =>
    await handler(
      new NextRequest(PAGE, {
        method: "POST",
        headers: { ...requests.headers(), "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  const refusalOf = async (response: Response) => {
    const { code, error } = refusalSchema.parse(await response.json());

    return [response.status, code, error];
  };

  const answerOf = async (response: Response) => {
    expect([response.status, response.headers.get("cache-control")]).toEqual([
      200,
      "private, no-store",
    ]);

    return z.json().parse(await response.json());
  };

  const endedPerson = async () => {
    const org = await peopleOrg(db);
    const { party } = await missionary(db, org);
    const [key] = await endedOn(db, org, party, ["2016-01-01T00:00:00Z"]);
    await plantSchedule(db, "support_participant", { lengths: [7, 10] });
    signIn(org.finance);

    return { ...org, key };
  };

  beforeAll(() => db.connect());

  beforeEach(() => {
    signedIn = null;
    asked = [];
    answersAreLost = false;
  });

  afterAll(() => db.end());

  it("gives staff the policy and the records of a kind, and no cache may keep them", async () => {
    await inTx(db, async () => {
      const org = await endedPerson();

      const overview = fieldRecordsSchema.parse(
        await answerOf(await get(overviewRoute, "")),
      );

      expect(overview.legalEntities.map(({ id }) => id)).toEqual([org.entity]);
      expect(
        overview.legalEntities[0]?.kinds.find(
          ({ purpose }) => purpose === "support_participant",
        ),
      ).toMatchObject({ readable: true, total: 1, due: 1 });

      const list = fieldRecordListSchema.parse(
        await answerOf(
          await get(
            listRoute,
            about({
              legalEntityId: org.entity,
              purpose: "support_participant",
            }),
          ),
        ),
      );

      expect(list.records.map(({ key }) => key)).toEqual([org.key]);
    });
  });

  it("answers another organization's entity, an unknown kind, a working kind and a malformed question in the same words, and asks the database only what is well formed", async () => {
    await inTx(db, async () => {
      const org = await endedPerson();
      const other = await peopleOrg(db);

      const mine = {
        legalEntityId: org.entity,
        purpose: "support_participant",
      };

      signIn(org.finance);

      for (const query of [
        { ...mine, legalEntityId: other.entity },
        { ...mine, legalEntityId: randomUUID() },
        { ...mine, purpose: "gift_retry" },
        { ...mine, purpose: "no_such_kind" },
        { ...mine, before: "no-such-record" },
      ]) {
        await expect(
          refusalOf(await get(listRoute, about(query))),
          JSON.stringify(query),
        ).resolves.toEqual(NOTHING_TO_READ);
      }

      expect(asked).toHaveLength(5);
      asked = [];

      for (const [handler, query] of [
        [overviewRoute, `?legalEntityId=${org.entity}`],
        [listRoute, ""],
        [listRoute, `?legalEntityId=${org.entity}`],
        [
          listRoute,
          `?legalEntityId=${org.entity}&purpose=support_participant&purpose=support_access`,
        ],
        [listRoute, about({ ...mine, tenantId: other.tenant })],
        [listRoute, about({ ...mine, cause: "because" })],
      ] as const) {
        await expect(
          refusalOf(await get(handler, query)),
          query,
        ).resolves.toEqual(NOTHING_TO_READ);
      }

      expect(asked).toEqual([]);
    });
  });

  it("chooses a period once and says in plain words why another try changes nothing", async () => {
    await inTx(db, async () => {
      const org = await endedPerson();
      const body = period(org, 7);

      await expect(answerOf(await post(periodRoute, body))).resolves.toEqual({
        outcome: "applied",
        version: 1,
        superseded: false,
      });
      await expect(answerOf(await post(periodRoute, body))).resolves.toEqual({
        outcome: "exact_replay",
        version: 1,
        superseded: false,
      });

      for (const [changed, refused] of [
        [{ ...body, length: 10 }, REUSED],
        [
          period(org, 10),
          [
            409,
            "stale",
            "The records policy changed meanwhile. Nothing was saved. Look at what it says now.",
          ],
        ],
        [
          period(org, 8, { expectedVersion: 1 }),
          [
            400,
            "invalid",
            "Choose one of the periods in the list and say why, on one line of at most 300 characters.",
          ],
        ],
        [
          period(org, 7, { schedule: "support_source.US" }),
          [
            404,
            NOT_FOUND,
            "This records policy wasn’t found. Reload the page and try again.",
          ],
        ],
      ] as const) {
        await expect(
          refusalOf(await post(periodRoute, changed)),
        ).resolves.toEqual(refused);
      }
    });
  });

  it("places a hold and releases it, each once", async () => {
    await inTx(db, async () => {
      const org = await endedPerson();
      const placing = holding(org, { supportAssignmentId: org.y });

      const { holdId } = holdPlacedSchema.parse(
        await answerOf(await post(holdRoute, placing)),
      );

      await expect(answerOf(await post(holdRoute, placing))).resolves.toEqual({
        outcome: "exact_replay",
        holdId,
        released: false,
      });

      for (const [changed, refused] of [
        [{ ...placing, reference: "Another matter" }, REUSED],
        [
          holding(org, { reviewOn: "2020-01-01" }),
          [
            400,
            "invalid",
            "Check your answers, then try again. The reference has at most 120 characters, on one line, and the day to look at this again can’t be in the past.",
          ],
        ],
        [
          holding(org, { supportAssignmentId: randomUUID() }),
          [
            404,
            NOT_FOUND,
            "This legal entity or support assignment wasn’t found. Reload the page and try again.",
          ],
        ],
      ] as const) {
        await expect(
          refusalOf(await post(holdRoute, changed)),
        ).resolves.toEqual(refused);
      }

      const releasing = releasingHold(org, holdId);

      for (const outcome of ["applied", "exact_replay"]) {
        await expect(
          answerOf(await post(releaseRoute, releasing)),
        ).resolves.toEqual({ outcome });
      }

      for (const [changed, refused] of [
        [{ ...releasing, reason: "replaced" }, REUSED],
        [
          releasingHold(org, holdId),
          [
            409,
            "already_released",
            "This hold was already released. Look at what it says now.",
          ],
        ],
        [
          releasingHold(org, holdId, { reason: "the review day passed" }),
          [400, "invalid", "Choose why this hold ends, then try again."],
        ],
        [
          releasingHold(org, randomUUID()),
          [
            404,
            NOT_FOUND,
            "This hold wasn’t found. Reload the page and try again.",
          ],
        ],
      ] as const) {
        await expect(
          refusalOf(await post(releaseRoute, changed)),
        ).resolves.toEqual(refused);
      }
    });
  });

  it("records the results that somebody reviewed, and not those of another moment", async () => {
    await inTx(db, async () => {
      const org = await endedPerson();
      await post(periodRoute, period(org, 7));
      const { next } = await kindOf(db, org.finance, "support_participant");
      const body = recording(org, next.sha256);

      for (const outcome of ["applied", "exact_replay"]) {
        expect(
          resultsRecordedSchema.parse(
            await answerOf(await post(resultsRoute, body)),
          ),
        ).toEqual({ outcome, recorded: 1, remaining: 0 });
      }

      for (const [changed, refused] of [
        [{ ...body, reviewedSha256: "0".repeat(64) }, REUSED],
        [
          recording(org, next.sha256),
          [
            409,
            "stale",
            "These records changed since you looked. Nothing was recorded. Look at what it says now.",
          ],
        ],
        [
          recording(org, "what I saw"),
          [
            400,
            "invalid",
            "This page is out of date. Reload it, then try again.",
          ],
        ],
        [
          recording(org, next.sha256, { purpose: "no_such_kind" }),
          [
            404,
            NOT_FOUND,
            "These records weren’t found. Reload the page and try again.",
          ],
        ],
      ] as const) {
        await expect(
          refusalOf(await post(resultsRoute, changed)),
        ).resolves.toEqual(refused);
      }
    });
  });

  const everyRoute = async (org: { entity: string }) => {
    const holdId = randomUUID();

    return [
      await get(overviewRoute, ""),
      await get(
        listRoute,
        about({ legalEntityId: org.entity, purpose: "support_participant" }),
      ),
      await post(periodRoute, period(org, 7)),
      await post(holdRoute, holding(org)),
      await post(releaseRoute, releasingHold(org, holdId)),
      await post(resultsRoute, recording(org, "0".repeat(64))),
    ].map(({ status }) => status);
  };

  it("refuses staff without the right and somebody who is signed out before it asks for a record", async () => {
    await inTx(db, async () => {
      const org = await endedPerson();
      const outsider = await staff(db, org, "development");
      const before = await storedRows(db, [org.tenant]);
      signIn(outsider, "development");
      await expect(everyRoute(org)).resolves.toEqual(
        Array.from({ length: 6 }, () => 403),
      );
      requests.select(null);
      await expect(everyRoute(org)).resolves.toEqual(
        Array.from({ length: 6 }, () => 401),
      );
      expect(asked).toEqual([]);
      await expect(storedRows(db, [org.tenant])).resolves.toEqual(before);
    });
  });

  it("asks for a fresh sign-in before every change and before no look", async () => {
    await inTx(db, async () => {
      const org = await endedPerson();
      const holdId = await held(db, org);
      const before = await storedRows(db, [org.tenant]);
      await db.query(
        `CREATE FUNCTION pg_temp.stale() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN NEW.proved_at := clock_timestamp() - interval '1 day'; RETURN NEW; END $$`,
      );
      await db.query(
        `CREATE TRIGGER stale BEFORE INSERT OR UPDATE ON private.staff_session_proofs
           FOR EACH ROW EXECUTE FUNCTION pg_temp.stale()`,
      );
      await db.query(
        "UPDATE private.staff_session_proofs SET proved_at = proved_at",
      );

      for (const [handler, body] of [
        [periodRoute, period(org, 7)],
        [holdRoute, holding(org)],
        [releaseRoute, releasingHold(org, holdId)],
        [resultsRoute, recording(org, "0".repeat(64))],
      ] as const) {
        const response = await post(handler, body);
        expect(response.headers.get("x-asym-fresh-proof")).toBe("required");
        await expect(refusalOf(response)).resolves.toEqual([
          403,
          "FRESH_PROOF_REQUIRED",
          "Confirm your identity to continue.",
        ]);
      }

      await answerOf(await get(overviewRoute, ""));
      await expect(storedRows(db, [org.tenant])).resolves.toEqual(before);
    });
  });

  it("says that it does not know when the answer is lost, and the same request then finds what was saved", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await inTx(db, async () => {
      const org = await endedPerson();
      const body = holding(org);
      const before = await storedRows(db, [org.tenant]);
      answersAreLost = true;

      await expect(refusalOf(await post(holdRoute, body))).resolves.toEqual([
        503,
        "unavailable",
        "We couldn’t confirm that this was saved. Try again: it won’t be saved twice.",
      ]);
      await expect(refusalOf(await get(overviewRoute, ""))).resolves.toEqual([
        503,
        "unavailable",
        "We couldn’t read how long records are kept. Try again.",
      ]);
      await expect(
        refusalOf(
          await get(
            listRoute,
            about({
              legalEntityId: org.entity,
              purpose: "support_participant",
            }),
          ),
        ),
      ).resolves.toEqual([
        503,
        "unavailable",
        "We couldn’t read these records. Try again.",
      ]);
      expect(logged.mock.calls.map(([said]) => z.string().parse(said))).toEqual(
        [
          "[admin.field_accounts.records.hold] Request failed",
          "[admin.field_accounts.records.read] Request failed",
          "[admin.field_accounts.records.list] Request failed",
        ],
      );

      answersAreLost = false;
      await expect(
        answerOf(await post(holdRoute, body)),
      ).resolves.toMatchObject({ outcome: "exact_replay" });

      const after = await storedRows(db, [org.tenant]);
      expect([
        after["private.field_records_holds"],
        after["public.audit_logs"],
      ]).toEqual([1, (before["public.audit_logs"] ?? 0) + 1]);
    });
  });
});
