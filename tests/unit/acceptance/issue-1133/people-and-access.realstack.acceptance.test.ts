import { aroundDonorMoves, filesFrom } from "./field-files";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import type { Client as Database } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { donorMoves } from "../issue-2674/harness";
import { migration } from "../issue-2675/harness";
import {
  supportPeopleAnswerSchema,
  supportPersonSavedSchema,
} from "../../../../packages/api/src/field-accounts/answer";
import { GET as OWN_GET } from "../../../../packages/api/src/field-accounts/own-accounts";
import { ownSupportAccountsAnswerSchema } from "../../../../packages/api/src/field-accounts/own-answer";
import { GET, POST } from "../../../../packages/api/src/field-accounts/people";
import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { publish } from "../issue-1153/support-publication-harness";
import {
  caller as signedUp,
  suspend,
} from "../issue-2681/eve-human-commands-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  launch,
  person,
  readFailure,
  role,
  staff,
  worker,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
  fieldAccountsFor,
  storedRows,
} from "./field-accounts-harness";
import type { FieldAccountCaller } from "./field-accounts-harness";
import {
  PEOPLE_TABLES,
  WORKER_NAME,
  adding,
  auditsOf,
  effectsOf,
  ending,
  linkLogin,
  missionary,
  partyOf,
  peopleOrg,
  plantAssociation,
  plantEnd,
  supportAssignment,
  withdrawing,
} from "./people-harness";
import { catalogOf, withTwoSessions } from "./support-assignment-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const NOTHING = {
  associations: 0,
  ends: 0,
  live: 0,
  withdrawn: 0,
  audits: 0,
  receipts: 0,
};

const REFUSAL_ONLY = { ...NOTHING, receipts: 1 };

const BOTH = {
  outcome: "applied",
  association: "started",
  access: "given",
  accessProblem: null,
};

const ANY_ID: unknown = expect.stringMatching(/^[0-9a-f-]{36}$/u);

const ANY_TIME: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u);

const MIGRATIONS = path.resolve(
  import.meta.dirname,
  "../../../../supabase/migrations",
);

const MIGRATION = path.basename(migration("_al1137_people_and_access"));

const FINANCE_APPROVALS = path.basename(migration("_al2983_finance_approvals"));

const NEXT_MIGRATION = "20270357366768_al1184_expense_program.sql";

const OWN_READ = "SELECT public.read_own_support_accounts($1) AS r";

const revoking = (session: Database, by: FieldAccountCaller, who: string) =>
  asCaller(
    session,
    by,
    "SELECT public.revoke_membership(p_tenant_id => $1, p_membership_id => $2, p_reason => 'Left') AS r",
    [by.tenant, who],
  );

