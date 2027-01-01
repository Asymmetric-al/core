import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { serverEnv } from "@asym/env";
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

import {
  BOOKS_REFUSED,
  accountingBooksAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/answer";
import {
  APPROVE,
  GET as GET_BOOKS,
  POST as PREPARE,
} from "../../../../packages/api/src/admin/accounting/books";
import {
  OPENING_FILE_REFUSED,
  openingReviewAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/opening-answer";
import type { OpeningLine } from "../../../../packages/api/src/admin/accounting/opening-package";
import {
  FILE,
  FILE_CHECK,
  FILE_DOWNLOAD,
  FILE_KEEP,
  GET,
} from "../../../../packages/api/src/admin/accounting/openings";
import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import { callerOf } from "../issue-1041/accounting-doorway-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import { readRow, readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { addFund } from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import { CHART, OPENING, OPENING_MONTH } from "./native-books-answers";
import {
  callBooks,
  confirmNativePolicy,
  whileBooksCanStart,
} from "./native-books-harness";
import { FILES, OPENING_CALLS, callOpenings } from "./openings-harness";

const SERVICE_KEY = vi.hoisted(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
  process.env.UNSCANNED_FILE_UPLOADS_ENABLED = "true";

  return process.env.SUPABASE_SERVICE_ROLE_KEY;
});

const ROUTE = "https://admin.example.test/api/admin/accounting/books/opening";

const LETTER = new TextEncoder().encode(
  "%PDF-1.7\nThe terms of the trust\n%%EOF\n",
);

const ANSWERS = {
  outsideBooks: "none",
  basis: "accrual",
  currency: "usd",
  foreignItems: "none",
  fieldOffices: "none",
  fiscalYearFirstMonth: OPENING_MONTH,
  openingDate: OPENING,
  chart: CHART.map(({ account_role: accountRole, ...words }) => ({
    accountRole,
    ...words,
  })),
};

const lineOf = (
  account: string,
  fundId: string,
  balance: number,
  extra: Partial<OpeningLine> = {},
): OpeningLine => ({
  account,
  fundId,
  balance,
  closingBalance: null,
  source: "The bank statement of December",
  reason: null,
  purpose: null,
  endsOn: null,
  dateAlone: null,
  perpetual: null,
  giftId: null,
  giftReference: null,
  fileId: null,
  ...extra,
});

const argumentsSchema = z.record(z.string(), z.json());

const startedSchema = z.object({ fileId: z.uuid(), uploadUrl: z.url() });

const refusedSchema = z.object({ code: z.string(), error: z.string() });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: an opening with its own balances through the routes",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const stored = new Map<string, Uint8Array>();
    let signedIn: Staff | null = null;

    const openingCalls = new Set<string>(OPENING_CALLS);

    const fileCalls = new Set([
      "start_opening_file",
      "pending_opening_file",
      "open_opening_file",
    ]);

    const caller = staffRequests("caller-token", async (url, request) => {
      if (!signedIn) {
        throw new Error("Select a staff member first");
      }

      const who = signedIn;
      const command = url.pathname.slice("/rest/v1/rpc/".length);

      if (fileCalls.has(command)) {
        const { data, error } = await callOpenings(
          db,
          who,
          command,
          argumentsSchema.parse(await request.json()),
        );

        return Response.json(error ?? data, { status: error ? 400 : 200 });
      }

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) =>
          await (openingCalls.has(name)
            ? callOpenings(db, who, name, args)
            : callBooks(db, who, name, args)),
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const send = async (handler: typeof FILE, body: JsonObject) =>
      await handler(
        new NextRequest(ROUTE, {
          method: "POST",
          headers: { ...caller.headers(), "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const get = async (handler: typeof GET, query = "") =>
      await handler(
        new NextRequest(`${ROUTE}${query}`, { headers: caller.headers() }),
      );

    const review = async (org: Org, preparation: number) => {
      const response = await get(
        GET,
        `?legalEntityId=${org.entity}&preparation=${preparation}`,
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");
      const body = openingReviewAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error("Expected the opening");
      }

      return body.review;
    };

    const booksShown = async () => {
      const body = accountingBooksAnswerSchema.parse(
        await (await get(GET_BOOKS)).json(),
      );

      if (body.state !== "found") {
        throw new Error("Expected the books");
      }

      return body.books;
    };

    const saving = async (lines: OpeningLine[], extra: JsonObject = {}) => {
      const books = await booksShown();

      return {
        answers: {
          ...ANSWERS,
          openingPackage: { oldBooksAfterOpening: null, lines },
        },
        expectedPreparation: books.preparations[0]?.preparation ?? 0,
        attested: false,
        attestationSha256: books.packageAttestations.none.sha256,
        commandId: randomUUID(),
        ...extra,
      };
    };

    const download = async (fileId: string) =>
      await FILE_DOWNLOAD(
        new NextRequest(`${ROUTE}/files/${fileId}`, {
          headers: caller.headers(),
        }),
        { params: Promise.resolve({ fileId }) },
      );

    const upload = async (org: Org, bytes = LETTER) => {
      const started = await send(FILE, {
        byteSize: bytes.byteLength,
        contentType: "application/pdf",
      });

      expect(started.status).toBe(200);
      const { fileId } = startedSchema.parse(await started.json());
      const key = `${org.tenant}/${fileId}`;
      await role(db, null);
      await db.query(
        "INSERT INTO storage.objects (id, bucket_id, name) VALUES ($1, 'private-files', $2)",
        [randomUUID(), key],
      );
      stored.set(key, bytes);

      return fileId;
    };

    const keeping = (org: Org, fileId: string) => ({
      legalEntityId: org.entity,
      fileId,
      shows: "accountant_schedule",
      label: "Letter of the trust",
    });

    const asService = async (name: string, args: JsonObject) => {
      const names = Object.keys(args);
      await role(db, "service_role");

      try {
        const { rows } = await db.query(
          `SELECT public.${name}(${names
            .map((argument, index) => `${argument} => $${index + 1}`)
            .join(", ")}) AS r`,
          Object.values(args),
        );

        return Response.json(readRow(rows[0]).r ?? null);
      } finally {
        await role(db, null);
      }
    };

    const storageAnswer = (request: Request, key: string) => {
      if (request.method === "POST") {
        return Response.json({ url: `/object/upload/sign/${key}?token=one` });
      }

      const bytes = stored.get(key);

      return bytes
        ? new Response(Buffer.from(bytes))
        : Response.json(
            {
              statusCode: "404",
              error: "not_found",
              message: "Object not found",
            },
            { status: 400 },
          );
    };

    beforeAll(() => db.connect());

    beforeEach(() => {
      stored.clear();
      const asPerson = globalThis.fetch;

      vi.stubGlobal("fetch", async (...sent: Parameters<typeof fetch>) => {
        const request = new Request(...sent);

        if (request.headers.get("apikey") !== SERVICE_KEY) {
          return await asPerson(request);
        }

        const { pathname } = new URL(request.url);

        return pathname.startsWith("/storage/v1/object/")
          ? storageAnswer(
              request,
              pathname.replace(/^.*\/private-files\//u, ""),
            )
          : await asService(
              pathname.slice("/rest/v1/rpc/".length),
              argumentsSchema.parse(await request.json()),
            );
      });
    });

    afterAll(() => db.end());

    const inOrg = async (run: (org: Org, fund: string) => Promise<void>) => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const fund = await addFund(db, org);
        signIn(org.finance);
        await run(org, fund);
      });
    };

    it("starts and checks no file while files can't be added, says so in the review, and still gives out a kept one", async () => {
      await inOrg(async (org) => {
        await send(PREPARE, await saving([]));
        const keptId = await upload(org);
        await send(FILE_CHECK, { fileId: keptId });
        const kept = await send(FILE_KEEP, keeping(org, keptId));
        expect(kept.status).toBe(200);
        const waitingId = await upload(org);

        const filesNow = async () => {
          await role(db, null);

          const { rows } = await db.query(
            "SELECT id::TEXT AS id, status FROM private.stored_files WHERE tenant_id = $1 ORDER BY id",
            [org.tenant],
          );

          return readRows(rows);
        };

        const before = await filesNow();

        const closed = vi
          .spyOn(serverEnv, "UNSCANNED_FILE_UPLOADS_ENABLED", "get")
          .mockReturnValue(false);

        try {
          for (const response of [
            await send(FILE, {
              byteSize: LETTER.byteLength,
              contentType: "application/pdf",
            }),
            await send(FILE_CHECK, { fileId: waitingId }),
          ]) {
            expect(response.status).toBe(409);
            expect(refusedSchema.parse(await response.json()).code).toBe(
              "file_uploads_closed",
            );
          }

          await expect(filesNow()).resolves.toEqual(before);
          await expect(review(org, 1)).resolves.toMatchObject({
            filesCanBeAdded: false,
          });
          expect((await download(keptId)).status).toBe(200);
        } finally {
          closed.mockRestore();
        }
      });
    });

    it("saves, takes the evidence, completes and opens the books with one entry", async () => {
      await inOrg(async (org, fund) => {
        const first = await saving([]);
        const saved = await send(PREPARE, first);
        await expect(saved.json()).resolves.toMatchObject({
          outcome: "applied",
          preparation: 1,
        });
        await expect(
          (await send(PREPARE, first)).json(),
        ).resolves.toMatchObject({ outcome: "exact_replay" });
        await confirmNativePolicy(db, org, {
          opening_restriction_evidence: "accountant_schedule",
        });

        const restricted = lineOf("3100", fund, -40_000, {
          source: "The schedule of our accountant",
          purpose: "Wells in the north",
          endsOn: "2999-12-31",
          dateAlone: true,
          perpetual: false,
        });

        const lines = [
          lineOf("1000", fund, 100_000),
          lineOf("3000", fund, -60_000),
          restricted,
        ];

        await send(PREPARE, await saving(lines));
        const unproven = await review(org, 2);
        expect(unproven).toMatchObject({
          filesCanBeAdded: true,
          state: "open",
          attested: false,
          outsideBooks: "none",
          version: 2,
          findings: [
            {
              reason: "evidence_missing",
              line: 3,
              fundId: null,
              amount: null,
            },
          ],
          funds: [
            { fundId: fund, debitAmount: 100_000, creditAmount: 100_000 },
          ],
        });
        expect(
          unproven.lines.map(
            ({
              line: _line,
              accountRole: _role,
              accountName: _name,
              ...kept
            }) => kept,
          ),
        ).toEqual(lines);

        const fileId = await upload(org);
        const checked = await send(FILE_CHECK, { fileId });
        expect(checked.status).toBe(200);
        await expect(checked.json()).resolves.toEqual({ fileId });
        const kept = await send(FILE_KEEP, keeping(org, fileId));
        expect(kept.status).toBe(200);
        await expect(kept.json()).resolves.toEqual({
          outcome: "applied",
          legalEntityId: org.entity,
          fileId,
        });

        const proven = [...lines.slice(0, 2), { ...restricted, fileId }];

        const complete = await send(
          PREPARE,
          await saving(proven, { attested: true }),
        );

        expect(complete.status).toBe(200);
        await expect(review(org, 3)).resolves.toMatchObject({
          attested: true,
          findings: [],
          files: [{ fileId, label: "Letter of the trust" }],
          versions: [{ version: 3 }, { version: 2 }, { version: 1 }],
        });
        const [prepared] = (await booksShown()).preparations;
        expect(prepared).toMatchObject({
          path: "opening_package",
          attested: true,
        });
        expect(prepared?.answers).not.toHaveProperty("openingPackage");

        const approved = await whileBooksCanStart(
          db,
          async () =>
            await send(APPROVE, {
              legalEntityId: org.entity,
              preparation: 3,
              contentSha256: prepared?.contentSha256 ?? "",
              accepted: true,
              reason: "Our board looked at these balances.",
              commandId: randomUUID(),
            }),
        );

        expect(approved.status).toBe(200);
        await role(db, null);

        const { rows } = await db.query(
          "SELECT id, entry_date::TEXT AS entry_date FROM private.accounting_entries WHERE tenant_id = $1 AND origin = 'opening'",
          [org.tenant],
        );

        const entries = readRows(rows);
        expect(entries).toMatchObject([{ entry_date: OPENING }]);
        await expect(review(org, 3)).resolves.toMatchObject({
          state: "approved",
          entryId: entries[0]?.id,
        });
        await expect(booksShown()).resolves.toMatchObject({ state: "native" });
      });
    });

    it("says in plain words why an opening that isn't finished can't be approved", async () => {
      await inOrg(async (org, fund) => {
        await send(PREPARE, await saving([lineOf("1000", fund, 5)]));
        const [prepared] = (await booksShown()).preparations;

        const refused = await whileBooksCanStart(
          db,
          async () =>
            await send(APPROVE, {
              legalEntityId: org.entity,
              preparation: 1,
              contentSha256: prepared?.contentSha256 ?? "",
              accepted: true,
              reason: "Too early.",
              commandId: randomUUID(),
            }),
        );

        expect(refused.status).toBe(422);
        const said = refusedSchema.parse(await refused.json());
        expect(Object.values(BOOKS_REFUSED)).toContain(said.error);
        expect([
          "attestation_missing",
          "package_unfinished",
          "policy_not_confirmed",
        ]).toContain(said.code);
      });
    });

    it("gives the file back under a name of its own, and records a refused try", async () => {
      await inOrg(async (org) => {
        await send(PREPARE, await saving([]));
        const fileId = await upload(org);
        expect((await download(fileId)).status).toBe(404);
        await send(FILE_CHECK, { fileId });
        await send(FILE_KEEP, keeping(org, fileId));
        const opened = await download(fileId);
        expect(opened.status).toBe(200);
        expect(opened.headers.get("content-disposition")).toContain(
          'attachment; filename="opening-evidence.pdf"',
        );
        expect(new Uint8Array(await opened.arrayBuffer())).toEqual(LETTER);

        signIn(org.finance, "development");
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
          [org.finance.assignment],
        );
        expect((await download(fileId)).status).toBe(403);
        await role(db, null);

        const { rows } = await db.query(
          "SELECT details FROM public.audit_logs WHERE resource_type = 'private_file' AND resource_id = $1 ORDER BY created_at",
          [fileId],
        );

        expect(readRows(rows).at(-1)).toMatchObject({
          details: { refusal: "not_permitted" },
        });
        expect(JSON.stringify(rows)).not.toContain("Letter of the trust");
      });
    });

    it("asks for the file again when it is gone, unchecked or another organization's", async () => {
      await inOrg(async (org) => {
        await send(PREPARE, await saving([]));
        const unchecked = await upload(org);

        const other = await startedOrg(db);
        signIn(other.finance);
        await send(PREPARE, await saving([]));
        const foreign = await upload(other);
        await send(FILE_CHECK, { fileId: foreign });
        signIn(org.finance);

        for (const fileId of [unchecked, foreign, randomUUID()]) {
          const refused = await send(FILE_KEEP, keeping(org, fileId));
          expect(refused.status).toBe(422);
          await expect(refused.json()).resolves.toMatchObject({
            code: "file_missing",
            error: OPENING_FILE_REFUSED.file_missing,
          });
        }

        await role(db, null);

        const { rows } = await db.query(
          `SELECT 1 FROM ${FILES} WHERE tenant_id = ANY($1)`,
          [[org.tenant, other.tenant]],
        );

        expect(rows).toEqual([]);
      });
    });

    it("answers another organization's opening like one that was never there", async () => {
      await inOrg(async (org, fund) => {
        await send(PREPARE, await saving([lineOf("1000", fund, 5)]));
        const other = await startedOrg(db);
        signIn(other.finance);

        for (const query of [
          `?legalEntityId=${org.entity}&preparation=1`,
          `?legalEntityId=${other.entity}&preparation=1`,
          `?legalEntityId=${randomUUID()}&preparation=1`,
          `?legalEntityId=${other.entity}`,
          `?legalEntityId=${other.entity}&preparation=1&tenantId=${org.tenant}`,
          "?preparation=0",
        ]) {
          const response = await get(GET, query);
          expect(response.status, query).toBe(404);
          await expect(response.text()).resolves.not.toContain(fund);
        }
      });
    });

    it("refuses a request of another shape before it writes anything", async () => {
      await inOrg(async (org, fund) => {
        const good = lineOf("1000", fund, 5);

        for (const line of [
          { ...good, balance: 5.5 },
          { ...good, fundId: "General" },
          { ...good, endsOn: "2030-02-30" },
          { ...good, source: "" },
          { ...good, account: "1".repeat(21) },
          { ...good, donor: "A name" },
        ]) {
          const command = await saving([]);

          const response = await send(PREPARE, {
            ...command,
            answers: {
              ...command.answers,
              openingPackage: { oldBooksAfterOpening: null, lines: [line] },
            },
          });

          expect(response.status, JSON.stringify(line)).toBe(400);
        }

        const fileId = randomUUID();

        const wrong = [
          await send(FILE, { byteSize: 5, contentType: "text/html" }),
          await send(FILE, {
            byteSize: 5,
            contentType: "text/csv",
            fileName: "a.csv",
          }),
          await send(FILE_CHECK, { fileId: "a.pdf" }),
          await send(FILE_KEEP, { ...keeping(org, fileId), shows: "a photo" }),
          await send(FILE_KEEP, { ...keeping(org, fileId), label: " " }),
        ];

        expect(wrong.map(({ status }) => status)).toEqual([
          400, 400, 400, 400, 400,
        ]);
        expect((await download("a.pdf")).status).toBe(404);
        expect((await booksShown()).preparations).toEqual([]);
      });
    });

    it("stops staff without the right at the route, before any database call", async () => {
      await inOrg(async (org) => {
        signIn(await staff(db, org, "development"), "development");
        const sessions = scopedClient.mock.calls.length;

        expect(
          (await get(GET, `?legalEntityId=${org.entity}&preparation=1`)).status,
        ).toBe(403);

        for (const handler of [FILE, FILE_CHECK, FILE_KEEP]) {
          expect((await send(handler, {})).status).toBe(403);
        }

        expect(scopedClient).toHaveBeenCalledTimes(sessions);
      });
    });
  },
);
