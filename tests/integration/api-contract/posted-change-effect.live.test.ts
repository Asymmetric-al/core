import { randomUUID } from "node:crypto";

import { createAuditLogger } from "@asym/lib/audit/logger";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

import { createImportedGiftsFixture } from "./imported-gifts-fixture";
import type { ImportedGiftsFixture } from "./imported-gifts-fixture";
import { claimsOfUser, describeLive } from "./live-stack";
import { mintToken } from "./tokens";
import {
  postedChangeEffectPOST,
  postedChangesPOST,
} from "../../../packages/api/src/admin/contribution-operations/posted-change-routes";
import { postedChangeEffectSchema } from "../../../packages/api/src/admin/contribution-operations/types";
import { runWithOperationResources } from "../../../packages/api/src/shared/with-operation";
import {
  readRow,
  readRowId,
  readText,
} from "../../unit/acceptance/issue-2681/postgres-result";
import type { Staff } from "../../unit/acceptance/issue-2681/wp8a-rest2a-harness";

import type { JsonObject } from "@asym/database/types";

const BASE = "http://posted-change-effect.invalid";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-admin-client-fixture");
});

describeLive(
  "AL-2671: staff read what the donor will see through the route and their own session",
  (stack) => {
    const realFetch = globalThis.fetch;
    let f: ImportedGiftsFixture;

    beforeAll(async () => {
      f = await createImportedGiftsFixture(stack);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", BASE);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "effect-anon-key");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
    }, 300_000);

    afterAll(async () => {
      vi.unstubAllEnvs();
      await f?.db.end();
    });

    async function send(
      handle: typeof postedChangeEffectPOST,
      who: Staff,
      body: JsonObject,
    ) {
      const token = mintToken(
        await claimsOfUser(f.db, who.user),
        stack.jwtSecret,
      );

      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          const url = new URL(request.url);

          if (url.origin !== BASE) {
            throw new Error(`unexpected request ${url.origin}`);
          }

          if (url.pathname === "/auth/v1/user") {
            return Response.json({
              id: who.user,
              aud: "authenticated",
              role: "authenticated",
              app_metadata: {},
              user_metadata: {},
            });
          }

          return await realFetch(
            new Request(
              `${stack.postgrestUrl}${url.pathname.slice("/rest/v1".length)}${url.search}`,
              request,
            ),
          );
        },
      );

      try {
        return await runWithOperationResources(
          {
            createAuditLogger,
            getAdminClient: () => ({
              client: null,
              error: "this route uses the session only",
            }),
          },
          () =>
            handle(
              new NextRequest(
                "http://localhost/api/admin/contribution-operations/posted-changes/preview",
                {
                  method: "POST",
                  headers: {
                    authorization: `Bearer ${token}`,
                    "content-type": "application/json",
                    "x-asym-tenant": who.tenant,
                    "x-asym-role-class": "staff",
                  },
                  body: JSON.stringify(body),
                },
              ),
            ),
        );
      } finally {
        vi.unstubAllGlobals();
      }
    }

    async function effect(who: Staff, body: JsonObject) {
      const response = await send(postedChangeEffectPOST, who, body);
      const answer: unknown = await response.json();
      expect(response.status, JSON.stringify(answer)).toBe(200);

      return postedChangeEffectSchema.parse(answer);
    }

    const revisionOf = async (giftId: string) =>
      await f.kit.revision(f.A.tenant, giftId);

    test("the person who applies a correction reads the change that is then recorded", async () => {
      const giftId = f.gift.plain;
      const proposal = { fundId: f.workerFund };
      const question = { giftId, action: "fund_correction", proposal };

      const before = await effect(f.admin, {
        ...question,
        revision: await revisionOf(giftId),
      });

      expect(before).toMatchObject({
        action: "fund_correction",
        shown: { to: { label: "Grace Ndlovu" } },
      });

      const command = {
        ...question,
        revision: await revisionOf(giftId),
        key: randomUUID(),
        execute: true,
        reason: "Given for the worker",
        confirmed: true,
      };

      const refusals = [
        [
          command,
          400,
          "Reload this page to see what the donor will see, then confirm again.",
        ],
        [
          { ...command, reviewedVersion: "of another sentence" },
          409,
          "What the donor will see has changed. Read it again, then confirm.",
        ],
      ] as const;

      for (const [body, status, message] of refusals) {
        const refused = await send(postedChangesPOST, f.admin, body);
        expect(refused.status).toBe(status);
        expect(readRow(await refused.json()).error).toBe(message);
        await expect(revisionOf(giftId)).resolves.toBe(command.revision);
      }

      const applied = await send(postedChangesPOST, f.admin, {
        ...command,
        reviewedVersion: before.version,
      });

      expect(applied.status, await applied.clone().text()).toBe(200);

      const after = await effect(f.admin, {
        giftId,
        action: "fund_correction",
        proposal: { fundId: f.A.fund },
        revision: await revisionOf(giftId),
      });

      if (
        before.action !== "fund_correction" ||
        after.action !== "fund_correction"
      ) {
        throw new Error("Expected the effect of a fund correction");
      }

      expect(after.shown.from).toEqual(before.shown.to);
      expect(after.shown.to).toEqual(before.shown.from);
    });

    test("the person who requests and the person who decides read the same change", async () => {
      const giftId = f.gift.waiting;
      const revision = await revisionOf(giftId);

      const { rows } = await f.db.query(
        "select id from public.contribution_correction_requests where posted_gift_id=$1",
        [giftId],
      );

      const requested = await effect(f.finance, {
        giftId,
        revision,
        action: "amount_correction",
        proposal: { amountCents: 6500 },
      });

      const decided = await effect(f.admin, {
        giftId,
        revision,
        requestId: readRowId(rows[0]),
      });

      expect(decided).toEqual(requested);
      expect(decided).toMatchObject({
        action: "amount_correction",
        amount: { from: 7000, to: 6500 },
      });
    });

    test("another organization's staff get the answer for a gift that does not exist", async () => {
      const ask = async (giftId: string) => {
        const response = await send(postedChangeEffectPOST, f.adminB, {
          giftId,
          revision: 0,
          action: "amount_correction",
          proposal: { amountCents: 100 },
        });

        return {
          status: response.status,
          error: readText(readRow(await response.json()).error),
        };
      };

      const theirs = await ask(f.gift.lowered);

      expect(theirs.status).toBe(404);
      await expect(ask(randomUUID())).resolves.toEqual(theirs);
    });

    test("an outdated question is refused", async () => {
      const giftId = f.gift.lowered;

      const response = await send(postedChangeEffectPOST, f.admin, {
        giftId,
        revision: (await revisionOf(giftId)) + 1,
        action: "amount_correction",
        proposal: { amountCents: 100 },
      });

      expect(response.status).toBe(409);
    });
  },
);