const insideOneTransaction = (file: string) =>
  readFileSync(path.join(MIGRATIONS, file), "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

const peopleOf = async (
  db: Database,
  who: FieldAccountCaller,
  supportAssignmentId: string,
  before?: string,
) => {
  const result = await fieldAccountsFor(db, who).service.listSupportPeople({
    supportAssignmentId,
    ...(before && { before }),
  });

  if (result.outcome !== "found") {
    throw new Error(result.outcome);
  }

  return result.page;
};

const ownOf = async (db: Database, who: FieldAccountCaller) =>
  await fieldAccountsFor(db, who).service.listOwnSupportAccounts();

async function reviewedGrant(
  db: Database,
  finance: FieldAccountCaller,
  support: string,
  membership: string,
) {
  const page = await peopleOf(db, finance, support);

  const grant = page.people
    .flatMap((listed) => listed.access)
    .find((entry) => entry.membershipId === membership);

  if (!grant) {
    throw new Error("Expected a visible grant");
  }

  return grant.grantVersion;
}

const committed = async <T>(db: Database, run: () => Promise<T>) => {
  await db.query("BEGIN");

  try {
    const made = await run();
    await db.query("COMMIT");

    return made;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
};

const save = async (db: Database, who: FieldAccountCaller, body: JsonObject) =>
  await fieldAccountsFor(db, who).service.saveSupportPerson(body);

const saveArguments = (
  tenant: string,
  request: JsonObject,
  commandId: string = randomUUID(),
) => ({
  p_tenant_id: tenant,
  p_request: request,
  p_command_id: commandId,
  p_correlation_id: randomUUID(),
});

const addRequest = (
  support: string,
  workerId: string,
  changes: JsonObject = {},
) => ({
  action: "add",
  support_assignment_id: support,
  worker_id: workerId,
  associate: true,
  give_access: true,
  ...changes,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1137: who takes part in a support assignment and who may see it, on the real database",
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
      kind: "finance" | "admin" | "development" = "finance",
    ) => {
      signedIn = who;
      requests.select(fieldAccountCallerOf(who, kind));
    };

    const signInMissionary = (who: FieldAccountCaller) => {
      signedIn = who;
      requests.select({
        ...fieldAccountCallerOf(who, "finance"),
        role: "missionary",
        staffRole: null,
      });
    };

    const URL = "https://admin.example.test/api/admin/field-accounts/people";

    const read = async (query: string) =>
      await GET(
        new NextRequest(`${URL}?${query}`, { headers: requests.headers() }),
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

    const readOwn = async () =>
      await OWN_GET(
        new NextRequest(
          "https://missionary.example.test/api/missionary/support",
          { headers: requests.headers() },
        ),
      );

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("shows each missionary the accounts of their own grants, and one without a grant the answer of an unknown one", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const a = await missionary(db, org);
        const b = await missionary(db, org);
        const c = await missionary(db, org);

        await expect(
          save(db, org.finance, adding(org.x, a.worker)),
        ).resolves.toEqual(BOTH);
        await expect(
          save(db, org.finance, adding(org.y, a.worker, { giveAccess: false })),
        ).resolves.toEqual({ ...BOTH, access: "unchanged" });
        await expect(
          save(db, org.finance, adding(org.y, b.worker, { associate: false })),
        ).resolves.toEqual({ ...BOTH, association: "unchanged" });
        await save(
          db,
          org.finance,
          adding(org.x, c.worker, { giveAccess: false }),
        );
        await publish(db, org.finance, org.entity, "activity_only");

        const { rows } = await db.query<{
          id: string;
          support_assignment_id: string;
        }>(
          "SELECT id, support_assignment_id FROM private.field_accounts WHERE tenant_id = $1",
          [org.tenant],
        );

        const accountOf = (support: string) =>
          rows.find((row) => row.support_assignment_id === support)?.id;

        for (const [who, support] of [
          [a, org.x],
          [b, org.y],
        ] as const) {
          const own = await ownOf(db, who);
          expect(own).toEqual({
            outcome: "found",
            answer: {
              state: "found",
              accounts: [
                {
                  fieldAccountId: accountOf(support),
                  legalEntityName: "Quiet Org Inc.",
                  currency: "usd",
                  status: "not_started",
                },
              ],
              observedAt: ANY_TIME,
            },
          });

          for (const hidden of ["Assignment X", "Assignment Y", WORKER_NAME]) {
            expect(JSON.stringify(own)).not.toContain(hidden);
          }
        }

        await expect(ownOf(db, c)).resolves.toEqual(NOT_FOUND);
        await expect(
          fieldAccountsFor(db, c, {
            tenantId: randomUUID(),
          }).service.listOwnSupportAccounts(),
        ).resolves.toEqual(NOT_FOUND);
      });
    });

    it("lists the people of one assignment with both facts apart, newest first, in pages that leave none out", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const both = await missionary(db, org);
        const access = await missionary(db, org);
        const protectedWorker = await worker(db, org, "high_risk");
        await save(db, org.finance, adding(org.x, both.worker));
        await save(
          db,
          org.finance,
          adding(org.x, access.worker, { associate: false }),
        );
        await save(
          db,
          org.finance,
          adding(org.x, protectedWorker, { giveAccess: false }),
        );

        const association = {
          participantId: ANY_ID,
          startsAt: ANY_TIME,
          endsAt: null,
          reason: null,
        };

        const grant = (who: { assignment: string }) => ({
          membershipId: who.assignment,
          grantVersion: ANY_ID,
          grantedAt: ANY_TIME,
        });

        await expect(peopleOf(db, org.finance, org.x)).resolves.toEqual({
          people: [
            {
              personId: await partyOf(db, protectedWorker),
              workerId: protectedWorker,
              name: "Field partner",
              associations: [association],
              access: [],
            },
            {
              personId: access.party,
              workerId: access.worker,
              name: WORKER_NAME,
              associations: [],
              access: [grant(access)],
            },
            {
              personId: both.party,
              workerId: both.worker,
              name: WORKER_NAME,
              associations: [association],
              access: [grant(both)],
            },
          ],
          hasMore: false,
          observedAt: ANY_TIME,
        });
        await expect(peopleOf(db, org.finance, org.y)).resolves.toMatchObject({
          people: [],
        });

        await role(db, null);
        await db.query(
          `WITH person AS (
             INSERT INTO public.parties (tenant_id, display_name)
             SELECT $1, 'Person ' || n FROM generate_series(1, 60) AS n RETURNING id
           )
           INSERT INTO private.field_support_participants
             (tenant_id, legal_entity_id, support_assignment_id, party_id, starts_at,
              command_id, recorded_at, recorded_by, recorded_by_assignment_id)
           SELECT $1, $2, $3, person.id, now(), gen_random_uuid(), now(), $4, $5 FROM person`,
          [
            org.tenant,
            org.entity,
            org.x,
            org.finance.user,
            org.finance.assignment,
          ],
        );
        const seen: string[] = [];

        for (const size of [50, 13]) {
          const page = await peopleOf(db, org.finance, org.x, seen.at(-1));
          expect(page.people).toHaveLength(size);
          expect(page.hasMore).toBe(size === 50);
          seen.push(...page.people.map(({ personId }) => personId));
        }

        expect(new Set(seen).size).toBe(63);
      });
    });

    it("keeps an access-only refusal on retry after the membership becomes active", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);
        const command = adding(org.x, who.worker, { associate: false });
        const refused = { outcome: "blocked", reason: "no_login" };

        const activate = async (active: boolean) => {
          await role(db, null);
          await db.query(
            "UPDATE authz.memberships SET is_active = $1 WHERE id = $2",
            [active, who.assignment],
          );
        };

        await activate(false);
        await expect(save(db, org.finance, command)).resolves.toEqual(refused);
        await activate(true);
        await expect(save(db, org.finance, command)).resolves.toEqual(refused);
        await expect(
          save(db, org.finance, { ...command, associate: true }),
        ).resolves.toEqual({
          outcome: "semantic_conflict",
          reason: "command_reused",
        });
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(
          REFUSAL_ONLY,
        );

        const receipt = await db.query(
          "SELECT status, result_summary FROM public.crm_command_logs WHERE tenant_id = $1 AND idempotency_key = $2",
          [org.tenant, command.commandId],
        );

        expect(receipt.rows).toEqual([
          { status: "failed", result_summary: refused },
        ]);
        await expect(
          save(db, org.finance, { ...command, commandId: randomUUID() }),
        ).resolves.toEqual({ ...BOTH, association: "unchanged" });
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual({
          ...NOTHING,
          live: 1,
          audits: 1,
          receipts: 2,
        });
      });
    });

    it("saves the association of a person without a sign-in and says why there is no access, and makes neither a login nor an invitation", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const workerId = await worker(db, org, "standard");

        const loginsOf = async () =>
          readRow(
            (
              await db.query(
                `SELECT (SELECT count(*)::int FROM auth.users) AS users,
                        (SELECT count(*)::int FROM authz.memberships WHERE tenant_id = $1) AS memberships,
                        (SELECT count(*)::int FROM public.account_links WHERE tenant_id = $1) AS links,
                        (SELECT count(*)::int FROM public.membership_invitations WHERE tenant_id = $1) AS invitations`,
                [org.tenant],
              )
            ).rows[0],
          );

        const before = await loginsOf();
        await expect(
          save(db, org.finance, adding(org.x, workerId, { associate: false })),
        ).resolves.toEqual({ outcome: "blocked", reason: "no_login" });
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(
          REFUSAL_ONLY,
        );
        const command = adding(org.x, workerId);

        const partial = {
          ...BOTH,
          access: "blocked",
          accessProblem: "no_login",
        };

        await expect(save(db, org.finance, command)).resolves.toEqual(partial);
        await expect(save(db, org.finance, command)).resolves.toEqual({
          ...partial,
          outcome: "exact_replay",
        });
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual({
          ...NOTHING,
          associations: 1,
          audits: 1,
          receipts: 2,
        });
        await expect(loginsOf()).resolves.toEqual(before);
      });
    });

    it("gives access to the missionary's own membership only: never a donor's, a staff member's, an ended one, one of two, or the giver's own", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);

        const cases = [
          ["donor", "no_login"],
          ["staff", "no_login"],
        ] as const;

        for (const [kind, reason] of cases) {
          const workerId = await worker(db, org, "standard");
          const other = await signedUp(db, org.tenant, kind);
          await linkLogin(
            db,
            org.tenant,
            other.user,
            await partyOf(db, workerId),
          );
          await expect(
            save(
              db,
              org.finance,
              adding(org.x, workerId, { associate: false }),
            ),
            kind,
          ).resolves.toEqual({ outcome: "blocked", reason });
        }

        const ended = await missionary(db, org);
        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE id = $1",
          [ended.assignment],
        );
        await expect(
          save(
            db,
            org.finance,
            adding(org.x, ended.worker, { associate: false }),
          ),
        ).resolves.toEqual({ outcome: "blocked", reason: "no_login" });

        const twice = await missionary(db, org);
        const second = await signedUp(db, org.tenant, "missionary");
        await linkLogin(db, org.tenant, second.user, twice.party);
        await expect(
          save(
            db,
            org.finance,
            adding(org.x, twice.worker, { associate: false }),
          ),
        ).resolves.toEqual({ outcome: "blocked", reason: "several_logins" });

        const workerId = await worker(db, org, "standard");
        await linkLogin(
          db,
          org.tenant,
          org.finance.user,
          await partyOf(db, workerId),
        );
        await db.query(
          "INSERT INTO authz.memberships (user_id, tenant_id, role) VALUES ($1, $2, 'missionary')",
          [org.finance.user, org.tenant],
        );
        await expect(
          save(db, org.finance, adding(org.x, workerId, { associate: false })),
        ).resolves.toEqual({ outcome: "blocked", reason: "own_access" });
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual({
          ...NOTHING,
          receipts: 5,
        });
      });
    });

    it("gives no access to another sign-in of the person who asks", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const other = await missionary(db, org);
        await linkLogin(db, org.tenant, org.finance.user, other.party);

        await expect(
          save(
            db,
            org.finance,
            adding(org.x, other.worker, { associate: false }),
          ),
        ).resolves.toEqual({ outcome: "blocked", reason: "own_access" });
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(
          REFUSAL_ONLY,
        );
      });
    });

    it("refuses a stale withdrawal when finance replaces the reviewed grant", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        await publish(db, org.finance, org.entity, "activity_only");
        const who = await missionary(db, org);
        await save(db, org.finance, adding(org.x, who.worker));

        const version = await reviewedGrant(
          db,
          org.finance,
          org.x,
          who.assignment,
        );

        const old = withdrawing(org.x, who.assignment, version);
        const colleague = await staff(db, org, "finance");
        await grantAllEntities(db, colleague);
        const first = withdrawing(org.x, who.assignment, version);
        await expect(save(db, colleague, first)).resolves.toMatchObject({
          outcome: "applied",
          access: "withdrawn",
        });
        await expect(
          save(db, colleague, adding(org.x, who.worker, { associate: false })),
        ).resolves.toMatchObject({ access: "given" });

        const replacement = await reviewedGrant(
          db,
          org.finance,
          org.x,
          who.assignment,
        );

        expect(replacement).not.toBe(version);
        const before = await effectsOf(db, [org.tenant]);
        signIn(org.finance);
        const stale = await send(old);
        expect(stale.status).toBe(409);
        await expect(stale.json()).resolves.toMatchObject({
          code: "grant_changed",
          error:
            "Access changed. Cancel and review the latest access before trying again.",
        });
        await expect(save(db, colleague, first)).resolves.toMatchObject({
          outcome: "exact_replay",
          access: "withdrawn",
        });
        await expect(
          save(db, colleague, { ...first, grantVersion: replacement }),
        ).resolves.toEqual({
          outcome: "semantic_conflict",
          reason: "command_reused",
        });

        for (const grantVersion of [null, "wrong", 1]) {
          await expect(
            save(db, org.finance, { ...old, grantVersion }),
          ).resolves.toEqual({
            outcome: "invalid",
          });
        }

        await expect(
          save(db, org.finance, {
            action: "withdraw_access",
            supportAssignmentId: org.x,
            membershipId: who.assignment,
            commandId: randomUUID(),
          }),
        ).resolves.toEqual({ outcome: "invalid" });
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(before);
        await expect(ownOf(db, who)).resolves.toMatchObject({
          outcome: "found",
        });
        await expect(
          save(
            db,
            org.finance,
            withdrawing(org.x, who.assignment, replacement),
          ),
        ).resolves.toMatchObject({ access: "withdrawn" });
        await expect(ownOf(db, who)).resolves.toEqual(NOT_FOUND);
      });
    });

    it("limits the view to one live account without identifying several accounts in the same currency", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        await publish(db, org.finance, org.entity, "activity_only");
        const who = await missionary(db, org);
        await save(db, org.finance, adding(org.x, who.worker));

        const visible = {
          outcome: "found",
          answer: {
            state: "found",
            accounts: [{ legalEntityName: "Quiet Org Inc.", currency: "usd" }],
          },
        };

        await expect(ownOf(db, who)).resolves.toMatchObject(visible);
        await save(db, org.finance, adding(org.y, who.worker));
        await expect(
          asCaller(db, who, OWN_READ, [org.tenant]),
        ).resolves.toMatchObject({
          rows: [{ r: { outcome: "multiple" } }],
        });
        await expect(ownOf(db, who)).resolves.toEqual({
          outcome: "found",
          answer: { state: "multiple" },
        });
        signInMissionary(who);
        const response = await readOwn();
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        await expect(response.json()).resolves.toEqual({ state: "multiple" });

        const version = await reviewedGrant(
          db,
          org.finance,
          org.y,
          who.assignment,
        );

        await save(
          db,
          org.finance,
          withdrawing(org.y, who.assignment, version),
        );
        await expect(ownOf(db, who)).resolves.toMatchObject(visible);
      });
    });

    it("shows the accounts of one legal entity apart while each has its own currency", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        await publish(db, org.finance, org.entity, "activity_only");
        const who = await missionary(db, org);
        await save(db, org.finance, adding(org.x, who.worker));
        await role(db, null);
        await db.query(
          `INSERT INTO private.field_account_default_currencies
             (tenant_id, legal_entity_id, version, currency, effective_from, confirmed_by, confirmed_by_assignment_id, command_id)
           SELECT tenant_id, legal_entity_id, 2, 'eur', now(), confirmed_by, confirmed_by_assignment_id, gen_random_uuid()
             FROM private.field_account_default_currencies WHERE tenant_id = $1`,
          [org.tenant],
        );
        await db.query(
          `INSERT INTO private.field_accounts (tenant_id, legal_entity_id, support_assignment_id, currency, currency_version)
           VALUES ($1, $2, $3, 'eur', 2)`,
          [org.tenant, org.entity, org.x],
        );

        await expect(ownOf(db, who)).resolves.toMatchObject({
          answer: {
            state: "found",
            accounts: [
              { legalEntityName: "Quiet Org Inc.", currency: "eur" },
              { legalEntityName: "Quiet Org Inc.", currency: "usd" },
            ],
          },
        });

        await save(db, org.finance, adding(org.y, who.worker));
        await expect(ownOf(db, who)).resolves.toEqual({
          outcome: "found",
          answer: { state: "multiple" },
        });
      });
    });

    it("keeps access when an association ends, and an association when access is withdrawn", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);
        await save(db, org.finance, adding(org.x, who.worker));
        await publish(db, org.finance, org.entity, "activity_only");
        const [listed] = (await peopleOf(db, org.finance, org.x)).people;
        const participantId = listed?.associations[0]?.participantId ?? "";

        await expect(
          save(db, org.finance, ending(org.x, participantId)),
        ).resolves.toEqual({
          outcome: "applied",
          association: "ended",
          access: "unchanged",
          accessProblem: null,
        });
        await expect(ownOf(db, who)).resolves.toMatchObject({
          outcome: "found",
        });
        await expect(
          save(db, org.finance, ending(org.x, participantId)),
        ).resolves.toEqual({
          outcome: "semantic_conflict",
          reason: "already_ended",
        });

        await save(
          db,
          org.finance,
          adding(org.x, who.worker, { giveAccess: false }),
        );
        await expect(
          save(
            db,
            org.finance,
            withdrawing(
              org.x,
              who.assignment,
              listed?.access[0]?.grantVersion ?? "",
            ),
          ),
        ).resolves.toEqual({
          outcome: "applied",
          association: "unchanged",
          access: "withdrawn",
          accessProblem: null,
        });
        await expect(ownOf(db, who)).resolves.toEqual(NOT_FOUND);
        await expect(peopleOf(db, org.finance, org.x)).resolves.toMatchObject({
          people: [
            {
              personId: who.party,
              associations: [
                { endsAt: null },
                { endsAt: ANY_TIME, reason: "no_longer_takes_part" },
              ],
              access: [],
            },
          ],
        });
        await expect(
          save(
            db,
            org.finance,
            adding(org.x, who.worker, { associate: false }),
          ),
        ).resolves.toEqual({ ...BOTH, association: "unchanged" });
        await expect(ownOf(db, who)).resolves.toMatchObject({
          outcome: "found",
        });
      });
    });

    it("withdraws access for good when the membership ends, and brings none back when it is live again", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);
        await save(db, org.finance, adding(org.x, who.worker));
        await publish(db, org.finance, org.entity, "activity_only");

        const setLive = async (live: boolean) => {
          await role(db, null);
          await db.query(
            "UPDATE authz.memberships SET is_active = $2 WHERE id = $1",
            [who.assignment, live],
          );
        };

        await setLive(false);
        await expect(ownOf(db, who)).resolves.toEqual(NOT_FOUND);
        await setLive(true);
        await expect(ownOf(db, who)).resolves.toEqual(NOT_FOUND);
        await expect(effectsOf(db, [org.tenant])).resolves.toMatchObject({
          live: 0,
          withdrawn: 1,
          associations: 1,
          ends: 0,
        });
        const audits = await auditsOf(db, org.tenant);
        expect(new Set(audits.map(({ action }) => action))).toEqual(
          new Set([
            "field_support_access_given",
            "field_support_access_withdrawn",
            "field_support_participant_added",
          ]),
        );
        expect(
          audits.find(
            ({ action }) => action === "field_support_access_withdrawn",
          ),
        ).toMatchObject({
          resource_id: org.x,
          details: {
            cause: "membership_ended",
            membership_id: who.assignment,
            legal_entity_id: org.entity,
          },
        });
      });
    });

    it("names the administrator who ended the membership as the one who withdrew the access", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);
        const administrator = await staff(db, org, "admin");
        await save(db, org.finance, adding(org.x, who.worker));
        await expect(
          revoking(db, administrator, who.assignment),
        ).resolves.toMatchObject({ ok: true });
        const audits = await auditsOf(db, org.tenant);
        expect(
          audits.filter(
            ({ action }) => action === "field_support_access_withdrawn",
          ),
        ).toEqual([
          expect.objectContaining({
            user_id: administrator.user,
            resource_id: org.x,
          }),
        ]);

        const { rows } = await db.query(
          "SELECT withdrawn_by FROM authz.assignment_support_grants WHERE membership_id = $1",
          [who.assignment],
        );

        expect(rows).toEqual([{ withdrawn_by: administrator.user }]);
      });
    });

    it("gives access once: a second time changes nothing and keeps who gave it first", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);
        const colleague = await staff(db, org, "finance");
        await grantAllEntities(db, colleague);
        await save(db, org.finance, adding(org.x, who.worker));

        const grants = async () => {
          await role(db, null);

          const { rows } = await db.query<{
            granted_by: string;
            granted_at: Date;
          }>(
            "SELECT granted_by, granted_at FROM authz.assignment_support_grants WHERE membership_id = $1",
            [who.assignment],
          );

          return rows;
        };

        const first = await grants();
        expect(first).toEqual([
          expect.objectContaining({ granted_by: org.finance.user }),
        ]);
        await expect(
          save(db, colleague, adding(org.x, who.worker, { associate: false })),
        ).resolves.toEqual({
          ...BOTH,
          association: "unchanged",
          access: "unchanged",
        });
        await expect(grants()).resolves.toEqual(first);
        await expect(effectsOf(db, [org.tenant])).resolves.toMatchObject({
          live: 1,
          audits: 2,
        });
      });
    });

    it("answers for a live membership only, whatever its grants say", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);
        await save(db, org.finance, adding(org.x, who.worker));

        const allowed = async () => {
          await role(db, null);

          const { rows } = await db.query<{ allowed: string[] }>(
            "SELECT authz.assignment_support_assignments($1) AS allowed",
            [who.assignment],
          );

          return rows[0]?.allowed;
        };

        await expect(allowed()).resolves.toEqual([org.x]);
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [who.assignment],
        );
        await db.query("SET LOCAL session_replication_role = origin");
        await expect(effectsOf(db, [org.tenant])).resolves.toMatchObject({
          live: 1,
        });
        await expect(allowed()).resolves.toEqual([]);
      });
    });

    it("takes an end at 12:00 with a new start at 12:00, and refuses a start at 11:59", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);

        const start = (startsAt: string) =>
          save(
            db,
            org.finance,
            adding(org.x, who.worker, { giveAccess: false, startsAt }),
          );

        await expect(start("2099-01-01T08:00:00Z")).resolves.toMatchObject({
          association: "started",
        });
        const [listed] = (await peopleOf(db, org.finance, org.x)).people;
        await expect(
          save(
            db,
            org.finance,
            ending(org.x, listed?.associations[0]?.participantId ?? "", {
              endsAt: "2099-01-02T12:00:00Z",
            }),
          ),
        ).resolves.toMatchObject({ association: "ended" });

        await expect(start("2099-01-02T11:59:00Z")).resolves.toEqual({
          outcome: "semantic_conflict",
          reason: "already_associated",
        });
        await expect(start("2099-01-02T12:00:00Z")).resolves.toMatchObject({
          association: "started",
        });
        await expect(start("2020-01-01T12:00:00Z")).resolves.toEqual({
          outcome: "invalid",
        });
      });
    });

    it("moves a planned end to an earlier time and to now, never to a later one, and lets the person start again there", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);

        const start = (changes: JsonObject = {}) =>
          save(
            db,
            org.finance,
            adding(org.x, who.worker, { giveAccess: false, ...changes }),
          );

        const associations = async () =>
          (await peopleOf(db, org.finance, org.x)).people[0]?.associations;

        const ENDED = { outcome: "applied", association: "ended" };
        const KEPT = { outcome: "semantic_conflict", reason: "already_ended" };

        await start();
        const participantId = (await associations())?.[0]?.participantId ?? "";

        const end = (changes: JsonObject = {}) =>
          save(db, org.finance, ending(org.x, participantId, changes));

        await expect(
          end({ endsAt: "2099-06-01T12:00:00Z" }),
        ).resolves.toMatchObject(ENDED);

        for (const endsAt of ["2099-07-01T12:00:00Z", "2099-06-01T12:00:00Z"]) {
          await expect(end({ endsAt }), endsAt).resolves.toEqual(KEPT);
        }

        const moved = ending(org.x, participantId, {
          endsAt: "2099-03-01T12:00:00Z",
          reason: "recorded_in_error",
        });

        await expect(save(db, org.finance, moved)).resolves.toMatchObject(
          ENDED,
        );
        await expect(save(db, org.finance, moved)).resolves.toMatchObject({
          outcome: "exact_replay",
          association: "ended",
        });
        await expect(end({ endsAt: "2099-05-01T12:00:00Z" })).resolves.toEqual(
          KEPT,
        );
        const [planned, ...others] = (await associations()) ?? [];
        expect(others).toEqual([]);
        expect(planned?.reason).toBe("recorded_in_error");
        expect(Date.parse(planned?.endsAt ?? "")).toBe(
          Date.parse("2099-03-01T12:00:00Z"),
        );

        await db.query("SAVEPOINT planned");
        await expect(
          start({ startsAt: "2099-03-01T11:59:00Z" }),
        ).resolves.toEqual({
          outcome: "semantic_conflict",
          reason: "already_associated",
        });
        await expect(
          start({ startsAt: "2099-03-01T12:00:00Z" }),
        ).resolves.toMatchObject({ association: "started" });
        await role(db, null);
        await db.query("ROLLBACK TO SAVEPOINT planned");

        await expect(end()).resolves.toMatchObject(ENDED);
        await expect(end()).resolves.toEqual(KEPT);
        await expect(start()).resolves.toMatchObject({
          association: "started",
        });
        await expect(associations()).resolves.toEqual([
          expect.objectContaining({ endsAt: null }),
          expect.objectContaining({
            participantId,
            endsAt: ANY_TIME,
            reason: "no_longer_takes_part",
          }),
        ]);
        await expect(effectsOf(db, [org.tenant])).resolves.toMatchObject({
          associations: 2,
          ends: 3,
          audits: 5,
          receipts: 5,
        });

        const { rows: ends } = await db.query(
          `SELECT a.details ->> 'reason' AS reason,
                  (a.details ->> 'ends_at')::timestamptz = e.ends_at AS same_end,
                  e.ends_at < '2099-01-01' AS now
             FROM public.audit_logs AS a
             LEFT JOIN private.field_support_participant_ends AS e
               ON e.tenant_id = a.tenant_id
              AND e.command_id = (a.details ->> 'command_id')::uuid
              AND e.reason = a.details ->> 'reason'
            WHERE a.tenant_id = $1 AND a.action = 'field_support_participant_ended'
            ORDER BY (a.details ->> 'ends_at')::timestamptz DESC`,
          [org.tenant],
        );

        expect(ends).toEqual([
          { reason: "no_longer_takes_part", same_end: true, now: false },
          { reason: "recorded_in_error", same_end: true, now: false },
          { reason: "no_longer_takes_part", same_end: true, now: true },
        ]);
      });
    });

    it("cancels a planned association without a time, records the right start after it, and refuses an end before the start", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);

        const start = (startsAt: string) =>
          save(
            db,
            org.finance,
            adding(org.x, who.worker, { giveAccess: false, startsAt }),
          );

        await start("2099-02-01T08:00:00Z");
        const [listed] = (await peopleOf(db, org.finance, org.x)).people;
        const participantId = listed?.associations[0]?.participantId ?? "";
        await expect(
          save(
            db,
            org.finance,
            ending(org.x, participantId, { endsAt: "2099-01-31T08:00:00Z" }),
          ),
        ).resolves.toEqual({ outcome: "invalid" });
        await expect(
          save(db, org.finance, ending(org.x, participantId)),
        ).resolves.toMatchObject({ outcome: "applied", association: "ended" });
        const [cancelled] = (await peopleOf(db, org.finance, org.x)).people;
        expect(cancelled?.associations).toHaveLength(1);
        expect(cancelled?.associations[0]?.endsAt).toBe(
          cancelled?.associations[0]?.startsAt,
        );
        await expect(
          save(db, org.finance, ending(org.x, participantId)),
        ).resolves.toMatchObject({ reason: "already_ended" });
        await expect(start("2099-01-01T08:00:00Z")).resolves.toMatchObject({
          outcome: "applied",
          association: "started",
        });
      });
    });

    it.each(["smaller", "larger"])(
      "counts the earliest end for every reader and writer, and of two at one time the one recorded last, with the %s ID on the ended association",
      async (size) => {
        await inTx(db, async () => {
          const org = await peopleOrg(db);
          const party = await partyOf(db, await worker(db, org, "standard"));

          const ids = [randomUUID(), randomUUID()].sort();
          const [endedId, nextId] = size === "smaller" ? ids : ids.toReversed();

          const first = await plantAssociation(
            db,
            org,
            org.x,
            party,
            "2099-01-01T08:00:00Z",
            endedId,
          );

          for (const [endsAt, reason, recordedAt] of [
            ["2099-06-01T12:00:00Z", "no_longer_takes_part", "2026-01-04"],
            ["2099-03-01T12:00:00Z", "recorded_in_error", "2026-01-03"],
            ["2099-03-01T12:00:00Z", "no_longer_takes_part", "2026-01-01"],
            ["2099-09-01T12:00:00Z", "no_longer_takes_part", "2026-01-05"],
          ] as const) {
            await plantEnd(db, org, org.x, first, endsAt, {
              reason,
              recordedAt,
            });
          }

          await db.query("SAVEPOINT direct");
          await expect(
            plantAssociation(
              db,
              org,
              org.x,
              party,
              "2099-03-01T11:59:00Z",
              nextId,
            ),
          ).rejects.toMatchObject({
            message: "field_support_participant_overlap",
          });
          await db.query("ROLLBACK TO SAVEPOINT direct");
          await plantAssociation(
            db,
            org,
            org.x,
            party,
            "2099-03-01T12:00:00Z",
            nextId,
          );

          const { people } = await peopleOf(db, org.finance, org.x);
          expect(people).toHaveLength(1);
          expect(people[0]?.associations).toHaveLength(2);
          const ended = people[0]?.associations[1];
          expect(ended).toMatchObject({
            participantId: first,
            reason: "recorded_in_error",
          });
          expect(Date.parse(ended?.endsAt ?? "")).toBe(
            Date.parse("2099-03-01T12:00:00Z"),
          );
        });
      },
    );

    it("records two ends asked for at once one after the other, and refuses the one that would come later", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const x = await committed(db, () =>
          supportAssignment(db, org, "Assignment X"),
        );

        const participant = await plantAssociation(
          db,
          org,
          x,
          await partyOf(db, await worker(db, org, "standard")),
          "2020-01-01T08:00:00Z",
        );

        const ask = (session: Database, endsAt: string) =>
          callFieldAccounts(
            session,
            org.finance,
            "save_field_support_person",
            saveArguments(org.tenant, {
              action: "end_association",
              support_assignment_id: x,
              participant_id: participant,
              reason: "no_longer_takes_part",
              ends_at: endsAt,
            }),
          );

        await expect(ask(s1, "2099-03-01T12:00:00Z")).resolves.toMatchObject({
          data: { association: "ended" },
        });
        const waiting = ask(s2, "2099-06-01T12:00:00Z");
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toEqual({
          outcome: "semantic_conflict",
          reason: "already_ended",
        });
        await s2.query("COMMIT");
        await expect(effectsOf(db, [org.tenant])).resolves.toMatchObject({
          ends: 1,
          audits: 1,
        });
      });
    });

    it("reads the clock after its wait, so an end that passed meanwhile stays", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const x = await committed(db, () =>
          supportAssignment(db, org, "Assignment X"),
        );

        const participant = await plantAssociation(
          db,
          org,
          x,
          await partyOf(db, await worker(db, org, "standard")),
          "2020-01-01T08:00:00Z",
        );

        const other = await worker(db, org, "standard");

        const { rows } = await db.query<{ soon: string }>(
          "SELECT (clock_timestamp() + interval '5 seconds')::text AS soon",
        );

        const soon = rows[0]?.soon ?? "";
        await plantEnd(db, org, x, participant, soon);

        await callFieldAccounts(
          s1,
          org.finance,
          "save_field_support_person",
          saveArguments(
            org.tenant,
            addRequest(x, other, { give_access: false }),
          ),
        );

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "save_field_support_person",
          saveArguments(org.tenant, {
            action: "end_association",
            support_assignment_id: x,
            participant_id: participant,
            reason: "recorded_in_error",
          }),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);

        const { rows: clock } = await db.query<{ ahead: boolean }>(
          "SELECT clock_timestamp() < $1::timestamptz AS ahead",
          [soon],
        );

        expect(clock).toEqual([{ ahead: true }]);
        await db.query(
          "SELECT pg_sleep(GREATEST(0, extract(epoch FROM $1::timestamptz - clock_timestamp())) + 0.2)",
          [soon],
        );
        await launch(s1, "COMMIT");
        expect((await waiting).data).toEqual({
          outcome: "semantic_conflict",
          reason: "already_ended",
        });
        await s2.query("COMMIT");
        await expect(effectsOf(db, [org.tenant])).resolves.toMatchObject({
          ends: 1,
        });
      });
    });

    it("refuses overlapping associations to every writer, also when triggers are set aside for a restore", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const party = await partyOf(db, await worker(db, org, "standard"));
        const other = await partyOf(db, await worker(db, org, "standard"));

        const first = await plantAssociation(
          db,
          org,
          org.x,
          party,
          "2099-01-01T08:00:00Z",
        );

        const refused = async (
          write: () => Promise<string>,
          message: string,
        ) => {
          for (const mode of ["origin", "replica"]) {
            await db.query("SAVEPOINT direct");
            await db.query(`SET LOCAL session_replication_role = ${mode}`);
            await expect(write(), mode).rejects.toMatchObject({ message });
            await db.query("ROLLBACK TO SAVEPOINT direct");
          }
        };

        await refused(
          () => plantAssociation(db, org, org.x, party, "2099-06-01T08:00:00Z"),
          "field_support_participant_overlap",
        );
        await refused(
          () => plantEnd(db, org, org.x, first, "2098-01-01T08:00:00Z"),
          "field_support_participant_end_before_start",
        );
        await plantAssociation(db, org, org.x, other, "2099-01-01T08:00:00Z");
        await plantAssociation(db, org, org.y, party, "2099-01-01T08:00:00Z");
        await plantEnd(db, org, org.x, first, "2099-01-02T12:00:00Z");
        await refused(
          () => plantAssociation(db, org, org.x, party, "2099-01-02T11:59:00Z"),
          "field_support_participant_overlap",
        );
        await plantAssociation(db, org, org.x, party, "2099-01-02T12:00:00Z");
      });
    });

    it("answers the same command again with what it did, and refuses it for anything else", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);
        const other = await missionary(db, org);
        const command = adding(org.x, who.worker);
        await expect(save(db, org.finance, command)).resolves.toEqual(BOTH);
        await expect(save(db, org.finance, command)).resolves.toEqual({
          ...BOTH,
          outcome: "exact_replay",
        });

        const reused = {
          outcome: "semantic_conflict",
          reason: "command_reused",
        };

        for (const changed of [
          { workerId: other.worker },
          { supportAssignmentId: org.y },
          { giveAccess: false },
          { associate: false },
          { startsAt: "2099-01-01T08:00:00Z" },
        ]) {
          await expect(
            save(db, org.finance, { ...command, ...changed }),
            JSON.stringify(changed),
          ).resolves.toEqual(reused);
        }

        await expect(
          save(
            db,
            org.finance,
            withdrawing(org.x, who.assignment, randomUUID(), {
              commandId: command.commandId,
            }),
          ),
        ).resolves.toEqual(reused);

        const colleague = await staff(db, org, "finance");
        await grantAllEntities(db, colleague);
        await expect(save(db, colleague, command)).resolves.toEqual(reused);
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual({
          ...NOTHING,
          associations: 1,
          live: 1,
          audits: 2,
          receipts: 1,
        });
      });
    });

    it("writes one audit row for each effect, with identities and never a name", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);
        const correlationId = randomUUID();

        const { service } = fieldAccountsFor(db, org.finance, {
          correlationId,
        });

        const command = adding(org.x, who.worker);
        await service.saveSupportPerson(command);
        await service.saveSupportPerson(command);
        const audits = await auditsOf(db, org.tenant);

        const shared = {
          assignment_id: org.finance.assignment,
          legal_entity_id: org.entity,
          command_id: command.commandId,
          correlation_id: correlationId,
        };

        const row = {
          user_id: org.finance.user,
          resource_type: "field_support_assignment",
          resource_id: org.x,
        };

        expect(audits).toEqual([
          {
            ...row,
            action: "field_support_access_given",
            details: { ...shared, membership_id: who.assignment },
          },
          {
            ...row,
            action: "field_support_participant_added",
            details: {
              ...shared,
              party_id: who.party,
              participant_id: ANY_ID,
              starts_at: ANY_TIME,
            },
          },
        ]);
        expect(JSON.stringify(audits)).not.toContain(WORKER_NAME);
      });
    });

    it("answers every foreign, unknown, withheld or malformed identity alike, with no effect", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const foreign = await peopleOrg(db);
        const who = await missionary(db, org);
        const stranger = await missionary(db, foreign);
        await save(db, foreign.finance, adding(foreign.x, stranger.worker));
        const theirs = await peopleOf(db, foreign.finance, foreign.x);

        const participant =
          theirs.people[0]?.associations[0]?.participantId ?? "";

        const administrator = await staff(db, org, "admin");
        const second = await addEntity(db, org.tenant);
        await grantAllEntities(db, administrator);

        const withheld = await supportAssignment(
          db,
          { entity: second, finance: administrator },
          "Withheld",
        );

        const { service } = fieldAccountsFor(db, org.finance);
        await service.listSupportPeople({ supportAssignmentId: org.x });
        const tenants = [org.tenant, foreign.tenant];
        const before = await storedRows(db, tenants);

        const attempts: JsonObject[] = [
          adding(foreign.x, who.worker),
          adding(withheld, who.worker),
          adding(randomUUID(), who.worker),
          adding(org.entity, who.worker),
          adding("' OR 1=1 --", who.worker),
          adding(org.x, stranger.worker),
          adding(org.x, stranger.party),
          adding(org.x, stranger.assignment),
          adding(org.x, who.party),
          adding(org.x, randomUUID()),
          ending(org.x, participant),
          ending(foreign.x, participant),
          ending(org.x, randomUUID()),
          withdrawing(org.x, stranger.assignment, randomUUID()),
          withdrawing(foreign.x, stranger.assignment, randomUUID()),
          withdrawing(org.x, who.assignment, randomUUID()),
          { ...adding(org.x, who.worker), tenantId: foreign.tenant },
          { ...adding(org.x, who.worker), legalEntityId: foreign.entity },
          { ...adding(org.x, who.worker), action: "remove" },
        ];

        for (const body of attempts) {
          await expect(
            service.saveSupportPerson(body),
            JSON.stringify(body),
          ).resolves.toEqual(NOT_FOUND);
        }

        for (const scope of [
          { supportAssignmentId: foreign.x },
          { supportAssignmentId: withheld },
          { supportAssignmentId: randomUUID() },
          { supportAssignmentId: "1" },
          { supportAssignmentId: org.x, before: stranger.party },
          { supportAssignmentId: org.x, before: randomUUID() },
          { supportAssignmentId: org.x, tenantId: foreign.tenant },
          {},
          null,
        ]) {
          await expect(
            service.listSupportPeople(scope),
            JSON.stringify(scope),
          ).resolves.toEqual(NOT_FOUND);
        }

        const crossed = fieldAccountsFor(db, org.finance, {
          tenantId: foreign.tenant,
        }).service;

        await expect(
          crossed.listSupportPeople({ supportAssignmentId: foreign.x }),
        ).resolves.toEqual(NOT_FOUND);
        await expect(
          crossed.saveSupportPerson(adding(foreign.x, stranger.worker)),
        ).resolves.toEqual(NOT_FOUND);
        await expect(storedRows(db, tenants)).resolves.toEqual(before);
      });
    });

    it.each<[string, JsonObject]>([
      [
        "neither association nor access",
        { associate: false, giveAccess: false },
      ],
      ["no word on access", { giveAccess: null }],
      [
        "a start for somebody who is not associated",
        { associate: false, startsAt: "2099-01-01T08:00:00Z" },
      ],
      ["a start that is no time", { startsAt: "tomorrow" }],
      ["a reason for a start", { reason: "recorded_in_error" }],
      ["no command", { commandId: "1" }],
    ])(
      "refuses %s as invalid, before any database call",
      async (_, changes) => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);
          const { service, calls } = fieldAccountsFor(db, org.finance);
          await expect(
            service.saveSupportPerson(
              adding(randomUUID(), randomUUID(), changes),
            ),
          ).resolves.toEqual({ outcome: "invalid" });
          expect(calls).toEqual([]);
        });
      },
    );

    it("holds the same limits in the database", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const id = randomUUID();
        const request = addRequest(org.x, id);

        const end = {
          action: "end_association",
          support_assignment_id: org.x,
          participant_id: id,
          reason: "no_longer_takes_part",
        };

        for (const malformed of [
          null,
          [],
          "add",
          {},
          { ...request, action: "remove" },
          { ...request, action: null },
          { ...request, support_assignment_id: "1" },
          { ...request, support_assignment_id: null },
          { ...request, worker_id: null },
          { ...request, associate: "true" },
          { ...request, give_access: null },
          { ...request, associate: false, give_access: false },
          { ...request, associate: false, starts_at: "2099-01-01T08:00:00Z" },
          { ...request, starts_at: "infinity" },
          { ...request, starts_at: "tomorrow at noonish" },
          { ...request, tenant_id: id },
          { ...end, reason: "bored" },
          { ...end, reason: null },
          { ...end, ends_at: "infinity" },
          { ...end, participant_id: null },
          {
            action: "withdraw_access",
            support_assignment_id: org.x,
            membership_id: null,
            grant_version: randomUUID(),
          },
          {
            action: "withdraw_access",
            support_assignment_id: org.x,
            membership_id: id,
          },
          {
            action: "withdraw_access",
            support_assignment_id: org.x,
            membership_id: id,
            grant_version: "invalid",
          },
        ]) {
          await expect(
            callFieldAccounts(db, org.finance, "save_field_support_person", {
              ...saveArguments(org.tenant, request),
              p_request: malformed === null ? null : JSON.stringify(malformed),
            }),
            JSON.stringify(malformed),
          ).resolves.toMatchObject({ error: { code: "22023" } });
        }

        for (const missing of ["p_command_id", "p_correlation_id"]) {
          await expect(
            callFieldAccounts(db, org.finance, "save_field_support_person", {
              ...saveArguments(org.tenant, request),
              [missing]: null,
            }),
            missing,
          ).resolves.toMatchObject({ error: { code: "22023" } });
        }

        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
    });

    it("lets finance staff manage people, the administrator read them, and nobody else do either", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);
        const administrator = await staff(db, org, "admin");
        await db.query(
          "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
          [administrator.assignment],
        );
        await expect(peopleOf(db, administrator, org.x)).resolves.toMatchObject(
          { people: [] },
        );

        const others = [
          administrator,
          await staff(db, org, "development"),
          await staff(db, org, "member_care"),
          who,
          await signedUp(db, org.tenant, "donor"),
        ];

        for (const other of others) {
          await expect(
            save(db, other, adding(org.x, who.worker)),
          ).resolves.toEqual(NOT_FOUND);
        }

        for (const other of others.slice(1)) {
          await expect(
            fieldAccountsFor(db, other).service.listSupportPeople({
              supportAssignmentId: org.x,
            }),
          ).resolves.toEqual(NOT_FOUND);
        }

        await save(db, org.finance, adding(org.x, who.worker));
        await publish(db, org.finance, org.entity, "activity_only");

        for (const other of [org.finance, ...others.filter((o) => o !== who)]) {
          await expect(ownOf(db, other)).resolves.toEqual(NOT_FOUND);
        }

        await expect(ownOf(db, who)).resolves.toMatchObject({
          outcome: "found",
        });
        await suspend(db, org.tenant);
        await expect(ownOf(db, who)).resolves.toEqual(NOT_FOUND);
      });
    });

    it("asks for a fresh sign-in proof to give or withdraw access, and not to record who takes part", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);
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

        for (const body of [
          adding(org.x, who.worker),
          adding(org.x, who.worker, { associate: false }),
          withdrawing(org.x, who.assignment, randomUUID()),
        ]) {
          await expect(save(db, org.finance, body)).resolves.toMatchObject({
            outcome: "unavailable",
            cause: { hint: "FRESH_PROOF_REQUIRED" },
          });
        }

        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(NOTHING);
        await expect(
          save(
            db,
            org.finance,
            adding(org.x, who.worker, { giveAccess: false }),
          ),
        ).resolves.toEqual({ ...BOTH, access: "unchanged" });
      });
    });

    it("lets no request role near the tables or, but for signed-in people, the commands", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);

        for (const denied of ["anon", "authenticated", "service_role"]) {
          for (const table of PEOPLE_TABLES) {
            for (const sql of [
              `SELECT * FROM ${table}`,
              `INSERT INTO ${table} DEFAULT VALUES`,
              `UPDATE ${table} SET tenant_id = tenant_id`,
              `DELETE FROM ${table}`,
              `TRUNCATE ${table}`,
            ]) {
              await role(db, denied);
              expect((await attempt(db, sql)).code, `${denied}: ${sql}`).toBe(
                "42501",
              );
            }
          }

          for (const internal of [
            "authz.assignment_support_assignments",
            "private.field_support_effective_end",
          ]) {
            await role(db, denied);
            expect(
              (await attempt(db, `SELECT ${internal}(gen_random_uuid())`)).code,
              `${denied}: ${internal}`,
            ).toBe("42501");
          }
        }

        for (const denied of ["anon", "service_role"]) {
          for (const schema of ["public", "tenant_guard"]) {
            for (const sql of [
              `SELECT ${schema}.read_field_support_people('${org.tenant}', gen_random_uuid(), NULL)`,
              `SELECT ${schema}.save_field_support_person('${org.tenant}', '{}', gen_random_uuid(), gen_random_uuid())`,
              `SELECT ${schema}.read_own_support_accounts('${org.tenant}')`,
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

    it("never changes or removes an association or its end, for the owner of the tables either", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const party = await partyOf(db, await worker(db, org, "standard"));

        const participant = await plantAssociation(
          db,
          org,
          org.x,
          party,
          "2099-01-01T08:00:00Z",
        );

        await plantEnd(db, org, org.x, participant, "2099-01-02T08:00:00Z");

        for (const mode of ["origin", "replica"]) {
          for (const table of PEOPLE_TABLES.slice(0, 2)) {
            for (const sql of [
              `UPDATE ${table} SET tenant_id = tenant_id`,
              `DELETE FROM ${table}`,
              `TRUNCATE ${table} CASCADE`,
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
        }
      });
    });

    it("lets one of two people who record the same association at once through", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const x = await committed(db, () =>
          supportAssignment(db, org, "Assignment X"),
        );

        const workerId = await worker(db, org, "standard");
        const request = addRequest(x, workerId, { give_access: false });

        await expect(
          callFieldAccounts(
            s1,
            org.finance,
            "save_field_support_person",
            saveArguments(org.tenant, request),
          ),
        ).resolves.toMatchObject({ data: { association: "started" } });

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "save_field_support_person",
          saveArguments(org.tenant, request),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toEqual({
          outcome: "semantic_conflict",
          reason: "already_associated",
        });
        await s2.query("COMMIT");
        await expect(effectsOf(db, [org.tenant])).resolves.toMatchObject({
          associations: 1,
          audits: 1,
        });
      });
    });

    it("lets a second association wait for the end of the first, then start where it ended", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const x = await committed(db, () =>
          supportAssignment(db, org, "Assignment X"),
        );

        const workerId = await worker(db, org, "standard");

        const first = await plantAssociation(
          db,
          org,
          x,
          await partyOf(db, workerId),
          "2020-01-01T08:00:00Z",
        );

        await expect(
          callFieldAccounts(
            s1,
            org.finance,
            "save_field_support_person",
            saveArguments(org.tenant, {
              action: "end_association",
              support_assignment_id: x,
              participant_id: first,
              reason: "no_longer_takes_part",
            }),
          ),
        ).resolves.toMatchObject({ data: { association: "ended" } });

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "save_field_support_person",
          saveArguments(
            org.tenant,
            addRequest(x, workerId, { give_access: false }),
          ),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toMatchObject({
          outcome: "applied",
          association: "started",
        });
        await s2.query("COMMIT");
        await expect(effectsOf(db, [org.tenant])).resolves.toMatchObject({
          associations: 2,
          ends: 1,
        });
      });
    });

    it("refuses a direct writer who overlaps what another session has just written", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const x = await committed(db, () =>
          supportAssignment(db, org, "Assignment X"),
        );

        const party = await partyOf(db, await worker(db, org, "standard"));
        await plantAssociation(s1, org, x, party, "2099-01-01T08:00:00Z");

        const waiting = (async () => {
          try {
            await plantAssociation(s2, org, x, party, "2099-01-01T08:00:00Z");

            return "stored";
          } catch (error) {
            return readFailure(error).message;
          }
        })();

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toBe(
          "field_support_participant_overlap",
        );
        await s2.query("ROLLBACK");
      });
    });

    it("answers a conflict, not a failure, when one command goes to two legal entities at once", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const x = await committed(db, () =>
          supportAssignment(db, org, "Assignment X"),
        );

        const second = await addEntity(db, org.tenant);
        await grantAllEntities(db, org.finance);

        const z = await committed(db, () =>
          supportAssignment(
            db,
            { entity: second, finance: org.finance },
            "Assignment Z",
          ),
        );

        const workerId = await worker(db, org, "standard");
        const commandId = randomUUID();

        const ask = (session: Database, support: string) =>
          callFieldAccounts(
            session,
            org.finance,
            "save_field_support_person",
            saveArguments(
              org.tenant,
              addRequest(support, workerId, { give_access: false }),
              commandId,
            ),
          );

        await expect(ask(s1, x)).resolves.toMatchObject({
          data: { outcome: "applied" },
        });
        const waiting = ask(s2, z);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toEqual({
          outcome: "semantic_conflict",
          reason: "command_reused",
        });
        await s2.query("COMMIT");
        await expect(effectsOf(db, [org.tenant])).resolves.toMatchObject({
          associations: 1,
        });
      });
    });

    it("answers a legal entity outside the person's scope without waiting for its lock", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org, s1, s2 }) => {
        const second = await addEntity(db, org.tenant);
        const elsewhere = await staff(db, org, "finance");
        users.push(elsewhere.user);
        await grantAllEntities(db, elsewhere);

        const z = await committed(db, () =>
          supportAssignment(
            db,
            { entity: second, finance: elsewhere },
            "Assignment Z",
          ),
        );

        const workerId = await worker(db, org, "standard");

        const ask = (session: Database, who: FieldAccountCaller) =>
          callFieldAccounts(
            session,
            who,
            "save_field_support_person",
            saveArguments(
              org.tenant,
              addRequest(z, workerId, { give_access: false }),
            ),
          );

        await expect(ask(s1, elsewhere)).resolves.toMatchObject({
          data: { outcome: "applied" },
        });
        await s2.query("SET LOCAL lock_timeout = '2s'");
        await expect(ask(s2, org.finance)).resolves.toMatchObject({
          data: { outcome: "not_found" },
          error: null,
        });
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("records nothing for a finance person whose membership ends while their command waits", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const x = await committed(db, () =>
          supportAssignment(db, org, "Assignment X"),
        );

        const administrator = await staff(db, org, "admin");
        users.push(administrator.user);
        const workerId = await worker(db, org, "standard");

        await expect(
          revoking(s1, administrator, org.finance.assignment),
        ).resolves.toMatchObject({ ok: true });

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "save_field_support_person",
          saveArguments(
            org.tenant,
            addRequest(x, workerId, { give_access: false }),
          ),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).error?.code).toBe("42501");
        await s2.query("ROLLBACK");
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("gives no access to a membership that ends meanwhile, also not once it is live again", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const x = await committed(db, () =>
          supportAssignment(db, org, "Assignment X"),
        );

        const who = await missionary(db, org);
        const administrator = await staff(db, org, "admin");
        users.push(who.user, administrator.user);
        await committed(db, () =>
          publish(db, org.finance, org.entity, "activity_only"),
        );

        await expect(
          revoking(s1, administrator, who.assignment),
        ).resolves.toMatchObject({ ok: true });

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "save_field_support_person",
          saveArguments(
            org.tenant,
            addRequest(x, who.worker, { associate: false }),
          ),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toEqual({
          outcome: "blocked",
          reason: "no_login",
        });
        await s2.query("COMMIT");
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(
          REFUSAL_ONLY,
        );

        await role(db, null);

        const { email } = readRow(
          (
            await db.query("SELECT email FROM auth.users WHERE id = $1", [
              who.user,
            ])
          ).rows[0],
        );

        await s1.query("BEGIN");

        const invitation = await asCaller(
          s1,
          administrator,
          `SELECT public.invite_member(p_tenant_id => $1, p_email => $2, p_role => 'missionary',
             p_staff_role => null, p_is_tenant_admin => false, p_reason => 'Back again') AS r`,
          [org.tenant, email],
        );

        expect(invitation).toMatchObject({ ok: true });
        const link = readRow(invitation.rows[0]?.r);

        await expect(
          asCaller(
            s1,
            { user: who.user, tenant: org.tenant, assignment: "" },
            "SELECT public.accept_membership_invitation($1, $2) AS r",
            [link.selector, link.verifier],
            { "x-asym-tenant": org.tenant },
          ),
        ).resolves.toMatchObject({
          ok: true,
          rows: [{ r: { membership_id: who.assignment } }],
        });
        await expect(
          asCaller(s1, who, OWN_READ, [org.tenant]),
        ).resolves.toMatchObject({
          ok: true,
          rows: [{ r: { outcome: "not_found" } }],
        });
        await s1.query("COMMIT");
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("denies the next read after a withdrawal that committed while a read ran", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org, s1, s2 }) => {
        const x = await committed(db, () =>
          supportAssignment(db, org, "Assignment X"),
        );

        const who = await missionary(db, org);
        users.push(who.user);
        await committed(db, () =>
          publish(db, org.finance, org.entity, "activity_only"),
        );
        await callFieldAccounts(
          s1,
          org.finance,
          "save_field_support_person",
          saveArguments(org.tenant, addRequest(x, who.worker)),
        );
        await s1.query("COMMIT");
        await s1.query("BEGIN");
        await expect(
          committed(db, () => asCaller(db, who, OWN_READ, [org.tenant])),
        ).resolves.toMatchObject({ rows: [{ r: { outcome: "found" } }] });

        const version = await reviewedGrant(s1, org.finance, x, who.assignment);

        const reading = asCaller(
          s2,
          who,
          `SELECT public.read_own_support_accounts($1) AS r FROM pg_sleep(0.5)`,
          [org.tenant],
        );

        await callFieldAccounts(
          s1,
          org.finance,
          "save_field_support_person",
          saveArguments(org.tenant, {
            action: "withdraw_access",
            support_assignment_id: x,
            membership_id: who.assignment,
            grant_version: version,
          }),
        );
        await s1.query("COMMIT");
        const during = await reading;
        expect(during.ok).toBe(true);
        await expect(
          asCaller(s2, who, OWN_READ, [org.tenant]),
        ).resolves.toMatchObject({ rows: [{ r: { outcome: "not_found" } }] });
        await s2.query("COMMIT");
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it.each(["REPEATABLE READ", "SERIALIZABLE"])(
      "refuses to save in %s, where it could miss what another session did",
      async (level) => {
        await db.query(`BEGIN ISOLATION LEVEL ${level}`);

        try {
          const org = await oneEntityTenant(db);
          await expect(
            callFieldAccounts(
              db,
              org.finance,
              "save_field_support_person",
              saveArguments(org.tenant, addRequest(randomUUID(), randomUUID())),
            ),
          ).resolves.toMatchObject({ error: { code: "25001" } });
        } finally {
          await db.query("ROLLBACK");
        }
      },
    );

    it("reads one missionary's 50 grants among 100,000 by the index of the membership", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);
        await role(db, null);
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          `INSERT INTO authz.assignment_support_grants
             (tenant_id, membership_id, legal_entity_id, support_assignment_id, granted_at, granted_by)
           SELECT $1, CASE WHEN n <= 50 THEN $2::uuid ELSE md5('m' || n / 50)::uuid END,
                  $3, md5('s' || n)::uuid, now(), $4
             FROM generate_series(1, 100000) AS n`,
          [org.tenant, who.assignment, org.entity, org.finance.user],
        );
        await db.query("SET LOCAL session_replication_role = origin");
        await db.query("ANALYZE authz.assignment_support_grants");

        const body = readText(
          readRow(
            (
              await db.query(
                "SELECT prosrc FROM pg_proc WHERE oid = 'authz.assignment_support_assignments(uuid)'::regprocedure",
              )
            ).rows[0],
          ).prosrc,
        );

        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);
        await role(db, "tenant_guard");

        const { rows } = await db.query(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ${body.replaceAll("p_membership_id", `'${who.assignment}'::uuid`)}`,
        );

        const plan = rows
          .map((row) => readText(readRow(row)["QUERY PLAN"]))
          .join("\n");

        expect(plan).toContain("assignment_support_grants_once_key");
        expect(plan).not.toContain("Seq Scan on assignment_support_grants");

        const found = await db.query<{ n: number }>(
          "SELECT cardinality(authz.assignment_support_assignments($1)) AS n",
          [who.assignment],
        );

        expect(found.rows[0]?.n).toBe(50);
      });
    });

    it("gives a new sign-in no missionary membership by itself, and an invited missionary exactly one", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const administrator = await staff(db, org, "admin");
        const invited = await person(db, org);

        const memberships = async () => {
          await role(db, null);

          const { rows } = await db.query<{ role: string; tenant_id: string }>(
            "SELECT role::text, tenant_id FROM authz.memberships WHERE user_id = $1",
            [invited.user],
          );

          return rows;
        };

        await expect(memberships()).resolves.toEqual([]);

        const profiles = await db.query(
          "SELECT id FROM public.profiles WHERE id = $1",
          [invited.user],
        );

        expect(profiles.rows).toHaveLength(1);

        const invitation = await asCaller(
          db,
          administrator,
          `SELECT public.invite_worker(p_tenant_id => $1, p_email => $2, p_party_id => null,
             p_display_name => 'New worker', p_legal_name => 'New Worker', p_real_country => null,
             p_precise_location => null, p_legal_entity_id => null, p_reason => 'New field worker') AS r`,
          [org.tenant, invited.email],
        );

        expect(invitation).toMatchObject({ ok: true });
        await expect(memberships()).resolves.toEqual([]);
        const link = readRow(invitation.rows[0]?.r);

        await expect(
          asCaller(
            db,
            { user: invited.user, tenant: org.tenant, assignment: "" },
            "SELECT public.accept_membership_invitation($1, $2) AS r",
            [link.selector, link.verifier],
            { "x-asym-tenant": org.tenant },
          ),
        ).resolves.toMatchObject({ ok: true });
        await expect(memberships()).resolves.toEqual([
          { role: "missionary", tenant_id: org.tenant },
        ]);
      });
    });

    it("gives the routes and the service the same answers, never stored by a cache", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);
        await publish(db, org.finance, org.entity, "activity_only");
        signInMissionary(who);
        const none = await readOwn();
        expect(none.status).toBe(200);
        await expect(none.json()).resolves.toEqual({ state: "not_found" });

        signIn(org.finance);
        const command = adding(org.x, who.worker);
        const saved = await send(command);
        expect(saved.status).toBe(200);
        expect(saved.headers.get("cache-control")).toBe("private, no-store");
        const body: unknown = await saved.json();
        expect(supportPersonSavedSchema.parse(body)).toEqual(body);
        expect(body).toEqual(BOTH);
        await expect((await send(command)).json()).resolves.toEqual({
          ...BOTH,
          outcome: "exact_replay",
        });

        const listed = await read(`supportAssignmentId=${org.x}`);
        expect(listed.status).toBe(200);
        expect(listed.headers.get("cache-control")).toBe("private, no-store");
        const page: unknown = await listed.json();
        expect(supportPeopleAnswerSchema.parse(page)).toEqual(page);
        expect(page).toMatchObject({ people: [{ personId: who.party }] });

        signInMissionary(who);
        const own = await readOwn();
        expect(own.status).toBe(200);
        expect(own.headers.get("cache-control")).toBe("private, no-store");
        const accounts: unknown = await own.json();
        expect(ownSupportAccountsAnswerSchema.parse(accounts)).toEqual(
          accounts,
        );
        expect(accounts).toMatchObject({
          state: "found",
          accounts: [{ status: "not_started" }],
        });
      });
    });

    it("tells the person in plain words why nothing changed", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);
        const noLogin = await worker(db, org, "standard");
        signIn(org.finance);

        const refusal = async (body: JsonObject) => {
          const response = await send(body);

          return {
            status: response.status,
            body: readRow(await response.json()),
          };
        };

        await expect(
          refusal(adding(org.x, noLogin, { associate: false })),
        ).resolves.toMatchObject({
          status: 409,
          body: {
            code: "no_login",
            error:
              "This person has no active missionary sign-in here, so access wasn’t given.",
          },
        });
        await send(adding(org.x, who.worker));
        await expect(refusal(adding(org.x, who.worker))).resolves.toMatchObject(
          {
            status: 409,
            body: {
              code: "already_associated",
              error:
                "This person already has an association in that time. End it first, or start the new one after it ends.",
            },
          },
        );
        await expect(
          refusal(
            adding(org.x, noLogin, {
              giveAccess: false,
              startsAt: "2020-01-01T08:00:00Z",
            }),
          ),
        ).resolves.toMatchObject({
          status: 400,
          body: {
            code: "invalid",
            error:
              "Check your answers, then try again. If you chose a time, it may have passed: choose a later one, or leave it empty for now.",
          },
        });
      });
    });

    it("stops everyone without the right at the routes, before any database call, and answers unknown identities alike", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);
        const query = `supportAssignmentId=${org.x}`;
        const sessions = scopedClient.mock.calls.length;
        signIn(await staff(db, org, "development"), "development");
        expect((await read(query)).status).toBe(403);
        expect((await send(adding(org.x, who.worker))).status).toBe(403);
        expect((await readOwn()).status).toBe(403);
        signInMissionary(who);
        expect((await read(query)).status).toBe(403);
        expect((await send(adding(org.x, who.worker))).status).toBe(403);
        requests.select(null);
        expect((await read(query)).status).toBe(401);
        expect((await send(adding(org.x, who.worker))).status).toBe(401);
        expect((await readOwn()).status).toBe(401);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);

        const administrator = await staff(db, org, "admin");
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
          [administrator.assignment],
        );
        signedIn = administrator;
        requests.select({
          ...fieldAccountCallerOf(administrator, "admin"),
          staffRole: "development",
        });
        expect((await read(query)).status).toBe(200);
        const reading = scopedClient.mock.calls.length;
        expect((await send(adding(org.x, who.worker))).status).toBe(403);
        expect(scopedClient).toHaveBeenCalledTimes(reading);

        signIn(org.finance);
        const said = new Set<string>();

        for (const response of [
          await read(`supportAssignmentId=${randomUUID()}`),
          await read("supportAssignmentId=1"),
          await read(`${query}&${query}`),
          await read(`${query}&tenantId=${org.tenant}`),
          await send(adding(randomUUID(), who.worker)),
          await send(adding(org.x, randomUUID())),
        ]) {
          expect(response.status).toBe(404);

          const { requestId: _requestId, ...body } = readRow(
            await response.json(),
          );

          said.add(JSON.stringify(body));
        }

        expect([...said]).toEqual([
          JSON.stringify({
            code: "not_permitted_or_not_found",
            error:
              "This support assignment or person wasn’t found. Use Refresh, then try again.",
          }),
        ]);
      });
    });

    it("runs the rollback on empty tables only, and forward again gives the same catalog", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);

        const rightsOf = async (membership: string) => {
          await role(db, null);

          const { rows } = await db.query<{ rights: string[] }>(
            "SELECT authz.assignment_capabilities($1) AS rights",
            [membership],
          );

          return rows[0]?.rights ?? [];
        };

        const financeRights = await rightsOf(org.finance.assignment);
        const undo = aroundDonorMoves("20270357366785_al1144_live_balance.sql");

        for (const later of undo.before) {
          await db.query(insideOneTransaction(later));
        }

        await db.query(donorMoves.back);

        for (const later of undo.after) {
          await db.query(insideOneTransaction(later));
        }

        await db.query(insideOneTransaction(`rollback_${NEXT_MIGRATION}`));
        await db.query(insideOneTransaction(`rollback_${FINANCE_APPROVALS}`));
        await db.query("SAVEPOINT filled");
        await save(db, org.finance, adding(org.x, who.worker));
        await role(db, null);
        await expect(
          db.query(insideOneTransaction(`rollback_${MIGRATION}`)),
        ).rejects.toMatchObject({ code: "23514" });
        await db.query("ROLLBACK TO SAVEPOINT filled");

        const catalog = await catalogOf(db);
        await db.query(insideOneTransaction(`rollback_${MIGRATION}`));
        await expect(rightsOf(org.finance.assignment)).resolves.not.toContain(
          "field_accounts.manage_people",
        );
        await expect(rightsOf(who.assignment)).resolves.toEqual([
          "partners.add",
        ]);

        const { rows } = await db.query(
          `SELECT p.oid::regprocedure::text AS found FROM pg_proc AS p
            WHERE p.proname IN ('read_field_support_people', 'save_field_support_person', 'read_own_support_accounts',
                                'assignment_support_assignments', 'check_field_support_intervals',
                                'field_support_effective_end',
                                'withdraw_support_access_with_membership')
           UNION ALL
           SELECT to_regclass(name)::text FROM unnest($1::text[]) AS name WHERE to_regclass(name) IS NOT NULL
           UNION ALL
           SELECT tgname FROM pg_trigger WHERE tgname = 'authz_memberships_withdraw_support_access'`,
          [PEOPLE_TABLES],
        );

        expect(rows).toEqual([]);
        await db.query(insideOneTransaction(MIGRATION));
        await expect(catalogOf(db)).resolves.toEqual(catalog);
        await db.query(insideOneTransaction(FINANCE_APPROVALS));
        await db.query(insideOneTransaction(NEXT_MIGRATION));

        for (const later of filesFrom(
          "20270357366785_al1144_live_balance.sql",
        )) {
          await db.query(insideOneTransaction(later));
        }

        await expect(rightsOf(org.finance.assignment)).resolves.toEqual(
          financeRights,
        );
        await expect(rightsOf(who.assignment)).resolves.toEqual([
          "expenses.submit_own",
          "field_accounts.view_own",
          "partners.add",
        ]);
      });
    });
  },
);
