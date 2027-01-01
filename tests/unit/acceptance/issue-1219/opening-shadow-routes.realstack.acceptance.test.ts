import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  GET,
  POST,
} from "../../../../packages/api/src/field-accounts/opening-shadow";
import {
  openingShadowProgressSchema,
  openingShadowSchema,
  openingShadowStartedSchema,
} from "../../../../packages/api/src/field-accounts/opening-shadow/answer";
import { POST as CONTINUE } from "../../../../packages/api/src/field-accounts/opening-shadow/continue";
import { jsonObjectSchema } from "../../../../packages/database/types/json";
import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { source } from "../issue-1144/support-sources-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  link,
  posted,
  prepared,
  scope,
  shadowOrg,
  starting,
  withdrawn,
} from "./opening-shadow-harness";

const BASE =
  "https://admin.example.test/api/admin/field-accounts/opening-shadow";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1219 opening shadow, its routes", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  let signedIn: FieldAccountCaller | null = null;
  let broken: string | null = null;

  const requests = staffRequests("caller-token", async (url, request) => {
    if (!signedIn) {
      throw new Error("Select a person first");
    }

    const who = signedIn;

    return await staffRpc(
      url,
      request,
      who.user,
      who.tenant,
      async (name, args) =>
        broken
          ? { data: null, error: { code: broken, message: "broken" } }
          : await callFieldAccounts(db, who, name, args),
    );
  });

  const signIn = (
    who: FieldAccountCaller,
    kind: "finance" | "development" = "finance",
  ) => {
    signedIn = who;
    broken = null;
    requests.select(fieldAccountCallerOf(who, kind));
  };

  const read = async (query: string) =>
    await GET(
      new NextRequest(`${BASE}?${query}`, { headers: requests.headers() }),
    );

  const send = (address: string, body: JsonObject) =>
    new NextRequest(address, {
      method: "POST",
      headers: { ...requests.headers(), "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const start = async (body: JsonObject, query = "") =>
    await POST(send(`${BASE}${query}`, body));

  const goOn = async (body: JsonObject, query = "") =>
    await CONTINUE(send(`${BASE}/continue${query}`, body));

  const answered = async (response: Response): Promise<JsonObject> => {
    expect(response.headers.get("cache-control")).toBe("private, no-store");

    const { requestId, ...body } = jsonObjectSchema.parse(
      await response.json(),
    );

    expect(requestId).toBeTypeOf(response.ok ? "undefined" : "string");

    return { status: response.status, ...body };
  };

  const saying = async (words: RegExp, response: Response) => {
    const { error, ...answer } = await answered(response);
    expect(error).toMatch(words);

    return answer;
  };

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("carries one comparison from the start to its result, and stores no answer in a cache", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      await posted(db, org, [{ amount: 900, fund: org.water }]);
      signIn(org.finance);
      const query = `legalEntityId=${org.entity}&currency=usd`;

      const before = await answered(await read(query));
      expect(before).toMatchObject({
        status: 200,
        opening: { manifestId: opening.manifestId },
        shadow: null,
      });

      const command = starting(org, opening);
      const { status, ...body } = await answered(await start(command));
      expect(status).toBe(200);
      const started = openingShadowStartedSchema.parse(body);
      expect(started).toEqual(body);
      expect(started).toMatchObject({ outcome: "applied", version: 1 });
      await expect(answered(await start(command))).resolves.toMatchObject({
        status: 200,
        outcome: "exact_replay",
        shadowId: started.shadowId,
      });

      const going = scope(org, { shadowId: started.shadowId });
      const working = await answered(await goOn(going));
      expect(working).toEqual({
        status: 200,
        outcome: "working",
        giftsDone: 1,
        giftsExpected: 1,
      });
      await expect(answered(await goOn(going))).resolves.toEqual({
        status: 200,
        outcome: "finished",
      });

      const { status: found, ...answer } = await answered(await read(query));
      expect(found).toBe(200);
      expect(openingShadowSchema.parse(answer)).toEqual(answer);
      expect(answer).toMatchObject({
        shadow: { id: started.shadowId, result: { outcome: "matches" } },
      });
      await expect(
        answered(await read(`${query}&after=${org.x}`)),
      ).resolves.toMatchObject({
        status: 200,
        shadow: { result: { accounts: [{ id: org.y }] } },
      });
    }));

  it("says that a comparison went out of date, as an answer and not as a failure", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      signIn(org.finance);

      const { status: begun, ...started } = await answered(
        await start(starting(org, opening)),
      );

      const { shadowId } = openingShadowStartedSchema.parse(started);
      expect(begun).toBe(200);
      await link(db, org, org.y, source("fund", org.loose));

      const { status, ...answer } = await answered(
        await goOn(scope(org, { shadowId })),
      );

      expect(status).toBe(200);
      expect(openingShadowProgressSchema.parse(answer)).toEqual(answer);
      expect(answer).toEqual({
        outcome: "out_of_date",
        causes: ["links_changed"],
      });
    }));

  it("refuses a start in plain words", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      signIn(org.finance);
      const commandId = randomUUID();
      await start(starting(org, opening, { commandId }));

      const cases: [JsonObject, number, string, RegExp][] = [
        [{}, 409, "stale", /changed.*compare again/u],
        [
          { commandId, expectedVersion: 1 },
          409,
          "semantic_conflict",
          /already used/u,
        ],
        [{ currency: "USD" }, 400, "invalid", /Reload the page/u],
        [
          { legalEntityId: randomUUID() },
          404,
          "not_permitted_or_not_found",
          /weren’t found/u,
        ],
      ];

      for (const [changes, status, code, words] of cases) {
        await expect(
          saying(words, await start({ ...starting(org, opening), ...changes })),
        ).resolves.toEqual({ status, code });
      }

      await posted(db, org, [{ amount: 500, fund: org.water }], {
        on: "2026-02-20",
        at: "2026-02-20T15:00:00Z",
      });

      await expect(
        saying(
          /no longer fits.*Your setup/u,
          await start(starting(org, opening, { expectedVersion: 1 })),
        ),
      ).resolves.toEqual({ status: 409, code: "blocked" });
      await withdrawn(db, org);
      await expect(
        answered(await start(starting(org, opening, { expectedVersion: 1 }))),
      ).resolves.toMatchObject({ status: 409, code: "stale" });
    }));

  it("answers an address or a request that it doesn't know like one that isn't there", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      signIn(org.finance);
      const query = `legalEntityId=${org.entity}&currency=usd`;
      const missing = { status: 404, code: "not_permitted_or_not_found" };

      for (const unknown of [
        "",
        `legalEntityId=${org.entity}`,
        `${query}&currency=usd`,
        `${query}&tenantId=${org.tenant}`,
        `${query}&after=last`,
        `legalEntityId=${randomUUID()}&currency=usd`,
      ]) {
        await expect(
          answered(await read(unknown)),
          unknown,
        ).resolves.toMatchObject(missing);
      }

      await expect(
        answered(await start(starting(org, opening), "?dryRun=true")),
      ).resolves.toMatchObject(missing);
      await expect(
        answered(
          await goOn(scope(org, { shadowId: randomUUID() }), "?force=true"),
        ),
      ).resolves.toMatchObject(missing);

      for (const [changes, status, code] of [
        [{ shadowId: randomUUID() }, 404, "not_permitted_or_not_found"],
        [{ shadowId: randomUUID(), currency: "" }, 400, "invalid"],
      ] as const) {
        await expect(
          answered(await goOn(scope(org, changes))),
        ).resolves.toMatchObject({ status, code });
      }
    }));

  it("says what is safe to do again when the database gives no answer", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      signIn(org.finance);
      const query = `legalEntityId=${org.entity}&currency=usd`;

      const unavailable = { status: 503, code: "unavailable" };

      for (const code of ["57014", "08006"]) {
        broken = code;
        await expect(
          saying(/couldn’t read the comparison/u, await read(query)),
        ).resolves.toEqual(unavailable);
        await expect(
          saying(
            /Try again: it won’t start twice/u,
            await start(starting(org, opening)),
          ),
        ).resolves.toEqual(unavailable);
        await expect(
          saying(
            /no gift is counted twice/u,
            await goOn(scope(org, { shadowId: randomUUID() })),
          ),
        ).resolves.toEqual(unavailable);
      }
    }));

  it("stops everyone without the right at the route, before any database call", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      const other = await staff(db, org, "development");
      await grantAllEntities(db, other);
      await role(db, null);
      const before = await storedRows(db, [org.tenant]);
      const sessions = scopedClient.mock.calls.length;

      const everything = async () => [
        (await read(`legalEntityId=${org.entity}&currency=usd`)).status,
        (await start(starting(org, opening))).status,
        (await goOn(scope(org, { shadowId: randomUUID() }))).status,
      ];

      signIn(other, "development");
      await expect(everything()).resolves.toEqual([403, 403, 403]);
      requests.select(null);
      await expect(everything()).resolves.toEqual([401, 401, 401]);
      expect(scopedClient).toHaveBeenCalledTimes(sessions);
      await expect(storedRows(db, [org.tenant])).resolves.toEqual(before);
    }));
});
