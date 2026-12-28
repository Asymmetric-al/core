import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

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
  bankCheckAnswerSchema,
  bankColumnsAnswerSchema,
  bankImportAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/bank-answer";
import {
  CHECK,
  COLUMNS,
  FILE,
  FILE_CHECK,
  FILE_DOWNLOAD,
  STATEMENT,
} from "../../../../packages/api/src/admin/accounting/bank-statements";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callerOf,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { readRow, readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Attempt } from "../issue-2681/wp8a-rest1-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { addAccount, callBank, countsOf } from "./bank-evidence-harness";
import type { Org } from "./bank-evidence-harness";

const SERVICE_KEY = vi.hoisted(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
  process.env.UNSCANNED_FILE_UPLOADS_ENABLED = "true";

  return process.env.SUPABASE_SERVICE_ROLE_KEY;
});

const ROUTE = "https://admin.example.test/api/admin/accounting/bank";

const OWN_NAME = "Vesna Brandvold 4417889912.csv";

const PRIVATE = /Vesna|Brandvold|4417889912|EXAMPLE DONOR/u;

const golden = readFileSync(
  path.join(import.meta.dirname, "files", "good-signed.csv"),
);

const SIGNED = {
  layout: { separator: ",", headerRow: 1 },
  dateColumn: 2,
  dateOrder: "mdy",
  decimalMark: ".",
  amount: { kind: "signed", column: 4, moneyOut: "minus" },
  status: { kind: "all_posted" },
  descriptionColumn: 3,
  referenceColumn: null,
  accountColumn: null,
  currencyColumn: null,
} satisfies JsonObject;

const FILE_COMMANDS = new Map([
  [
    "start_bank_statement_file",
    ["p_file_name", "p_content_type", "p_byte_size"],
  ],
  ["pending_bank_statement_file", ["p_file_id"]],
  ["open_bank_statement_file", ["p_file_id"]],
]);

const argumentsSchema = z.record(z.string(), z.json());

const startedSchema = z.object({ fileId: z.uuid(), uploadUrl: z.url() });

const refusedSchema = z.object({ code: z.string(), error: z.string() });

