import type { UUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { createDomainWorld } from "../issue-2676/domain-world";
import type { Org } from "../issue-2676/domain-world";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import { made, nextTransaction } from "./agent-commands-harness";
import {
  LIVE_CONNECTION,
  auditsOf,
  connected,
  endOf,
  endedBy,
  givenEntities,
  signIn,
} from "./agent-consent-harness";
import { entityOf, refusedWith, request } from "./agent-proof-harness";
import { one } from "./nhi-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

const UNBIND =
  "UPDATE public.sites SET primary_domain = NULL WHERE tenant_id = $1 AND primary_domain = $2";

const domainId = z.custom<UUID>((value) => z.uuid().safeParse(value).success);

describe.skipIf(!ADMIN_URL)(
  "AL-2898 loss of a verified website address",
  () => {
    const domains = createDomainWorld(ADMIN_URL);
    const db = domains.s1;

    beforeAll(() => domains.connect());

    afterAll(() => domains.close());

    async function activateWebsite() {
      const org = await domains.seedReady("agent");

      const claim = await one(
        db,
        `SELECT id FROM public.site_domain_verification_attempts
          WHERE tenant_id = $1 AND site_id = $2 AND host = $3 AND attempt_status = 'claimed'`,
        [org.tenantId, org.siteId, org.host],
      );

      await expect(domains.activate(org)).resolves.toMatchObject({
        activate_domain: {
          bound_site_primary: true,
          domain: {
            state: "active",
            host: org.host,
            generation: org.generation,
            claim_attempt_id: claim.id,
            activation_proved_by: org.userId,
          },
        },
      });

      return org;
    }

    async function connectAgent(org: Org) {
      const tenant = domainId.parse(org.tenantId);
      const anna = await staff(db, { tenant }, "admin");

      const ben = {
        tenant,
        user: domainId.parse(org.userId),
        assignment: org.membershipId,
      };

      const world = {
        tenant,
        anna,
        ben,
        agent: await made(db, anna),
        north: await entityOf(db, tenant, "North"),
        website: {
          host: org.host,
          site: org.siteId,
          generation: String(org.generation),
        },
        person: await signIn(db, anna),
      };

      await givenEntities(db, world);
      const { request: id, tokens } = await connected(db, world);

      return { id, read: () => request(db, world, { digest: tokens.access }) };
    }

    it.each([
      [
        "the domain stops being active",
        [
          "UPDATE public.site_domains SET activation_proved_at = NULL, activation_proved_by = NULL WHERE tenant_id = $1 AND host = $2",
        ],
      ],
      ["the site loses its primary domain", [UNBIND]],
      [
        "the active domain is fenced",
        [
          "UPDATE public.site_domains SET fenced_at = now(), fenced_kind = 'loss', fenced_reason = 'Lapsed' WHERE tenant_id = $1 AND host = $2",
        ],
      ],
      [
        "the active domain is deleted before the site changes",
        [
          "DELETE FROM public.site_domain_proof_evidence WHERE tenant_id = $1 AND host = $2",
          "DELETE FROM public.site_domains WHERE tenant_id = $1 AND host = $2",
        ],
      ],
    ] as const)(
      "ends only the affected connection when %s",
      async (_, changes) => {
        const org = await activateWebsite();
        const other = await activateWebsite();
        await inTx(db, async () => {
          const lost = await connectAgent(org);
          const kept = await connectAgent(other);
          await expect(lost.read()).resolves.toMatchObject({
            ok: true,
            rows: [{ connection_id: lost.id, refusal: null }],
          });
          await nextTransaction(db);
          await db.query("SELECT private.hold_agent_work($1)", [org.tenantId]);
          const address = [org.tenantId, org.host];

          for (const sql of changes) {
            await expect(endOf(db, lost.id)).resolves.toEqual(LIVE_CONNECTION);
            await db.query(sql, address);
          }

          await expect(endOf(db, lost.id)).resolves.toEqual(
            endedBy("address_lost"),
          );
          await expect(lost.read()).resolves.toEqual(refusedWith("credential"));
          await nextTransaction(db);
          await db.query(UNBIND, address);
          await db.query("SET CONSTRAINTS ALL IMMEDIATE");
          await expect(
            auditsOf(db, org.tenantId, "agent_connection_ended"),
          ).resolves.toMatchObject([
            { details: { connection_id: lost.id, cause: "address_lost" } },
          ]);
          await expect(kept.read()).resolves.toMatchObject({
            ok: true,
            rows: [{ connection_id: kept.id, refusal: null }],
          });
        });
      },
    );
  },
);
