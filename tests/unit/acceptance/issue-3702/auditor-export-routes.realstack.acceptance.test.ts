import { createHash } from "node:crypto";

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

import { GET } from "../../../../packages/api/src/admin/accounting/auditor-export";
import {
  AUDITOR_EXPORT_DIGEST_HEADER,
  AUDITOR_EXPORT_FAULT_WORDS,
  AUDITOR_EXPORT_REFUSED,
} from "../../../../packages/api/src/admin/accounting/auditor-export-answer";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import { readBack } from "../../packages/api/accounting/auditor-export-reader";
import { callerOf } from "../issue-1041/accounting-doorway-harness";
import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import { neighbourOf } from "../issue-1086/bank-evidence-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { LINES } from "./accounting-entries-harness";
import { act, month } from "./accounting-periods-harness";
import { YEAR, callExport, closedYear, made } from "./auditor-export-harness";
import { fillSlots } from "./hard-close-harness";
import { behindTheGuards } from "./restore-check-harness";

vi.hoisted(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
});

const ROUTE = "https://admin.example.test/api/admin/accounting/auditor-export";

const FROM_THE_PAGE = { "sec-fetch-site": "same-origin" };

const AUDIT = "/rest/v1/rpc/record_export_audit";

type ClosedYear = Awaited<ReturnType<typeof closedYear>>;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the auditor's export of a closed year through the route",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;
    let signedIn: Staff | null = null;
    let auditIsDown = false;
    let beforePart: ((part: string) => Promise<void>) | null = null;

    const caller = staffRequests("caller-token", async (url, request) => {
      if (!signedIn) {
        throw new Error("Select a staff member first");
      }

      const who = signedIn;

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) => {
          await beforePart?.(z.string().parse(args.p_part));

          return await callExport(db, who, name, args);
        },
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const recorded = async (request: Request) => {
      if (request.headers.get("apikey") !== "service-key") {
        throw new Error("Expected the audit writer");
      }

      const args = readRow(await request.json());
      await role(db, "service_role");

      const written = auditIsDown
        ? { ok: false, rows: [], code: "57014" }
        : await attempt(
            db,
            "SELECT public.record_export_audit($1, $2, $3, $4, $5, $6, $7, $8) AS id",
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

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db, ["close_bank_accounts"]);
    }, 300_000);

    beforeEach(() => {
      signedIn = null;
      auditIsDown = false;
      beforePart = null;
      const asCaller = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
        const request = new Request(input, init);

        return await (new URL(request.url).pathname === AUDIT
          ? recorded(request)
          : asCaller(request));
      });
      vi.spyOn(console, "error").mockReturnValue();
    });

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const inYear = (run: (books: ClosedYear) => Promise<void>) =>
      inTx(db, async () => {
        const books = await closedYear(db);
        signIn(books.org.finance);
        await run(books);
      });

    const get = async (
      query: string,
      headers: Record<string, string> = FROM_THE_PAGE,
    ) =>
      await GET(
        new NextRequest(`${ROUTE}${query}`, {
          headers: { ...caller.headers(), ...headers },
        }),
      );

    const YEAR_QUERY = `?yearStart=${YEAR}`;

    const said = async (response: Response) => {
      const { code, error } = z
        .object({ code: z.string(), error: z.string() })
        .parse(await response.json());

      return [response.status, code, error];
    };

    const audits = async () => {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT user_id, action, resource_type, resource_id, details
           FROM public.audit_logs WHERE action = 'accounting_year_exported'`,
      );

      return rows.map((row) => readRow(row));
    };

    it("sends and records the regional CSV separately", () =>
      inYear(async ({ org }) => {
        const { yearEnd } = await made(db, org, YEAR);
        const file = `regions-${YEAR}-to-${yearEnd}-close-2.csv`;
        const response = await get(`${YEAR_QUERY}&file=regions`);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe(
          "text/csv; charset=utf-8",
        );
        expect(response.headers.get("content-disposition")).toBe(
          `attachment; filename="${file}"`,
        );
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        const bytes = Buffer.from(await response.arrayBuffer());
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        expect(response.headers.get(AUDITOR_EXPORT_DIGEST_HEADER)).toBe(sha256);
        expect(bytes.toString("utf-8")).toMatch(
          /^\uFEFF"year_start","year_end","region","debits","credits"\r\n/u,
        );
        await expect(audits()).resolves.toMatchObject([
          {
            user_id: org.finance.user,
            details: { file, sha256, bytes: bytes.length },
          },
        ]);
      }));

    it("sends the file and writes who took it with its digest", () =>
      inYear(async ({ org }) => {
        const file = await made(db, org, YEAR);

        const response = await get(YEAR_QUERY);
        expect(response.status).toBe(200);
        expect(
          Object.fromEntries(
            [
              "cache-control",
              "content-disposition",
              "content-length",
              "content-type",
              "x-content-type-options",
              AUDITOR_EXPORT_DIGEST_HEADER,
            ].map((name) => [name, response.headers.get(name)]),
          ),
        ).toStrictEqual({
          "cache-control": "private, no-store",
          "content-disposition": `attachment; filename="auditor-export-${YEAR}-to-${file.yearEnd}-close-2.zip"`,
          "content-length": String(file.size),
          "content-type": "application/zip",
          "x-content-type-options": "nosniff",
          [AUDITOR_EXPORT_DIGEST_HEADER]: file.sha256,
        });

        await expect(audits()).resolves.toMatchObject([
          {
            user_id: org.finance.user,
            action: "accounting_year_exported",
            resource_type: "accounting_year",
            resource_id: `${org.entity}:${YEAR}`,
            details: {
              legal_entity_id: org.entity,
              starts_on: YEAR,
              ends_on: file.yearEnd,
              close: 2,
              sha256: file.sha256,
              bytes: file.size,
            },
          },
        ]);

        const bytes = Buffer.from(await response.arrayBuffer());
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(
          file.sha256,
        );
        expect(readBack(bytes).sha256).toBe(file.sha256);
      }));

    it("sends nothing when the download can't be recorded", () =>
      inYear(async () => {
        auditIsDown = true;

        await expect(said(await get(YEAR_QUERY))).resolves.toStrictEqual([
          503,
          "unavailable",
          "The download couldn’t be recorded, so nothing was downloaded. Try again.",
        ]);
      }));

    it.each([
      ["another site", { "sec-fetch-site": "cross-site" }],
      ["a link in a message", { "sec-fetch-site": "none" }],
      ["nowhere it says", {}],
    ])("sends nothing to a call from %s", (_, headers) =>
      inYear(async () => {
        await expect(
          said(await get(YEAR_QUERY, headers)),
        ).resolves.toStrictEqual([
          403,
          "same_origin_required",
          "Open “For your auditor” in Reports and download the file there.",
        ]);
        await expect(audits()).resolves.toStrictEqual([]);
      }),
    );

    it("names the months that keep the year open, and why", () =>
      inYear(async ({ org }) => {
        await act(db, org, "reopen_to_soft_closed", month(-3));

        const months = new Intl.DateTimeFormat("en-US", {
          month: "long",
          year: "numeric",
          timeZone: "UTC",
        });

        const named = months.format(new Date(month(-3)));

        await expect(said(await get(YEAR_QUERY))).resolves.toStrictEqual([
          409,
          "year_not_closed",
          `${AUDITOR_EXPORT_REFUSED.year_not_closed} Still to do: ${named} (soft closed).`,
        ]);
        await expect(audits()).resolves.toStrictEqual([]);
      }));

    it("says which check failed when the books don't add up", () =>
      inYear(async ({ statement }) => {
        await behindTheGuards(
          db,
          [LINES],
          `UPDATE ${LINES} SET debit_amount = debit_amount + 1 WHERE entry_id = $1 AND debit_amount IS NOT NULL`,
          [statement.entry],
        );

        await expect(said(await get(YEAR_QUERY))).resolves.toStrictEqual([
          422,
          "books_unproven",
          `Asym checked the year and found that it doesn’t add up, so no file was made. ${AUDITOR_EXPORT_FAULT_WORDS.entries_differ} ${AUDITOR_EXPORT_FAULT_WORDS.funds_unbalanced} Contact support before you give your auditor any figures.`,
        ]);
        await expect(audits()).resolves.toStrictEqual([]);
      }));

    it("answers for a legal entity the person may not see like for one that isn't there", () =>
      inYear(async ({ org }) => {
        const neighbour = await neighbourOf(db, org);
        const elsewhere = await startedOrg(db);

        const notFound = [
          404,
          "not_permitted_or_not_found",
          "Accounting wasn’t found.",
        ];

        for (const query of [
          `${YEAR_QUERY}&legalEntityId=${elsewhere.entity}`,
          `${YEAR_QUERY}&legalEntityId=${crypto.randomUUID()}`,
          `${YEAR_QUERY}&yearStart=${YEAR}`,
          "",
        ]) {
          await expect(said(await get(query))).resolves.toStrictEqual(notFound);
        }

        signIn(neighbour.finance);
        await expect(
          said(await get(`${YEAR_QUERY}&legalEntityId=${org.entity}`)),
        ).resolves.toStrictEqual(notFound);
      }));

    it("lets the database record a download only for staff who may see accounting", () =>
      inYear(async ({ org }) => {
        const other = await staff(db, org, "development");
        await role(db, "service_role");

        const record = async (who: Staff) =>
          await attempt(
            db,
            "SELECT public.record_export_audit($1, $2, 'accounting_year_exported', 'accounting_year', 'one', '{}', NULL, NULL) AS id",
            [who.assignment, who.user],
          );

        await expect(record(other)).resolves.toMatchObject({
          ok: false,
          code: "42501",
        });
        await expect(record(org.finance)).resolves.toMatchObject({ ok: true });
      }));

    it("refuses staff without the right to see accounting", () =>
      inYear(async ({ org }) => {
        signIn(await staff(db, org, "development"), "development");

        const response = await get(YEAR_QUERY);
        expect(response.status).toBe(403);
        await expect(audits()).resolves.toStrictEqual([]);
      }));

    it("breaks the download off when the year is reopened while it is sent", () =>
      inYear(async ({ org }) => {
        const response = await get(YEAR_QUERY);
        await act(db, org, "reopen_to_soft_closed", month(-3));
        await expect(response.arrayBuffer()).rejects.toThrow("year_not_closed");
      }));

    it("stops reading when the person goes away", () =>
      inYear(async () => {
        const response = await get(YEAR_QUERY);
        const parts: string[] = [];
        beforePart = async (part) => {
          parts.push(part);
          await Promise.resolve();
        };

        const reader = response.body?.getReader();
        await reader?.read();
        await reader?.cancel();
        const seen = parts.length;
        await new Promise((resolve) => {
          setTimeout(resolve, 50);
        });
        expect(parts).toHaveLength(seen);
      }));
  },
);
