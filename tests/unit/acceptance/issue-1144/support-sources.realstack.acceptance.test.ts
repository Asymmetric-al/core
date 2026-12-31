import { filesFrom } from "../issue-1133/field-files";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  GET,
  POST,
} from "../../../../packages/api/src/field-accounts/support-sources";
import {
  supportSourcesAnswerSchema,
  supportSourcesSavedSchema,
} from "../../../../packages/api/src/field-accounts/support-source-answer";
import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
  provisionedTenant,
} from "../issue-1041/accounting-doorway-harness";
import {
  addFund,
  addMissionary,
  setFundOpen,
} from "../issue-1055/fund-mapping-harness";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import {
  auditsOf,
  catalogOf,
  withTwoSessions,
} from "../issue-1133/support-assignment-harness";
import { caller as signedUp } from "../issue-2681/eve-human-commands-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  inTx,
  launch,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  TABLE,
  assignmentFor,
  committed,
  linkAt,
  linksOf,
  setDirectly,
  setting,
  settingArguments,
  source,
} from "./support-sources-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const ANY_TIME: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u);

const MIGRATIONS = path.resolve(
  import.meta.dirname,
  "../../../../supabase/migrations",
);

const MIGRATION = "20270357365582_al1144_support_sources.sql";

const SEARCH_MIGRATION =
  "20270357366585_al2671_support_source_search_without_accents.sql";

