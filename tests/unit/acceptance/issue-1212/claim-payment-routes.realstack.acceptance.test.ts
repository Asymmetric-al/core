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
  onTestFinished,
  test,
  vi,
} from "vitest";
import { z } from "zod";
import {
  GET as listRoute,
  POST as recordRoute,
} from "../../../../packages/api/src/field-accounts/reimbursements";
import {
  packageSavedSchema,
  paymentSavedSchema,
  reimbursementPackagesAnswerSchema,
  reimbursementsAnswerSchema,
} from "../../../../packages/api/src/field-accounts/reimbursements/answer";
import { GET as downloadRoute } from "../../../../packages/api/src/field-accounts/reimbursements/download";
import {
  GET as packagesRoute,
  POST as prepareRoute,
} from "../../../../packages/api/src/field-accounts/reimbursements/packages";
import { POST as releaseRoute } from "../../../../packages/api/src/field-accounts/reimbursements/release";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import { addEntity } from "../issue-1041/accounting-doorway-harness";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { claimOrg, claimantFor } from "../issue-1184/expense-claim-harness";
import { named } from "../issue-1184/expense-program-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  approvedExpense,
  correcting,
  handedOver,
  packages,
  paying,
  prepare,
  prepared,
  preparing,
  record,
  recorded,
  reimbursements,
  release,
  releasing,
  returning,
} from "./claim-payment-harness";

vi.hoisted(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
});

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const ALREADY_RECORDED =
  "This is already recorded: a payment to this person, or money that came back from this payment, has this reference. If this is another one, give it its own reference.";

const dayName = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });

