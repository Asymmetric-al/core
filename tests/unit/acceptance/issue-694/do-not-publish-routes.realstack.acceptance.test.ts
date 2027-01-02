import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { createGivingConfigHandler } from "../../../../packages/api/src/donate/guest/config-handler";
import type { GivingConfigCommand } from "../../../../packages/api/src/donate/guest/config-handler";
import { createGuestIntakeHandler } from "../../../../packages/api/src/donate/guest/intake-handler";
import { createRecurringIntakeHandler } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";
import type {
  RecurringCommand,
  RecurringRpcArgs,
} from "../../../../packages/api/src/donate/guest/recurring-intake-handler";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  endClean,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { newGiftKit } from "./new-gift-harness";
import type { World } from "./new-gift-harness";

const CORE = "give.asymmetric.al";

const CENTS = 2500;

type Line = { fundId: string } | { missionaryId: string };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "the checkout routes for a worker marked do not publish (AL-694)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = newGiftKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    const routes = (w: World, today: string) => {
      const asked: string[] = [];
      const toStripe = vi.fn((_call: string) => null);

      const rpc = async (
        fn: GivingConfigCommand | RecurringCommand,
        args: RecurringRpcArgs,
        _signal?: AbortSignal,
      ) => {
        asked.push(JSON.stringify([fn, args.p_step ?? null]));
        const values = Object.entries(args);
        const named = values.map(([name], i) => `${name} => $${i + 1}`);

        await role(db, null);
        await db.query("select set_config('app.current_tenant_id','',true)");
        await role(
          db,
          fn === "checkout_giving_config" ? "anon" : "service_role",
        );

        const answer = await attempt(
          db,
          fn === "checkout_giving_config"
            ? `select coalesce(jsonb_agg(to_jsonb(c)),'[]') as r from public.checkout_giving_config(${named.join(",")}) as c`
            : `select public.${fn}(${named.join(",")}) as r`,
          values.map(([, value]) =>
            value instanceof Object ? JSON.stringify(value) : value,
          ),
        );

        await role(db, null);

        return answer.ok
          ? { data: readRow(answer.rows[0]).r, error: null }
          : {
              data: null,
              error: { code: answer.code, message: answer.message ?? "" },
            };
      };

      const shared = {
        enabled: () => true,
        challengeSecret: () => "1x0000000000000000000000000000000AA",
        verifyChallenge: async () => ({ ok: true as const }),
        rpc: () => rpc,
        resolveActor: async () => kit.actorOf(w),
      };

      const config = createGivingConfigHandler({
        ...shared,
        publishableKey: () => "pk_test_al694",
      });

      const once = createGuestIntakeHandler({
        ...shared,
        sendFirst: async () => toStripe("create payment"),
        clientSecret: async () => toStripe("read payment"),
        readPayment: () => {
          toStripe("read payment");
          throw new Error("no provider in this test");
        },
      });

      const monthly = createRecurringIntakeHandler({
        ...shared,
        dispatch: {
          sendOperation: async () => toStripe("create subscription"),
        },
        invoices: {
          retrieveInvoiceClientSecret: async () => toStripe("read invoice"),
        },
      });

      const post = async (
        handler: (request: Request) => Promise<Response>,
        host: string,
        payload: JsonObject,
      ) => {
        asked.length = 0;
        toStripe.mockClear();

        const answer = await kit.undone(() =>
          handler(
            new Request(`https://${host}/api`, {
              method: "POST",
              headers: { host, "x-forwarded-for": "198.51.100.4" },
              body: JSON.stringify(payload),
            }),
          ),
        );

        return {
          status: answer.status,
          headers: Object.fromEntries(answer.headers),
          body: await answer.text(),
          asked: [...asked],
          stripe: toStripe.mock.calls.length,
        };
      };

      return async (line: Line) => {
        const gift = {
          key: "one key",
          lines: [{ ...line, amountCents: CENTS }],
          coverFees: false,
          paymentMethod: "card",
          isAnonymous: false,
          contact: { email: w.giver.email },
          challengeToken: "token",
        };

        const guest = { mode: "guest", surface: "website" };
        const signedIn = { mode: "signed_in", surface: "donor_account" };
        const terms = { cadence: "monthly", anchorDate: today };
        const { site } = w.hosts;

        return {
          "guest page": await post(config, site, { targets: [line] }),
          "signed-in page": await post(config, CORE, {
            targets: [line],
            surface: "donor_account",
          }),
          "guest gift": await post(once, site, { ...gift, ...guest }),
          "signed-in gift": await post(once, CORE, { ...gift, ...signedIn }),
          "guest monthly": await post(monthly, site, {
            ...gift,
            ...guest,
            ...terms,
          }),
          "signed-in monthly": await post(monthly, CORE, {
            ...gift,
            ...signedIn,
            ...terms,
          }),
        };
      };
    };

    const setup = async () => {
      const w = await kit.world();

      const [clock] = await kit.rows(
        "select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as day",
      );

      return { w, ask: routes(w, readText(readRow(clock).day)) };
    };

    const NOT_FOUND = [400, '{"error":"target_not_found"}'];

    const UNAVAILABLE = [503, '{"error":"giving_unavailable"}'];

    it("answer it as a worker who does not exist, byte for byte and with the same questions, and call Stripe for neither", () =>
      inTx(db, async () => {
        const { w, ask } = await setup();
        const { missionary } = await kit.workerOf(w.A, { hidden: true });
        const stranger = await ask({ missionaryId: randomUUID() });
        const marked = await ask({ missionaryId: missionary });
        expect(marked).toEqual(stranger);

        expect(
          Object.values(marked).map(({ status, body }) => [status, body]),
        ).toEqual([
          UNAVAILABLE,
          UNAVAILABLE,
          NOT_FOUND,
          NOT_FOUND,
          NOT_FOUND,
          UNAVAILABLE,
        ]);
        expect(Object.values(marked).map(({ stripe }) => stripe)).toEqual([
          0, 0, 0, 0, 0, 0,
        ]);
      }));

    it("answer that worker's fund as a fund that does not exist", () =>
      inTx(db, async () => {
        const { w, ask } = await setup();
        const target = await kit.fundOfWorker(w.A, { hidden: true });
        const stranger = await ask({ fundId: randomUUID() });
        const [fundId] = Object.values(target);
        await expect(ask({ fundId: readText(fundId) })).resolves.toEqual(
          stranger,
        );
      }));

    it("open the page and go on to Stripe for a worker without the mark, a restricted one too", () =>
      inTx(db, async () => {
        const { w, ask } = await setup();
        const { missionary } = await kit.workerOf(w.A, { level: "restricted" });
        const open = await ask({ missionaryId: missionary });
        expect(open["guest page"].status).toBe(200);
        expect(open["signed-in page"].status).toBe(200);
        expect(
          Object.values(open)
            .slice(2)
            .map(({ stripe }) => stripe),
        ).toEqual([1, 1, 1, 1]);
      }));
  },
);