const answerOf = (answer: Attempt) =>
  answer.ok
    ? { data: answer.rows[0]?.r ?? null, error: null }
    : {
        data: null,
        error: {
          code: answer.code ?? null,
          message: answer.message ?? null,
          hint: null,
          details: null,
        },
      };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1086: a statement's file through the routes",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const stored = new Map<string, Uint8Array>();
    let storageFails = false;
    let signedIn: Staff | null = null;

    const callFile = async (who: Staff, name: string, args: JsonObject) => {
      const names = FILE_COMMANDS.get(name) ?? [];

      return answerOf(
        await asCaller(
          db,
          who,
          `SELECT public.${name}(${names
            .map((argument, index) => `${argument} => $${index + 1}`)
            .join(", ")}) AS r`,
          names.map((argument) => args[argument]),
        ),
      );
    };

    const caller = staffRequests("caller-token", async (url, request) => {
      if (!signedIn) {
        throw new Error("Select a staff member first");
      }

      const who = signedIn;
      const name = url.pathname.slice("/rest/v1/rpc/".length);

      if (FILE_COMMANDS.has(name)) {
        const { data, error } = await callFile(
          who,
          name,
          argumentsSchema.parse(await request.json()),
        );

        return Response.json(error ?? data, { status: error ? 400 : 200 });
      }

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (command, args) => await callBank(db, who, command, args),
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const send = async (handler: typeof CHECK, body: JsonObject) =>
      await handler(
        new NextRequest(ROUTE, {
          method: "POST",
          headers: { ...caller.headers(), "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const download = async (fileId: string) =>
      await FILE_DOWNLOAD(
        new NextRequest(`${ROUTE}/files/${fileId}`, {
          headers: caller.headers(),
        }),
        { params: Promise.resolve({ fileId }) },
      );

    const arrive = async (org: Org, fileId: string, bytes: Uint8Array) => {
      const key = `${org.tenant}/${fileId}`;
      await role(db, null);
      await db.query(
        "INSERT INTO storage.objects (id, bucket_id, name) VALUES ($1, 'private-files', $2)",
        [randomUUID(), key],
      );
      stored.set(key, bytes);
    };

    const upload = async (org: Org, bytes: Uint8Array = golden) => {
      const started = await send(FILE, { byteSize: bytes.byteLength });

      expect(started.status).toBe(200);
      const { fileId } = startedSchema.parse(await started.json());
      await arrive(org, fileId, bytes);
      const checked = await send(FILE_CHECK, { fileId });
      expect(checked.status).toBe(200);
      await expect(checked.json()).resolves.toEqual({ fileId });

      return fileId;
    };

    const asking = (
      org: Org,
      bankAccountId: string,
      fileId: string,
    ): JsonObject => ({
      legalEntityId: org.entity,
      bankAccountId,
      fileId,
      reading: SIGNED,
      replacesStatementId: null,
    });

    const commandFor = async (org: Org, account: string, fileId: string) => {
      const response = await send(CHECK, asking(org, account, fileId));
      const checked = bankCheckAnswerSchema.parse(await response.json());

      if (checked.state !== "ready") {
        throw new Error("The file was not ready");
      }

      return {
        ...asking(org, account, fileId),
        comparisonSha256: checked.comparison.comparisonSha256,
        acceptsChanges: false,
        commandId: randomUUID(),
      };
    };

    const openings = async (fileId: string) => {
      await role(db, null);

      const { rows } = await db.query(
        "SELECT to_jsonb(a) AS r FROM public.audit_logs AS a WHERE resource_type = 'private_file' AND resource_id = $1 ORDER BY created_at",
        [fileId],
      );

      return readRows(rows).map(({ r }) => readRow(r));
    };

    beforeAll(() => db.connect());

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
      if (storageFails) {
        return new Response("Bad gateway", { status: 502 });
      }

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

    beforeEach(() => {
      stored.clear();
      storageFails = false;
      const asPerson = globalThis.fetch;

      vi.stubGlobal("fetch", async (...sent: Parameters<typeof fetch>) => {
        const request = new Request(...sent);

        if (request.headers.get("apikey") !== SERVICE_KEY) {
          return await asPerson(request);
        }

        const { pathname } = new URL(request.url);

        if (pathname.startsWith("/storage/v1/object/")) {
          return storageAnswer(
            request,
            pathname.replace(/^.*\/private-files\//u, ""),
          );
        }

        return await asService(
          pathname.slice("/rest/v1/rpc/".length),
          argumentsSchema.parse(await request.json()),
        );
      });
    });

    afterAll(() => db.end());

    const inBank = async (
      run: (org: Org, account: string) => Promise<void>,
    ) => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const account = await addAccount(db, org);
        signIn(org.finance);
        await run(org, account);
      });
    };

    it("takes a file from the upload to the rows and back out", async () => {
      await inBank(async (org, account) => {
        const fileId = await upload(org);

        const columns = await send(COLUMNS, {
          legalEntityId: org.entity,
          fileId,
          layout: {},
        });

        expect(columns.status).toBe(200);
        expect(columns.headers.get("cache-control")).toContain("no-store");
        expect(
          bankColumnsAnswerSchema.parse(await columns.json()),
        ).toMatchObject({ state: "read", file: { rowCount: 5 } });

        const response = await send(
          STATEMENT,
          await commandFor(org, account, fileId),
        );

        expect(response.status).toBe(200);
        expect(
          bankImportAnswerSchema.parse(await response.json()),
        ).toMatchObject({ state: "imported", rowCount: 5, newCount: 5 });

        const opened = await download(fileId);
        expect(opened.status).toBe(200);
        expect(opened.headers.get("content-disposition")).toBe(
          "attachment; filename=\"bank-statement.csv\"; filename*=UTF-8''bank-statement.csv",
        );
        expect(Buffer.from(await opened.arrayBuffer())).toEqual(golden);
      });
    });

    it("starts and checks no file while files can't be added, and still gives out a kept one", async () => {
      await inBank(async (org, account) => {
        const keptId = await upload(org);
        await send(STATEMENT, await commandFor(org, account, keptId));

        const closed = vi
          .spyOn(serverEnv, "UNSCANNED_FILE_UPLOADS_ENABLED", "get")
          .mockReturnValue(false);

        try {
          for (const response of [
            await send(FILE, { byteSize: golden.byteLength }),
            await send(FILE_CHECK, { fileId: keptId }),
          ]) {
            expect(response.status).toBe(409);
            expect(refusedSchema.parse(await response.json()).code).toBe(
              "file_uploads_closed",
            );
          }

          expect((await download(keptId)).status).toBe(200);
        } finally {
          closed.mockRestore();
        }
      });
    });

    it("records an opening and a refused opening, without the file's name", async () => {
      await inBank(async (org, account) => {
        const fileId = await upload(org);
        await send(STATEMENT, await commandFor(org, account, fileId));
        await download(fileId);

        signIn(org.finance, "development");
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
          [org.finance.assignment],
        );

        const refused = await download(fileId);
        expect(refused.status).toBe(403);

        const rows = await openings(fileId);
        expect(rows).toHaveLength(2);
        expect(rows).toMatchObject([
          { user_id: org.finance.user },
          {
            user_id: org.finance.user,
            details: { refusal: "not_permitted" },
          },
        ]);
        expect(JSON.stringify(rows)).not.toMatch(PRIVATE);
      });
    });

    it("takes no name but its own from someone who asks the database itself", async () => {
      await inBank(async (org) => {
        const start = async (name: string) =>
          await callFile(org.finance, "start_bank_statement_file", {
            p_file_name: name,
            p_content_type: "text/csv",
            p_byte_size: 10,
          });

        await expect(start(OWN_NAME)).resolves.toMatchObject({
          data: null,
          error: { code: "22023", message: "file_name_not_allowed" },
        });
        await expect(start("bank-statement.csv")).resolves.toMatchObject({
          error: null,
        });
      });
    });

    it("answers a second import of a kept file with the statement that is here", async () => {
      await inBank(async (org, account) => {
        const fileId = await upload(org);
        const command = await commandFor(org, account, fileId);
        await send(STATEMENT, command);
        const again = await send(STATEMENT, command);
        expect(again.status).toBe(200);
        expect(bankImportAnswerSchema.parse(await again.json())).toEqual({
          state: "already_imported",
          statementId: command.commandId,
        });
      });
    });

    it("asks for the file again when it is not there, not checked or another person's", async () => {
      await inBank(async (org, account) => {
        const started = await send(FILE, { byteSize: golden.byteLength });

        const { fileId } = startedSchema.parse(await started.json());

        const early = await send(FILE_CHECK, { fileId });
        expect(early.status).toBe(409);
        expect(refusedSchema.parse(await early.json()).code).toBe(
          "file_not_uploaded",
        );

        for (const missing of [fileId, randomUUID()]) {
          const response = await send(CHECK, asking(org, account, missing));
          expect(response.status).toBe(422);
          expect(refusedSchema.parse(await response.json()).code).toBe(
            "file_missing",
          );
        }
      });
    });

    it("refuses an upload beyond the twenty that are not imported yet", async () => {
      await inBank(async () => {
        const start = async () => await send(FILE, { byteSize: 100 });

        for (const _ of Array.from({ length: 20 })) {
          const started = await start();
          expect(started.status).toBe(200);
        }

        const refused = await start();
        expect(refused.status).toBe(409);
        const said = refusedSchema.parse(await refused.json());
        expect(said.code).toBe("too_many_unfinished_uploads");
        expect(JSON.stringify(said)).not.toMatch(PRIVATE);
      });
    });

    it("says so when Storage fails, and that an import saved nothing, and names nothing private", async () => {
      await inBank(async (org, account) => {
        const fileId = await upload(org);
        const command = await commandFor(org, account, fileId);
        const before = await countsOf(db, org.tenant);
        const logged = vi.spyOn(console, "error").mockReturnValue(undefined);
        storageFails = true;

        const answers = [
          await send(FILE, { byteSize: 10 }),
          await send(COLUMNS, {
            legalEntityId: org.entity,
            fileId,
            layout: {},
          }),
          await send(CHECK, asking(org, account, fileId)),
          await send(STATEMENT, command),
        ];

        const lines = JSON.stringify(logged.mock.calls);
        logged.mockRestore();

        const bodies = await Promise.all(
          answers.map(async (response) => await response.text()),
        );

        expect(answers.map(({ status }) => status)).toEqual([
          503, 503, 503, 409,
        ]);
        expect(bodies[3]).toContain('"code":"not_saved"');
        expect(`${lines}${bodies.join("")}`).not.toMatch(PRIVATE);
        await expect(countsOf(db, org.tenant)).resolves.toEqual(before);
      });
    });

    it("refuses a request of another shape and a caller without the right", async () => {
      await inBank(async (org, account) => {
        const fileId = await upload(org);

        const wrong = [
          await send(FILE, {
            byteSize: 10,
            contentType: "text/html",
          }),
          await send(FILE, { fileName: OWN_NAME, byteSize: 10 }),
          await send(FILE_CHECK, { fileId: "march.csv" }),
          await send(COLUMNS, { fileId }),
        ];

        expect(wrong.map(({ status }) => status)).toEqual([400, 400, 400, 400]);
        expect((await download("march.csv")).status).toBe(404);

        signIn(org.finance, "development");

        const refused = [
          await send(FILE, { byteSize: 10 }),
          await send(FILE_CHECK, { fileId }),
          await send(COLUMNS, {
            legalEntityId: org.entity,
            fileId,
            layout: {},
          }),
          await send(CHECK, asking(org, account, fileId)),
          await send(STATEMENT, asking(org, account, fileId)),
        ];

        expect(refused.map(({ status }) => status)).toEqual([
          403, 403, 403, 403, 403,
        ]);
      });
    });
  },
);