const insideOneTransaction = (file: string) =>
  readFileSync(path.join(MIGRATIONS, file), "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1144: which missionaries and funds feed a support assignment, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let signedIn: FieldAccountCaller | null = null;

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
        async (name, args) => await callFieldAccounts(db, who, name, args),
      );
    });

    const signIn = (
      who: FieldAccountCaller,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      requests.select(fieldAccountCallerOf(who, kind));
    };

    const URL =
      "https://admin.example.test/api/admin/field-accounts/support-sources";

    const read = async (query: Record<string, string>) =>
      await GET(
        new NextRequest(`${URL}?${new URLSearchParams(query)}`, {
          headers: requests.headers(),
        }),
      );

    const send = async (body: JsonObject) =>
      await POST(
        new NextRequest(URL, {
          method: "POST",
          headers: {
            ...requests.headers(),
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );

    const listOf = async (who: FieldAccountCaller, input: JsonObject) => {
      const result = await fieldAccountsFor(db, who).service.listSupportSources(
        input,
      );

      if (result.outcome !== "found") {
        throw new Error(result.outcome);
      }

      return result.page;
    };

    const world = async () => {
      const org = await oneEntityTenant(db);

      return {
        ...org,
        missionary: await addMissionary(db, org, "Ana Field"),
        fund: await addFund(db, org, "Water project"),
        first: await assignmentFor(db, org, "East field"),
        second: await assignmentFor(db, org, "West field", false),
      };
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("links missionaries and funds in one save, and reaches back to the start for each", async () => {
      await inTx(db, async () => {
        const org = await world();
        const { service, calls } = fieldAccountsFor(db, org.finance);

        await expect(
          service.setSupportSources(
            setting(org.entity, org.first, [
              source("missionary", org.missionary),
              source("fund", org.fund),
            ]),
          ),
        ).resolves.toEqual({
          outcome: "applied",
          legalEntityId: org.entity,
          supportAssignmentId: org.first,
          changed: 2,
        });
        expect(calls).toEqual(["set_field_support_source"]);

        const links = await linksOf(db, org.tenant);
        expect(links).toHaveLength(2);
        expect(links).toEqual(
          expect.arrayContaining([
            {
              kind: "missionary",
              id: org.missionary,
              version: 1,
              counts_for: org.first,
              from_the_start: true,
              from_the_save: false,
            },
            {
              kind: "fund",
              id: org.fund,
              version: 1,
              counts_for: org.first,
              from_the_start: true,
              from_the_save: false,
            },
          ]),
        );
        await expect(
          linkAt(
            db,
            org.tenant,
            source("fund", org.fund),
            "1970-01-01T00:00:00Z",
          ),
        ).resolves.toBe(org.first);
      });
    });

    it("starts a changed link when it is saved, so what came before stays where it was", async () => {
      await inTx(db, async () => {
        const org = await world();
        const { service } = fieldAccountsFor(db, org.finance);
        const fund = source("fund", org.fund);
        await service.setSupportSources(setting(org.entity, org.first, [fund]));
        await role(db, null);

        const before = String(
          readRow(
            (await db.query("SELECT clock_timestamp()::text AS at")).rows[0],
          ).at,
        );

        for (const [version, to] of [
          [1, org.second],
          [2, null],
          [3, org.first],
        ] as const) {
          await expect(
            service.setSupportSources(
              setting(org.entity, to, [source("fund", org.fund, version)]),
            ),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(linkAt(db, org.tenant, fund, "infinity")).resolves.toBe(
            to,
          );
        }

        await expect(linkAt(db, org.tenant, fund, before)).resolves.toBe(
          org.first,
        );
        await expect(linksOf(db, org.tenant)).resolves.toMatchObject([
          { version: 1, from_the_start: true, from_the_save: false },
          { version: 2, from_the_start: false, from_the_save: true },
          { version: 3, from_the_start: false, from_the_save: true },
          { version: 4, from_the_start: false, from_the_save: true },
        ]);
      });
    });

    it("counts the exact target, never the missionary a fund names", async () => {
      await inTx(db, async () => {
        const org = await world();
        const own = await addFund(db, org, "Ana's travel", org.missionary);
        const { service } = fieldAccountsFor(db, org.finance);
        await service.setSupportSources(
          setting(org.entity, org.first, [
            source("missionary", org.missionary),
          ]),
        );
        await expect(
          linkAt(db, org.tenant, source("fund", own), "infinity"),
        ).resolves.toBeUndefined();

        const { sources } = await listOf(org.finance, {
          legalEntityId: org.entity,
          list: "uncounted",
        });

        expect(sources.map(({ id }) => id)).toEqual([own, org.fund]);
        expect(sources[0]).toMatchObject({
          name: "Ana's travel",
          missionaryName: "Ana Field",
        });

        const all = await listOf(org.finance, {
          legalEntityId: org.entity,
          list: "all",
        });

        expect(all.sources[0]).toEqual({
          kind: "missionary",
          id: org.missionary,
          name: "Ana Field",
          isOpen: true,
          missionaryName: null,
          version: 1,
          countsFor: { supportAssignmentId: org.first, label: "East field" },
          funds: [
            {
              id: own,
              name: "Ana's travel",
              isOpen: true,
              version: 0,
              countsFor: null,
            },
          ],
        });
      });
    });

    it("lists what feeds one assignment, and what feeds none, also after a link was taken away", async () => {
      await inTx(db, async () => {
        const org = await world();
        const { service } = fieldAccountsFor(db, org.finance);
        const entity = { legalEntityId: org.entity };

        const here = {
          ...entity,
          list: "assignment",
          supportAssignmentId: org.first,
        };

        await expect(
          listOf(org.finance, { ...entity, list: "uncounted" }),
        ).resolves.toEqual({
          sources: [
            expect.objectContaining({ id: org.missionary, version: 0 }),
            expect.objectContaining({ id: org.fund, version: 0 }),
          ],
          hasMore: false,
          observedAt: ANY_TIME,
        });
        await service.setSupportSources(
          setting(org.entity, org.first, [source("fund", org.fund)]),
        );
        await setFundOpen(db, org.fund, false);
        await expect(listOf(org.finance, here)).resolves.toMatchObject({
          sources: [{ id: org.fund, isOpen: false, version: 1 }],
        });
        await service.setSupportSources(
          setting(org.entity, null, [source("fund", org.fund, 1)]),
        );
        await expect(listOf(org.finance, here)).resolves.toMatchObject({
          sources: [],
        });
        await expect(
          listOf(org.finance, { ...entity, list: "uncounted" }),
        ).resolves.toMatchObject({
          sources: [
            { id: org.missionary },
            { id: org.fund, version: 2, countsFor: null },
          ],
        });
      });
    });

    it("still lists a stopped fund that names a missionary under what counts nowhere", async () => {
      await inTx(db, async () => {
        const org = await world();
        const own = await addFund(db, org, "Ana's travel", org.missionary);
        const { service } = fieldAccountsFor(db, org.finance);

        for (const [version, to] of [
          [0, org.first],
          [1, null],
        ] as const) {
          await service.setSupportSources(
            setting(org.entity, to, [source("fund", own, version)]),
          );
        }

        const { sources } = await listOf(org.finance, {
          legalEntityId: org.entity,
          list: "uncounted",
        });

        expect(sources.map(({ id, version }) => [id, version])).toEqual([
          [org.missionary, 0],
          [own, 2],
          [org.fund, 0],
        ]);
      });
    });

    it("lists an archived missionary only while gifts to them count somewhere", async () => {
      await inTx(db, async () => {
        const org = await world();
        const { service } = fieldAccountsFor(db, org.finance);
        const linked = await addMissionary(db, org, "Linked Person");
        await service.setSupportSources(
          setting(org.entity, org.first, [source("missionary", linked)]),
        );
        await role(db, null);
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          `UPDATE public.parties SET import_archived_at = now()
            WHERE id IN (SELECT party_id FROM public.missionaries WHERE id = ANY ($1))`,
          [[org.missionary, linked]],
        );
        await db.query("SET LOCAL session_replication_role = origin");

        const idsIn = async (list: string) => {
          const { sources } = await listOf(org.finance, {
            legalEntityId: org.entity,
            list,
          });

          return sources.map(({ id, isOpen }) => [id, isOpen]);
        };

        await expect(idsIn("all")).resolves.toEqual([
          [linked, false],
          [org.fund, true],
        ]);
        await expect(idsIn("uncounted")).resolves.toEqual([[org.fund, true]]);
      });
    });

    it("starts a later link after the one before it, also when the clock went back", async () => {
      await inTx(db, async () => {
        const org = await world();
        const { service } = fieldAccountsFor(db, org.finance);
        const fund = source("fund", org.fund);
        await service.setSupportSources(setting(org.entity, org.first, [fund]));
        await role(db, null);
        await db.query(
          `INSERT INTO private.field_support_sources
             (tenant_id, legal_entity_id, target_kind, fund_id, version, support_assignment_id,
              effective_from, recorded_at, recorded_by, recorded_by_assignment_id, command_id, command_line)
           VALUES ($1, $2, 'fund', $3, 2, $4, now() + interval '1 hour', now() + interval '1 hour',
                   $5, $6, gen_random_uuid(), 1)`,
          [
            org.tenant,
            org.entity,
            org.fund,
            org.second,
            org.finance.user,
            org.finance.assignment,
          ],
        );
        await expect(
          service.setSupportSources(
            setting(org.entity, null, [source("fund", org.fund, 2)]),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });
        await role(db, null);

        const { rows } = await db.query(
          `SELECT version::int AS version,
                  effective_from > lag(effective_from) OVER (ORDER BY version) AS later
             FROM private.field_support_sources WHERE fund_id = $1 ORDER BY version`,
          [org.fund],
        );

        expect(rows).toEqual([
          { version: 1, later: null },
          { version: 2, later: true },
          { version: 3, later: true },
        ]);
      });
    });

    it("keeps an imported missionary who was linked when the import is undone", async () => {
      await inTx(db, async () => {
        const org = await world();
        const unused = await addMissionary(db, org, "Unused Person");
        const batch = randomUUID();
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          `INSERT INTO private.import_batches
             (tenant_id, id, source, request_id, object_key, created_by, actor_id, assignment_id,
              state, phase, attempt, lease_until, committed_at)
           VALUES ($1::uuid, $2::uuid, 'legacy', $3, $1::uuid::text || '/' || $2::uuid::text || '/input.ndjson',
                   $4, $4, $5, 'reversing', 'reverse', 1, now() + interval '1 hour', now())`,
          [
            org.tenant,
            batch,
            randomUUID(),
            org.finance.user,
            org.finance.assignment,
          ],
        );
        await db.query("SET LOCAL session_replication_role = origin");

        for (const [index, person] of [org.missionary, unused].entries()) {
          await db.query(
            `INSERT INTO private.import_bindings
               (tenant_id, source, external_id, kind, row_hash, batch_id, row_no, target_id, party_id)
             SELECT $1, 'legacy', 'w' || $3::int, 'worker', repeat('a', 64), $2, $3::int, m.id, m.party_id
               FROM public.missionaries AS m WHERE m.id = $4`,
            [org.tenant, batch, index + 1, person],
          );
        }

        const { service } = fieldAccountsFor(db, org.finance);
        const person = source("missionary", org.missionary);
        await expect(
          service.setSupportSources(setting(org.entity, org.first, [person])),
        ).resolves.toMatchObject({ outcome: "applied" });
        await role(db, null);

        const undone: unknown[] = [];

        for (const row of [1, 2]) {
          await db.query("SET LOCAL ROLE tenant_guard");
          await db.query("SELECT tenant_guard.enter($1)", [org.tenant]);

          const { rows } = await db.query(
            "SELECT tenant_guard.archive_import_person($1, $2, $3) ->> 'result' AS result",
            [org.tenant, batch, row],
          );

          undone.push(readRow(rows[0]).result);
          await role(db, null);
        }

        expect(undone).toEqual(["skipped", "archived"]);
        await service.setSupportSources(
          setting(org.entity, null, [source("missionary", org.missionary, 1)]),
        );
        await expect(
          listOf(org.finance, { legalEntityId: org.entity, list: "uncounted" }),
        ).resolves.toMatchObject({
          sources: [{ id: org.missionary, isOpen: true }, { id: org.fund }],
        });
      });
    });

    it("never offers or takes the reserved fee-cover fund", async () => {
      await inTx(db, async () => {
        const org = await provisionedTenant(db);
        const first = await assignmentFor(db, org, "East field");
        await role(db, null);

        const reserved = String(
          readRow(
            (
              await db.query(
                "SELECT id FROM public.funds WHERE tenant_id = $1 AND is_reserved_fee_cover",
                [org.tenant],
              )
            ).rows[0],
          ).id,
        );

        const { sources } = await listOf(org.finance, {
          legalEntityId: org.entity,
          list: "all",
        });

        expect(sources.length).toBeGreaterThan(0);
        expect(sources.map(({ id }) => id)).not.toContain(reserved);

        const { service } = fieldAccountsFor(db, org.finance);
        await expect(
          service.setSupportSources(
            setting(org.entity, first, [source("fund", reserved)]),
          ),
        ).resolves.toEqual(NOT_FOUND);
        await expect(
          service.listSupportSources({
            legalEntityId: org.entity,
            list: "all",
            afterKind: "fund",
            afterId: reserved,
          }),
        ).resolves.toEqual(NOT_FOUND);
        await role(db, null);

        for (const claimed of [true, false]) {
          await db.query("SAVEPOINT direct");
          await expect(
            db.query(
              `INSERT INTO private.field_support_sources
                 (tenant_id, legal_entity_id, target_kind, fund_id, fund_is_fee_cover, version, support_assignment_id,
                  effective_from, recorded_at, recorded_by, recorded_by_assignment_id, command_id, command_line)
               VALUES ($1, $2, 'fund', $3, $4, 1, $5, '-infinity', now(), $6, $7, gen_random_uuid(), 1)`,
              [
                org.tenant,
                org.entity,
                reserved,
                claimed,
                first,
                org.finance.user,
                org.finance.assignment,
              ],
            ),
          ).rejects.toMatchObject({
            constraint: claimed
              ? "field_support_sources_fee_cover_check"
              : "field_support_sources_fund_fk",
          });
          await db.query("ROLLBACK TO SAVEPOINT direct");
        }
      });
    });

    it("answers the same command again with what it did, and refuses it for anything else", async () => {
      await inTx(db, async () => {
        const org = await world();
        const { service } = fieldAccountsFor(db, org.finance);
        const other = await staff(db, org, "admin");
        await grantAllEntities(db, other);

        const command = setting(org.entity, org.first, [
          source("missionary", org.missionary),
          source("fund", org.fund),
        ]);

        const applied = await service.setSupportSources(command);
        expect(applied).toMatchObject({ outcome: "applied" });
        const again = { ...command, sources: command.sources.toReversed() };
        await expect(service.setSupportSources(again)).resolves.toEqual({
          ...applied,
          outcome: "exact_replay",
        });

        const reused = {
          outcome: "semantic_conflict",
          reason: "command_reused",
        };

        for (const changed of [
          { supportAssignmentId: org.second },
          { supportAssignmentId: null },
          { sources: [source("fund", org.fund)] },
          { sources: [source("fund", org.fund, 1)] },
        ]) {
          await expect(
            service.setSupportSources({ ...command, ...changed }),
            JSON.stringify(changed),
          ).resolves.toEqual(reused);
        }

        await expect(
          fieldAccountsFor(db, other).service.setSupportSources(command),
        ).resolves.toEqual(reused);
        await expect(linksOf(db, org.tenant)).resolves.toHaveLength(2);
      });
    });

    it("answers stale for a version that is no longer the newest, and saves none of the others", async () => {
      await inTx(db, async () => {
        const org = await world();
        const { service } = fieldAccountsFor(db, org.finance);
        await service.setSupportSources(
          setting(org.entity, org.first, [source("fund", org.fund)]),
        );

        for (const version of [0, 2]) {
          await expect(
            service.setSupportSources(
              setting(org.entity, org.second, [
                source("missionary", org.missionary),
                source("fund", org.fund, version),
              ]),
            ),
          ).resolves.toEqual({ outcome: "stale" });
        }

        await expect(linksOf(db, org.tenant)).resolves.toHaveLength(1);
      });
    });

    it("saves nothing that changes nothing", async () => {
      await inTx(db, async () => {
        const org = await world();
        const { service } = fieldAccountsFor(db, org.finance);

        const unchanged = {
          outcome: "semantic_conflict",
          reason: "nothing_changed",
        };

        await expect(
          service.setSupportSources(
            setting(org.entity, null, [source("fund", org.fund)]),
          ),
        ).resolves.toEqual(unchanged);
        await service.setSupportSources(
          setting(org.entity, org.first, [source("fund", org.fund)]),
        );
        await expect(
          service.setSupportSources(
            setting(org.entity, org.first, [source("fund", org.fund, 1)]),
          ),
        ).resolves.toEqual(unchanged);
        await expect(linksOf(db, org.tenant)).resolves.toHaveLength(1);
      });
    });

    it("answers every foreign, unknown, withheld or malformed identity alike, with no effect", async () => {
      await inTx(db, async () => {
        const org = await world();
        const { A } = await seedTwoTenants(db);
        const foreign = { ...A, finance: await staff(db, A, "finance") };
        await grantAllEntities(db, foreign.finance);
        const withheld = await addEntity(db, org.tenant);
        const beside = { tenant: org.tenant, entity: withheld };
        const boss = await staff(db, org, "admin");
        await grantAllEntities(db, boss);

        const theirs = {
          assignment: await assignmentFor(db, foreign, "Their field"),
          fund: await addFund(db, foreign),
          missionary: await addMissionary(db, foreign, "Their person"),
        };

        const hidden = {
          assignment: await assignmentFor(
            db,
            { ...beside, finance: boss },
            "Hidden field",
          ),
          fund: await addFund(db, beside),
          missionary: await addMissionary(db, beside, "Hidden person"),
        };

        await addFund(db, beside, "Hidden fund of Ana", org.missionary);

        const { service } = fieldAccountsFor(db, org.finance);
        const tenants = [org.tenant, foreign.tenant];
        await service.listSupportSources({
          legalEntityId: org.entity,
          list: "all",
        });
        const before = await storedRows(db, tenants);
        const mine = source("fund", org.fund);

        for (const changes of [
          { legalEntityId: foreign.entity },
          { legalEntityId: withheld },
          { legalEntityId: randomUUID() },
          { legalEntityId: null },
          { supportAssignmentId: theirs.assignment },
          { supportAssignmentId: hidden.assignment },
          { supportAssignmentId: randomUUID() },
          { supportAssignmentId: "' OR 1=1 --" },
          { sources: [mine, source("fund", theirs.fund)] },
          { sources: [mine, source("fund", hidden.fund)] },
          { sources: [mine, source("fund", randomUUID())] },
          { sources: [source("fund", org.missionary)] },
          { sources: [source("missionary", theirs.missionary)] },
          { sources: [source("missionary", hidden.missionary)] },
          { sources: [source("missionary", org.fund)] },
          { tenantId: foreign.tenant },
        ]) {
          await expect(
            service.setSupportSources({
              ...setting(org.entity, org.first, [mine]),
              ...changes,
            }),
            JSON.stringify(changes),
          ).resolves.toEqual(NOT_FOUND);
        }

        for (const asked of [
          { legalEntityId: foreign.entity, list: "all" },
          { legalEntityId: withheld, list: "all" },
          {
            legalEntityId: org.entity,
            list: "assignment",
            supportAssignmentId: theirs.assignment,
          },
          {
            legalEntityId: org.entity,
            list: "assignment",
            supportAssignmentId: hidden.assignment,
          },
          { legalEntityId: org.entity, list: "assignment" },
          { legalEntityId: org.entity, list: "every" },
          {
            legalEntityId: org.entity,
            list: "all",
            afterKind: "fund",
            afterId: theirs.fund,
          },
          {
            legalEntityId: org.entity,
            list: "all",
            afterKind: "missionary",
            afterId: hidden.missionary,
          },
          { legalEntityId: org.entity, list: "all", afterId: org.fund },
          { tenantId: foreign.tenant, list: "all" },
          null,
        ]) {
          await expect(
            service.listSupportSources(asked),
            JSON.stringify(asked),
          ).resolves.toEqual(NOT_FOUND);
        }

        for (const list of ["all", "uncounted"]) {
          const { sources } = await listOf(org.finance, {
            legalEntityId: org.entity,
            list,
          });

          expect(
            sources.map(({ id, funds }) => [id, funds]),
            list,
          ).toEqual([
            [org.missionary, []],
            [org.fund, []],
          ]);
        }

        const crossed = fieldAccountsFor(db, org.finance, {
          tenantId: foreign.tenant,
        }).service;

        await expect(
          crossed.setSupportSources(
            setting(foreign.entity, theirs.assignment, [
              source("fund", theirs.fund),
            ]),
          ),
        ).resolves.toEqual(NOT_FOUND);
        await expect(storedRows(db, tenants)).resolves.toEqual(before);
      });
    });

    it("cannot store a link across legal entities, a second one for a version, or a late one that reaches back", async () => {
      await inTx(db, async () => {
        const org = await world();

        const beside = {
          tenant: org.tenant,
          entity: await addEntity(db, org.tenant),
        };

        const elsewhere = await addFund(db, beside);
        await fieldAccountsFor(db, org.finance).service.setSupportSources(
          setting(org.entity, org.first, [source("fund", org.fund)]),
        );
        await role(db, null);

        for (const [entity, fund, version, to, start, constraint] of [
          [
            org.entity,
            elsewhere,
            1,
            org.first,
            "-infinity",
            "field_support_sources_fund_fk",
          ],
          [
            beside.entity,
            elsewhere,
            1,
            org.first,
            "-infinity",
            "field_support_sources_support_assignment_fk",
          ],
          [
            org.entity,
            org.fund,
            1,
            org.second,
            "-infinity",
            "field_support_sources_fund_version_key",
          ],
          [
            org.entity,
            org.fund,
            2,
            org.second,
            "-infinity",
            "field_support_sources_start_check",
          ],
        ] as const) {
          await db.query("SAVEPOINT direct");
          await expect(
            db.query(
              `INSERT INTO private.field_support_sources
                 (tenant_id, legal_entity_id, target_kind, fund_id, version, support_assignment_id,
                  effective_from, recorded_at, recorded_by, recorded_by_assignment_id, command_id, command_line)
               VALUES ($1, $2, 'fund', $3, $4, $5, $6, now(), $7, $8, gen_random_uuid(), 1)`,
              [
                org.tenant,
                entity,
                fund,
                version,
                to,
                start,
                org.finance.user,
                org.finance.assignment,
              ],
            ),
            constraint,
          ).rejects.toMatchObject({ constraint });
          await db.query("ROLLBACK TO SAVEPOINT direct");
        }
      });
    });

    it("names a protected missionary, and a fund of theirs, only by the public name, and finds neither by the real one", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);

        const known = await addMissionary(db, org, "Real Person", {
          level: "high_risk",
          alias: "Friend of Tirana",
        });

        const nameless = await addMissionary(db, org, "Hidden Person", {
          level: "restricted",
          alias: "Soon gone",
        });

        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          `UPDATE public.parties SET public_alias = NULL
            WHERE id = (SELECT party_id FROM public.missionaries WHERE id = $1)`,
          [nameless],
        );
        await db.query("SET LOCAL session_replication_role = origin");

        await addFund(db, org, "Real Person travel", known);
        await addFund(db, org, "Hidden Person travel", nameless);
        const all = { legalEntityId: org.entity, list: "all" };
        const listed = await listOf(org.finance, all);
        const said = JSON.stringify(listed);
        expect(said).not.toContain("Real Person");
        expect(said).not.toContain("Hidden Person");
        expect(listed.sources.map(({ name }) => name).toSorted()).toEqual([
          "Friend of Tirana",
          "Friend of Tirana",
          "Name withheld",
          "Name withheld",
        ]);
        await expect(
          listOf(org.finance, { ...all, search: "real person" }),
        ).resolves.toMatchObject({ sources: [] });
        await expect(
          listOf(org.finance, { ...all, search: " friend OF " }),
        ).resolves.toMatchObject({
          sources: [{ id: known }, { missionaryName: "Friend of Tirana" }],
        });
        expect(
          listed.sources
            .filter(({ kind }) => kind === "fund")
            .map(({ name, missionaryName }) => `${name}: ${missionaryName}`)
            .toSorted(),
        ).toEqual([
          "Friend of Tirana: Friend of Tirana",
          "Name withheld: Name withheld",
        ]);
      });
    });

    it("finds by a part of the name and takes every sign literally", async () => {
      await inTx(db, async () => {
        const org = await world();
        const sign = await addFund(db, org, "100%_Relief");
        const all = { legalEntityId: org.entity, list: "all" };

        for (const [search, ids] of [
          ["%_r", [sign]],
          ["%", [sign]],
          ["WATER", [org.fund]],
          ["ana", [org.missionary]],
          ["nobody", []],
        ] as const) {
          const { sources } = await listOf(org.finance, { ...all, search });
          expect(
            sources.map(({ id }) => id),
            search,
          ).toEqual(ids);
        }
      });
    });

    it("finds a missionary, a missionary's fund and any other fund with or without the accents, however they are stored or typed", async () => {
      await inTx(db, async () => {
        const org = await world();
        const jose = await addMissionary(db, org, "José Ñúñez");
        const plain = await addMissionary(db, org, "Jose Nunez");
        const travel = await addFund(db, org, "Viaje de JOSÉ", jose);
        const school = await addFund(db, org, "Escola São Jose\u0301");
        const all = { legalEntityId: org.entity, list: "all" };
        const everyJose = [jose, plain, travel, school].toSorted();

        for (const [search, ids] of [
          ["Jose", everyJose],
          ["JOSÉ", everyJose],
          ["jose\u0301", everyJose],
          ["nunez", [jose, plain].toSorted()],
          [" ñúñez ", [jose, plain].toSorted()],
          ["viaje", [travel]],
          ["sao jose", [school]],
          ["josef", []],
        ] as const) {
          const { sources } = await listOf(org.finance, { ...all, search });
          expect(sources.map(({ id }) => id).toSorted(), search).toEqual(ids);
        }
      });
    });

    it("finds a name with accents however it is typed, and a protected one only by its public name", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const all = { legalEntityId: org.entity, list: "all" };
        const person = await addMissionary(db, org, "José Quiñones");
        const fund = await addFund(db, org, "Escuela Muñoz");
        const theirs = await addFund(db, org, "Clínica São Tomé", person);

        const guarded = await addMissionary(db, org, "Zoë Verborgen", {
          level: "high_risk",
          alias: "Amiga de Bogotá",
        });

        for (const [search, ids] of [
          ["quinones", [person]],
          ["Quiñones", [person]],
          ["QUIÑONES", [person]],
          ["Quin\u0303ones", [person]],
          ["jose quiñ", [person]],
          ["munoz", [fund]],
          ["Muñoz", [fund]],
          ["clinica sao tome", [theirs]],
          ["bogota", [guarded]],
          ["zoe", []],
          ["zoë", []],
        ] as const) {
          const { sources } = await listOf(org.finance, { ...all, search });
          expect(
            sources.map(({ id }) => id),
            search,
          ).toEqual(ids);
        }
      });
    });

    it("shows a long list in pages and leaves none out, whatever the names", async () => {
      await inTx(db, async () => {
        const org = await world();
        await addFund(db, org, "Travel A", org.missionary);
        await addFund(db, org, "Travel B", org.missionary);
        await role(db, null);
        await db.query(
          `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility)
           SELECT $1, $2, CASE WHEN n % 3 = 0 THEN 'Same name' ELSE 'Fund ' || n END, 'direct_link_only'
             FROM generate_series(1, 60) AS n`,
          [org.tenant, org.entity],
        );
        await db.query(
          `WITH people AS (
             INSERT INTO public.parties (tenant_id, display_name, security_level, security_level_source, created_at)
             SELECT $1, 'Person ' || n, 'standard', 'manual', now() - (n / 7) * interval '1 day' FROM generate_series(1, 60) AS n RETURNING id
           )
           INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id)
           SELECT $1, $2, id FROM people`,
          [org.tenant, org.entity],
        );
        const seen: string[] = [];
        let after: JsonObject = {};

        for (const size of [50, 50, 24]) {
          const page = await listOf(org.finance, {
            legalEntityId: org.entity,
            list: "uncounted",
            ...after,
          });

          expect(page.sources).toHaveLength(size);
          expect(page.hasMore).toBe(size === 50);
          seen.push(...page.sources.map(({ id }) => id));
          const last = page.sources.at(-1);
          after = last ? { afterKind: last.kind, afterId: last.id } : {};
        }

        expect(new Set(seen).size).toBe(124);
      });
    });

    it.each([
      ["no source", []],
      ["the same source twice", ["same", "same"]],
      ["more than 200 sources", Array.from({ length: 201 }, () => "new")],
    ])("refuses %s as invalid, before any database call", async (_, ids) => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const same = randomUUID();
        const { service, calls } = fieldAccountsFor(db, org.finance);
        await expect(
          service.setSupportSources(
            setting(
              org.entity,
              randomUUID(),
              ids.map((id) =>
                source("fund", id === "same" ? same : randomUUID()),
              ),
            ),
          ),
        ).resolves.toEqual({ outcome: "invalid" });
        expect(calls).toEqual([]);
      });
    });

    it("holds the same limits in the database", async () => {
      await inTx(db, async () => {
        const org = await world();
        const fund = source("fund", org.fund);

        for (const changes of [
          { p_sources: null },
          { p_sources: [] },
          { p_sources: [fund, fund] },
          { p_sources: [fund, { ...fund, id: org.fund.toUpperCase() }] },
          { p_sources: [{ ...fund, amount: 1 }] },
          { p_sources: [{ ...fund, version: "0" }] },
          { p_sources: [{ ...fund, version: -1 }] },
          { p_sources: [{ ...fund, version: 0.5 }] },
          { p_sources: [{ ...fund, kind: "campaign" }] },
          { p_sources: [{ kind: "fund", id: org.fund }] },
          { p_sources: ["fund"] },
          {
            p_sources: Array.from({ length: 201 }, () =>
              source("fund", randomUUID()),
            ),
          },
          { p_command_id: null },
          { p_correlation_id: null },
        ]) {
          await expect(
            setDirectly(
              db,
              org.finance,
              settingArguments(org, org.first, [fund], changes),
            ),
            JSON.stringify(changes).slice(0, 200),
          ).resolves.toMatchObject({ error: { code: "22023" } });
        }

        await expect(linksOf(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it("refuses staff without the right, missionaries and donors", async () => {
      await inTx(db, async () => {
        const org = await world();

        for (const who of [
          await staff(db, org, "development"),
          await staff(db, org, "member_care"),
          await signedUp(db, org.tenant, "missionary"),
          await signedUp(db, org.tenant, "donor"),
        ]) {
          const { service } = fieldAccountsFor(db, who);
          await expect(
            service.listSupportSources({
              legalEntityId: org.entity,
              list: "all",
            }),
          ).resolves.toEqual(NOT_FOUND);
          await expect(
            service.setSupportSources(
              setting(org.entity, org.first, [source("fund", org.fund)]),
            ),
          ).resolves.toEqual(NOT_FOUND);
        }

        await expect(linksOf(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it.each([
      [
        "whose assignment ended",
        "UPDATE authz.memberships SET is_active = false WHERE id = $1",
        "assignment",
      ],
      [
        "who lost the legal entity",
        "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE assignment_id = $1",
        "assignment",
      ],
      [
        "in a suspended organization",
        "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
        "tenant",
      ],
    ] as const)(
      "refuses a person %s between opening the list and saving",
      async (_who, sql, key) => {
        await inTx(db, async () => {
          const org = await world();
          const { service } = fieldAccountsFor(db, org.finance);
          await listOf(org.finance, { legalEntityId: org.entity, list: "all" });
          await role(db, null);
          await db.query(sql, [org.finance[key]]);
          await expect(
            service.setSupportSources(
              setting(org.entity, org.first, [source("fund", org.fund)]),
            ),
          ).resolves.toEqual(NOT_FOUND);
          await expect(linksOf(db, org.tenant)).resolves.toEqual([]);
        });
      },
    );

    it("writes one audit row for each target, with IDs and no name", async () => {
      await inTx(db, async () => {
        const org = await world();
        const correlationId = randomUUID();

        const { service } = fieldAccountsFor(db, org.finance, {
          correlationId,
        });

        const command = setting(org.entity, org.first, [
          source("missionary", org.missionary),
          source("fund", org.fund),
        ]);

        await service.setSupportSources(command);
        await service.setSupportSources(command);

        const audits = (await auditsOf(db, org.tenant)).filter(
          ({ action }) => action === "field_support_source_set",
        );

        const row = (kind: string, id: string) => ({
          user_id: org.finance.user,
          action: "field_support_source_set",
          resource_type: kind,
          resource_id: id,
          details: {
            assignment_id: org.finance.assignment,
            legal_entity_id: org.entity,
            support_assignment_id: org.first,
            version: 1,
            command_id: command.commandId,
            correlation_id: correlationId,
          },
        });

        expect(audits).toHaveLength(2);
        expect(audits).toEqual(
          expect.arrayContaining([
            row("missionary", org.missionary),
            row("fund", org.fund),
          ]),
        );
      });
    });

    it("changes no gift, fund, missionary or field account, and starts nothing", async () => {
      await inTx(db, async () => {
        const org = await world();
        const before = await storedRows(db, [org.tenant]);
        const { service } = fieldAccountsFor(db, org.finance);
        await service.setSupportSources(
          setting(org.entity, org.first, [source("fund", org.fund)]),
        );

        const after = await storedRows(db, [org.tenant]);

        const changed = Object.keys(after).filter(
          (table) =>
            JSON.stringify(after[table]) !== JSON.stringify(before[table]),
        );

        expect(changed.toSorted()).toEqual([TABLE, "public.audit_logs"]);
        await expect(service.getDoorway({})).resolves.toMatchObject({
          outcome: "found",
          doorway: { status: "not_started" },
        });

        const { rows } = await db.query<{ name: string }>(
          `SELECT column_name AS name FROM information_schema.columns
            WHERE table_schema || '.' || table_name = $1`,
          [TABLE],
        );

        expect(rows.length).toBeGreaterThan(0);
        expect(
          rows.filter(({ name }) =>
            /amount|balance|total|currency|name|label/u.test(name),
          ),
        ).toEqual([]);
      });
    });

    it("lets no request role near the table or, but for signed-in staff, the commands", async () => {
      await inTx(db, async () => {
        const org = await world();

        for (const denied of ["anon", "authenticated", "service_role"]) {
          for (const sql of [
            `SELECT * FROM ${TABLE}`,
            `INSERT INTO ${TABLE} DEFAULT VALUES`,
            `UPDATE ${TABLE} SET version = version`,
            `DELETE FROM ${TABLE}`,
            `TRUNCATE ${TABLE}`,
            `SELECT * FROM private.field_support_target_link('${org.tenant}', 'fund', '${org.fund}', now())`,
          ]) {
            await role(db, denied);
            expect((await attempt(db, sql)).code, `${denied}: ${sql}`).toBe(
              "42501",
            );
          }
        }

        for (const denied of ["anon", "service_role"]) {
          for (const schema of ["public", "tenant_guard"]) {
            for (const sql of [
              `SELECT ${schema}.read_field_support_sources('${org.tenant}', '${org.entity}', 'all', NULL, NULL, NULL, NULL)`,
              `SELECT ${schema}.set_field_support_source('${org.tenant}', '${org.entity}', '${org.first}', '[]', gen_random_uuid(), gen_random_uuid())`,
            ]) {
              await role(db, denied);
              expect((await attempt(db, sql)).code, `${denied}: ${sql}`).toBe(
                "42501",
              );
            }
          }
        }
      });
    });

    it("never changes or removes a row, for the owner of the table either", async () => {
      await inTx(db, async () => {
        const org = await world();
        await fieldAccountsFor(db, org.finance).service.setSupportSources(
          setting(org.entity, org.first, [source("fund", org.fund)]),
        );

        for (const mode of ["origin", "replica"]) {
          for (const sql of [
            `UPDATE ${TABLE} SET tenant_id = tenant_id`,
            `DELETE FROM ${TABLE}`,
            `TRUNCATE ${TABLE}`,
          ]) {
            await role(db, null);
            await db.query(`SET LOCAL session_replication_role = ${mode}`);
            await expect(
              attempt(db, sql),
              `${mode}: ${sql}`,
            ).resolves.toMatchObject({
              ok: false,
              message: "posted_fact_immutable",
            });
          }
        }
      });
    });

    it("lets one of two people who link the same fund to two assignments at once through, and tells the other", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const fund = await addFund(db, org);

        const first = await committed(db, () =>
          assignmentFor(db, org, "East field"),
        );

        const second = await committed(db, () =>
          assignmentFor(db, org, "West field", false),
        );

        await db.query("RESET ROLE");

        await expect(
          setDirectly(
            s1,
            org.finance,
            settingArguments(org, first, [source("fund", fund)]),
          ),
        ).resolves.toMatchObject({ data: { outcome: "applied" } });

        const waiting = setDirectly(
          s2,
          org.finance,
          settingArguments(org, second, [source("fund", fund)]),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toEqual({ outcome: "stale" });
        await s2.query("COMMIT");
        await expect(linksOf(db, org.tenant)).resolves.toMatchObject([
          { id: fund, counts_for: first, version: 1 },
        ]);
      });
    });

    it("holds the lock of each target until it commits, and dates a change after the wait for it", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const fund = await addFund(db, org);

        const first = await committed(db, () =>
          assignmentFor(db, org, "East field"),
        );

        await committed(db, () =>
          setDirectly(
            db,
            org.finance,
            settingArguments(org, first, [source("fund", fund)]),
          ),
        );
        await db.query("RESET ROLE");
        await s1.query(
          "SELECT pg_advisory_xact_lock_shared(hashtextextended('field_support_source:' || $1::text, 0))",
          [fund],
        );

        const waiting = setDirectly(
          s2,
          org.finance,
          settingArguments(org, null, [source("fund", fund, 1)]),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);

        const released = String(
          readRow(
            (await db.query("SELECT clock_timestamp()::text AS at")).rows[0],
          ).at,
        );

        await s1.query("COMMIT");
        await expect(waiting).resolves.toMatchObject({
          data: { outcome: "applied" },
        });
        await db.query("RESET ROLE");

        const free = await db.query<{ got: boolean }>(
          "SELECT pg_try_advisory_xact_lock_shared(hashtextextended('field_support_source:' || $1::text, 0)) AS got",
          [fund],
        );

        expect(free.rows[0]?.got).toBe(false);
        await s2.query("COMMIT");
        await expect(
          linkAt(db, org.tenant, source("fund", fund), released),
        ).resolves.toBe(first);
        await expect(
          linkAt(db, org.tenant, source("fund", fund), "infinity"),
        ).resolves.toBeNull();
      });
    });

    it("answers a legal entity outside the person's scope without waiting for its lock", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org, s1, s2 }) => {
        const second = await addEntity(db, org.tenant);
        const elsewhere = await staff(db, org, "finance");
        users.push(elsewhere.user);
        await grantAllEntities(db, elsewhere);
        await db.query("RESET ROLE");

        const args = settingArguments({ ...org, entity: second }, null, [
          source("fund", randomUUID()),
        ]);

        await s1.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('field_accounts:' || $1::text || ':' || $2::text, 0))",
          [org.tenant, second],
        );
        await s2.query("SET LOCAL lock_timeout = '2s'");
        await expect(setDirectly(s2, org.finance, args)).resolves.toMatchObject(
          {
            data: { outcome: "not_found" },
            error: null,
          },
        );
        await expect(setDirectly(s2, elsewhere, args)).resolves.toMatchObject({
          data: null,
          error: { code: "55P03" },
        });
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("saves nothing for a person whose membership ends while the save waits", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const fund = await addFund(db, org);

        const first = await committed(db, () =>
          assignmentFor(db, org, "East field"),
        );

        await db.query("RESET ROLE");
        await s1.query(
          "UPDATE authz.memberships SET is_active = false WHERE tenant_id = $1",
          [org.tenant],
        );

        const waiting = fieldAccountsFor(
          s2,
          org.finance,
        ).service.setSupportSources(
          setting(org.entity, first, [source("fund", fund)]),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await s1.query("COMMIT");
        await expect(waiting).resolves.toEqual(NOT_FOUND);
        await s2.query("COMMIT");
        await expect(linksOf(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it("answers a conflict, not a failure, when one command goes to two entities at once", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const beside = {
          ...org,
          entity: await addEntity(db, org.tenant),
        };

        await grantAllEntities(db, org.finance);
        const here = await addFund(db, org);
        const there = await addFund(db, beside);
        const also = await addFund(db, beside, "Also there");

        const first = await committed(db, () =>
          assignmentFor(db, org, "East field"),
        );

        const second = await committed(db, () =>
          assignmentFor(db, beside, "West field"),
        );

        await db.query("RESET ROLE");
        const command = { p_command_id: randomUUID() };
        await setDirectly(
          s1,
          org.finance,
          settingArguments(org, first, [source("fund", here)], command),
        );

        const waiting = setDirectly(
          s2,
          org.finance,
          settingArguments(
            beside,
            second,
            [source("fund", there), source("fund", also)],
            command,
          ),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toEqual({
          outcome: "semantic_conflict",
          reason: "command_reused",
        });
        await s2.query("COMMIT");
        await expect(linksOf(db, org.tenant)).resolves.toMatchObject([
          { id: here },
        ]);
      });
    });

    it.each(["REPEATABLE READ", "SERIALIZABLE"])(
      "refuses to save in %s, where it could miss what another session did",
      async (level) => {
        await db.query(`BEGIN ISOLATION LEVEL ${level}`);

        try {
          const org = await oneEntityTenant(db);
          await expect(
            setDirectly(
              db,
              org.finance,
              settingArguments(org, randomUUID(), [
                source("fund", randomUUID()),
              ]),
            ),
          ).resolves.toMatchObject({ error: { code: "25001" } });
        } finally {
          await db.query("ROLLBACK");
        }
      },
    );

    it("gives the route and the service the same answers, never stored by a cache", async () => {
      await inTx(db, async () => {
        const org = await world();
        signIn(org.finance);

        const command = setting(org.entity, org.first, [
          source("fund", org.fund),
        ]);

        const saved = await send(command);
        expect(saved.status).toBe(200);
        expect(saved.headers.get("cache-control")).toBe("private, no-store");
        const body: unknown = await saved.json();
        expect(supportSourcesSavedSchema.parse(body)).toEqual(body);

        const listed = await read({
          legalEntityId: org.entity,
          list: "assignment",
          supportAssignmentId: org.first,
        });

        expect(listed.status).toBe(200);
        expect(listed.headers.get("cache-control")).toBe("private, no-store");
        const page: unknown = await listed.json();
        expect(supportSourcesAnswerSchema.parse(page)).toEqual(page);
        expect(page).toMatchObject({ sources: [{ id: org.fund }] });

        const cases: [JsonObject, number, string | undefined][] = [
          [{}, 409, "stale"],
          [{ sources: [source("fund", org.fund, 1)] }, 409, "nothing_changed"],
          [{ commandId: command.commandId }, 200, undefined],
          [
            { commandId: command.commandId, supportAssignmentId: org.second },
            409,
            "command_reused",
          ],
          [{ sources: [] }, 400, "invalid"],
          [{ legalEntityId: randomUUID() }, 404, "not_permitted_or_not_found"],
        ];

        for (const [changes, status, code] of cases) {
          const answer = await send({
            ...setting(org.entity, org.first, [source("fund", org.fund)]),
            ...changes,
          });

          expect(answer.status, code).toBe(status);
          expect(readRow(await answer.json()).code).toBe(code);
        }
      });
    });

    it("stops everyone without the right at the route, before any database call", async () => {
      await inTx(db, async () => {
        const org = await world();
        const sessions = scopedClient.mock.calls.length;
        const asked = { legalEntityId: org.entity, list: "all" };

        const command = setting(org.entity, org.first, [
          source("fund", org.fund),
        ]);

        signIn(await staff(db, org, "development"), "development");
        expect((await read(asked)).status).toBe(403);
        expect((await send(command)).status).toBe(403);
        requests.select(null);
        expect((await read(asked)).status).toBe(401);
        expect((await send(command)).status).toBe(401);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);
      });
    });

    it("runs the rollback on an empty table only, and forward again gives the same catalog", async () => {
      await inTx(db, async () => {
        const org = await world();

        for (const later of filesFrom(
          "20270357366785_al1144_live_balance.sql",
        ).toReversed()) {
          await db.query(insideOneTransaction(`rollback_${later}`));
        }

        const newest = await catalogOf(db);
        await db.query(insideOneTransaction(`rollback_${SEARCH_MIGRATION}`));
        await db.query("SAVEPOINT filled");
        await fieldAccountsFor(db, org.finance).service.setSupportSources(
          setting(org.entity, org.first, [source("fund", org.fund)]),
        );
        await role(db, null);
        await expect(
          db.query(insideOneTransaction(`rollback_${MIGRATION}`)),
        ).rejects.toMatchObject({ code: "23514" });
        await db.query("ROLLBACK TO SAVEPOINT filled");
        const catalog = await catalogOf(db);
        await db.query(insideOneTransaction(`rollback_${MIGRATION}`));
        const without = await catalogOf(db);
        expect(
          without.filter(({ name }) =>
            /field_support_(?:source|target)/u.test(String(name)),
          ),
        ).toEqual([]);
        await db.query(insideOneTransaction(MIGRATION));
        await expect(catalogOf(db)).resolves.toEqual(catalog);
        await db.query(insideOneTransaction(SEARCH_MIGRATION));
        await expect(catalogOf(db)).resolves.toEqual(newest);
        expect(newest).not.toEqual(catalog);
      });
    });
  },
);