const refusalSchema = z.object({
  code: z.string(),
  error: z.string(),
  overpaidMinor: z.number().optional(),
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1212 and AL-1214: the routes of reimbursements, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    let signedIn: FieldAccountCaller | null = null;

    let auditIsDown = false;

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

    const recordDownload = async (request: Request) => {
      expect(request.headers.get("apikey")).toBe("service-key");
      const args = readRow(await request.json());
      await role(db, "service_role");

      const written = auditIsDown
        ? { ok: false, rows: [], code: "57014" }
        : await attempt(
            db,
            `SELECT public.record_export_audit($1, $2, $3, $4, $5, $6, $7, $8) AS id`,
            [
              args.p_membership_id,
              args.p_actor_user_id,
              args.p_action,
              args.p_resource_type,
              args.p_resource_id,
              args.p_details,
              args.p_ip_address,
              args.p_user_agent,
            ],
          );

      return written.ok
        ? Response.json(readRow(written.rows[0]).id)
        : Response.json(
            { code: written.code, message: "refused" },
            { status: 400 },
          );
    };

    const signIn = (who: FieldAccountCaller) => {
      signedIn = who;
      requests.select(fieldAccountCallerOf(who, "finance"));
    };

    const PAGE =
      "https://admin.example.test/api/admin/field-accounts/reimbursements";

    const get = async (
      handler: typeof listRoute,
      query: string,
      headers: Record<string, string> = {},
    ) =>
      await handler(
        new NextRequest(`${PAGE}${query}`, {
          headers: { ...requests.headers(), ...headers },
        }),
      );

    const post = async (handler: typeof recordRoute, body: JsonObject) =>
      await handler(
        new NextRequest(PAGE, {
          method: "POST",
          headers: {
            ...requests.headers(),
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );

    const refusal = async (handler: typeof recordRoute, body: JsonObject) => {
      const response = await post(handler, body);
      const { code, error } = refusalSchema.parse(await response.json());

      return [response.status, code, error];
    };

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(() => {
      const asCaller = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
        const request = new Request(input, init);

        return await (request.url.endsWith("/rest/v1/rpc/record_export_audit")
          ? recordDownload(request)
          : asCaller(request));
      });
    });

    afterAll(async () => {
      await db.end();
    });

    it("answers another organization's, another legal entity's, unknown and malformed IDs alike, with no effect", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const foreign = await claimOrg(db);
        const ours = await approvedExpense(db, org);
        const theirs = await approvedExpense(db, foreign);
        const theirPackage = await handedOver(db, foreign, [theirs.amountId]);

        const theirPayment = await recorded(
          db,
          foreign.finance,
          paying(foreign, { [theirs.amountId]: 13_742 }),
        );

        const ourPackage = await handedOver(db, org, [ours.amountId]);

        const ourPayment = await recorded(
          db,
          org.finance,
          paying(org, { [ours.amountId]: 100 }),
        );

        const open = await approvedExpense(db, org);
        const openPackage = await prepared(db, org, [open.amountId]);
        const second = await addEntity(db, org.tenant);
        const elsewhere = await staff(db, org, "finance");
        await role(db, null);
        await db.query(
          "DELETE FROM authz.assignment_legal_entity_grants WHERE assignment_id = $1",
          [elsewhere.assignment],
        );
        await db.query(
          `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope, legal_entity_id)
           VALUES ($1, $2, 'legal_entity', $3)`,
          [org.tenant, elsewhere.assignment, second],
        );
        const before = await storedRows(db, [org.tenant, foreign.tenant]);
        const unknown = randomUUID();

        for (const id of [theirs.amountId, unknown, "nothing"]) {
          await expect(
            prepare(db, org.finance, preparing(org, [id])),
          ).resolves.toEqual(NOT_FOUND);
          await expect(
            record(db, org.finance, paying(org, { [id]: 100 })),
          ).resolves.toEqual(NOT_FOUND);
          await expect(
            record(
              db,
              org.finance,
              paying(org, { [ours.amountId]: 100, [id]: 100 }),
            ),
          ).resolves.toEqual(NOT_FOUND);
          await expect(
            record(db, org.finance, returning(org, ourPayment, { [id]: 100 })),
          ).resolves.toEqual(NOT_FOUND);
        }

        for (const id of [theirPackage, unknown, "nothing"]) {
          await expect(
            release(db, org.finance, releasing(org, id)),
          ).resolves.toEqual(NOT_FOUND);
          await expect(
            fieldAccountsFor(db, org.finance).service.listReimbursementPackages(
              { packageId: id },
            ),
          ).resolves.toEqual(NOT_FOUND);
          await expect(
            fieldAccountsFor(db, org.finance).service.listReimbursementPackages(
              { before: id },
            ),
          ).resolves.toEqual(NOT_FOUND);
        }

        for (const id of [theirPayment, unknown, "nothing"]) {
          await expect(
            record(
              db,
              org.finance,
              returning(org, id, { [ours.amountId]: 100 }),
            ),
          ).resolves.toEqual(NOT_FOUND);
          await expect(
            record(db, org.finance, correcting(id)),
          ).resolves.toEqual(NOT_FOUND);
        }

        for (const before_ of [theirs.amountId, unknown, "nothing"]) {
          await expect(
            fieldAccountsFor(db, org.finance).service.listReimbursements({
              section: "waiting",
              before: before_,
            }),
          ).resolves.toEqual(NOT_FOUND);
          await expect(
            fieldAccountsFor(db, org.finance).service.listReimbursements({
              with: before_,
            }),
          ).resolves.toEqual(NOT_FOUND);
        }

        for (const entity of [foreign.entity, second, unknown]) {
          await expect(
            prepare(db, org.finance, preparing({ entity }, [ours.amountId])),
          ).resolves.toEqual(NOT_FOUND);
        }

        await expect(
          prepare(db, elsewhere, preparing(org, [ours.amountId])),
        ).resolves.toEqual(NOT_FOUND);
        await expect(
          release(db, elsewhere, releasing(org, ourPackage)),
        ).resolves.toEqual(NOT_FOUND);
        await expect(
          record(db, elsewhere, paying(org, { [ours.amountId]: 1 })),
        ).resolves.toEqual(NOT_FOUND);
        await expect(
          record(db, elsewhere, correcting(ourPayment)),
        ).resolves.toEqual(NOT_FOUND);

        for (const scope of [{ section: "waiting" }, { with: ours.amountId }]) {
          await expect(
            fieldAccountsFor(db, elsewhere).service.listReimbursements(scope),
          ).resolves.toEqual(NOT_FOUND);
        }

        await expect(
          reimbursements(db, org.finance, "waiting"),
        ).resolves.toMatchObject({ amounts: [{ amountId: ours.amountId }] });

        const own = await packages(db, org.finance);
        expect(own.packages.map(({ packageId }) => packageId)).toEqual([
          openPackage,
        ]);
        expect.soft((await packages(db, elsewhere)).packages).toEqual([]);
        const here = { "sec-fetch-site": "same-origin" };

        for (const packageId of [openPackage, ourPackage]) {
          await expect(
            packages(db, org.finance, { packageId }),
          ).resolves.toMatchObject({ packages: [{ packageId }] });

          for (const scope of [{ packageId }, { before: packageId }]) {
            const read = await fieldAccountsFor(
              db,
              elsewhere,
            ).service.listReimbursementPackages(scope);

            expect.soft(read, JSON.stringify(scope)).toEqual(NOT_FOUND);
          }

          signIn(elsewhere);

          const file = await get(
            downloadRoute,
            `?packageId=${packageId}`,
            here,
          );

          expect.soft(file.status, `file of ${packageId}`).toBe(404);
        }

        await expect(
          fieldAccountsFor(db, org.finance, {
            tenantId: foreign.tenant,
          }).service.recordReimbursementPayment(correcting(theirPayment)),
        ).resolves.toEqual(NOT_FOUND);

        const { "public.audit_logs": audits, ...after } = await storedRows(db, [
          org.tenant,
          foreign.tenant,
        ]);

        const { "public.audit_logs": auditsBefore, ...rowsBefore } = before;
        expect(after).toEqual(rowsBefore);
        expect(audits).toBe(auditsBefore);
      });
    });

    it("answers finance staff through the routes, never stored by a cache, and in plain words when nothing happened", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        await named(db, org.claimant.user, "Ada Field");
        const { amountId } = await approvedExpense(db, org);
        signIn(org.finance);

        const ready = await get(listRoute, "?section=ready");
        expect(ready.status).toBe(200);
        expect(ready.headers.get("cache-control")).toBe("private, no-store");
        expect(
          reimbursementsAnswerSchema
            .parse(await ready.json())
            .amounts.map((one) => one.amountId),
        ).toEqual([amountId]);
        expect((await get(listRoute, "?section=paid")).status).toBe(404);
        expect((await get(listRoute, "")).status).toBe(404);
        expect(
          (await get(listRoute, `?section=ready&with=${amountId}`)).status,
        ).toBe(404);

        const alone = await get(listRoute, `?with=${amountId}`);
        expect(
          reimbursementsAnswerSchema.parse(await alone.json()),
        ).toMatchObject({ amounts: [], hasMore: false });

        await expect(
          refusal(prepareRoute, preparing(org, [randomUUID()])),
        ).resolves.toEqual([
          404,
          "not_permitted_or_not_found",
          "One of these expenses wasn’t found. Reload the page and try again.",
        ]);

        const made = await post(prepareRoute, preparing(org, [amountId]));
        expect(made.status).toBe(200);
        const { packageId } = packageSavedSchema.parse(await made.json());
        const listed = await get(packagesRoute, "");
        expect(
          reimbursementPackagesAnswerSchema
            .parse(await listed.json())
            .packages.map((one) => one.packageId),
        ).toEqual([packageId]);

        await expect(
          refusal(releaseRoute, releasing(org, packageId, { handedTo: " " })),
        ).resolves.toEqual([
          400,
          "invalid",
          "Check your answers, then try again. A name or reference has at most 200 characters, on one line.",
        ]);
        await expect(
          refusal(
            releaseRoute,
            releasing(org, packageId, { handedOn: "0026-12-28" }),
          ),
        ).resolves.toEqual([
          409,
          "day_before_expense",
          "This day is before the money was spent. Check the year, then choose the day of the expense or a later one.",
        ]);
        const handed = await post(releaseRoute, releasing(org, packageId));
        expect(handed.status).toBe(200);
        await expect(
          refusal(releaseRoute, releasing(org, packageId)),
        ).resolves.toEqual([
          409,
          "stale",
          "This package, or an expense in it, was already handed over. Nothing was saved. Look at what it says now.",
        ]);

        const body = paying(
          org,
          { [amountId]: 13_742 },
          { reference: "Check 1042" },
        );

        const paid = await post(recordRoute, body);
        expect(paid.status).toBe(200);
        expect(paid.headers.get("cache-control")).toBe("private, no-store");
        const saved = paymentSavedSchema.parse(await paid.json());
        expect(saved.outcome).toBe("applied");

        await expect(
          refusal(
            recordRoute,
            paying(org, { [amountId]: 13_742 }, { reference: "Check 1042" }),
          ),
        ).resolves.toEqual([409, "already_recorded", ALREADY_RECORDED]);

        const along = await approvedExpense(db, org);
        await handedOver(db, org, [along.amountId]);
        await expect(
          refusal(
            recordRoute,
            paying(
              org,
              { [along.amountId]: 13_742 },
              { reference: "Check 1042", happenedOn: org.today },
            ),
          ),
        ).resolves.toEqual([
          409,
          "recorded_for_another",
          `A payment to this person with this reference is already recorded for Corner Hardware, ${dayName(org.today)}. If it covered more expenses, correct that record first, then record all of them together. If this is another payment, give it its own reference.`,
        ]);

        const back = () =>
          returning(
            org,
            saved.recordId,
            { [amountId]: 5000 },
            { reference: "Return 77" },
          );

        const cameBack = await post(recordRoute, back());
        expect(cameBack.status).toBe(200);
        const backSaved = paymentSavedSchema.parse(await cameBack.json());
        await expect(refusal(recordRoute, back())).resolves.toEqual([
          409,
          "already_recorded",
          ALREADY_RECORDED,
        ]);
        await recorded(db, org.finance, correcting(backSaved.recordId));

        const twice = await post(
          recordRoute,
          paying(org, { [amountId]: 13_742 }),
        );

        expect(twice.status).toBe(409);
        expect(refusalSchema.parse(await twice.json())).toEqual({
          code: "more_than_owed",
          error:
            "This is more than what is still owed. Nothing was saved. Check the amounts, or record the rest as an overpayment.",
          overpaidMinor: 13_742,
        });
        await expect(
          refusal(recordRoute, { ...body, reference: "Another" }),
        ).resolves.toEqual([
          409,
          "command_reused",
          "This request was already used for something else. Reload the page and try again.",
        ]);
        await expect(
          refusal(recordRoute, correcting(randomUUID())),
        ).resolves.toEqual([
          404,
          "not_permitted_or_not_found",
          "This payment or expense wasn’t found. Reload the page and try again.",
        ]);

        requests.select(null);
        expect((await post(recordRoute, body)).status).toBe(401);
      });
    });

    it("downloads a package as often as somebody asks, records each download, and hands nothing over", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        await role(db, null);
        await db.query(
          "UPDATE public.parties SET display_name = $2 WHERE id = $1",
          [org.claimant.party, '=HYPERLINK("x")'],
        );
        const hidden = await claimantFor(db, org);
        await role(db, null);
        await db.query(
          "UPDATE public.parties SET security_level = 'restricted', display_name = 'Real Name', public_alias = 'Worker 7' WHERE id = $1",
          [hidden.party],
        );
        const first = await approvedExpense(db, org);

        const second = await approvedExpense(
          db,
          org,
          { amountMinor: 5 },
          hidden,
        );

        const packageId = await prepared(db, org, [
          first.amountId,
          second.amountId,
        ]);

        const before = await storedRows(db, [org.tenant]);
        signIn(org.finance);
        const query = `?packageId=${packageId}`;
        const here = { "sec-fetch-site": "same-origin" };

        for (let time = 0; time < 2; time += 1) {
          const file = await get(downloadRoute, query, here);
          expect(file.status).toBe(200);
          expect(Object.fromEntries(file.headers)).toMatchObject({
            "cache-control": "private, no-store",
            "content-disposition":
              'attachment; filename="reimbursement-package-1.csv"',
            "content-type": "text/csv; charset=utf-8",
            "x-content-type-options": "nosniff",
          });

          const [head, ...lines] = (await file.text())
            .replace(/^\uFEFF/u, "")
            .trimEnd()
            .split("\r\n");

          expect(head).toBe(
            '"Package","Legal entity","Payee","Person ID","Amount","Currency","Expense day","Expense ID"',
          );
          expect(lines).toHaveLength(2);
          expect(lines.join("\n")).toContain(
            `"'=HYPERLINK(""x"")","${org.claimant.party}","137.42","USD","${org.today}","${first.amountId}"`,
          );
          expect(lines.join("\n")).toContain(
            `"Worker 7","${hidden.party}","0.05","USD"`,
          );
          expect(lines.join("\n")).not.toMatch(/Real Name|clinic|Hardware/u);
        }

        await expect(storedRows(db, [org.tenant])).resolves.toEqual({
          ...before,
          "public.audit_logs": (before["public.audit_logs"] ?? 0) + 2,
        });
        expect((await get(downloadRoute, query)).status).toBe(403);
        expect(
          (
            await get(downloadRoute, query, {
              "sec-fetch-site": "cross-site",
            })
          ).status,
        ).toBe(403);
        expect(
          (await get(downloadRoute, `?packageId=${randomUUID()}`, here)).status,
        ).toBe(404);
        expect((await get(downloadRoute, "", here)).status).toBe(404);

        auditIsDown = true;
        onTestFinished(() => {
          auditIsDown = false;
        });
        const unrecorded = await get(downloadRoute, query, here);
        expect(unrecorded.status).toBe(503);
        await expect(unrecorded.text()).resolves.not.toContain("137.42");
      });
    });

    it("gives no file of a package with an expense that another package handed over, and still gives the file that was handed over", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const both = await approvedExpense(db, org);
        const only = await approvedExpense(db, org, { amountMinor: 2500 });
        const handed = await prepared(db, org, [both.amountId]);

        const overtaken = await prepared(db, org, [
          both.amountId,
          only.amountId,
        ]);

        signIn(org.finance);

        const fileOf = async (packageId: string) =>
          await get(downloadRoute, `?packageId=${packageId}`, {
            "sec-fetch-site": "same-origin",
          });

        expect((await fileOf(overtaken)).status).toBe(200);
        await release(db, org.finance, releasing(org, handed));
        const before = await storedRows(db, [org.tenant]);

        const refused = await fileOf(overtaken);
        expect(refused.status).toBe(409);
        expect(refused.headers.get("content-disposition")).toBeNull();
        expect(refused.headers.get("cache-control")).toBe("private, no-store");
        expect(refusalSchema.parse(await refused.json())).toEqual({
          code: "stale",
          error:
            "This package can’t be downloaded now. Refresh the page and try again.",
        });
        await expect(storedRows(db, [org.tenant])).resolves.toEqual(before);

        const read = await get(packagesRoute, `?packageId=${overtaken}`);
        expect(read.status).toBe(409);
        expect(refusalSchema.parse(await read.json()).code).toBe("stale");
        await expect(
          callFieldAccounts(db, org.finance, "read_reimbursement_packages", {
            p_tenant_id: org.tenant,
            p_package_id: overtaken,
            p_before: null,
          }),
        ).resolves.toEqual({ data: { outcome: "stale" }, error: null });
        expect((await packages(db, org.finance)).packages).toEqual([]);

        const again = await fileOf(handed);
        expect(again.status).toBe(200);
        await expect(again.text()).resolves.toContain(both.amountId);

        const alone = await fileOf(await prepared(db, org, [only.amountId]));
        expect(alone.status).toBe(200);
        await expect(alone.text()).resolves.not.toContain(both.amountId);
      });
    });
  },
);
