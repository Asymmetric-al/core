import type { AuthenticatedContext } from "@asym/auth/context";
import type { Json, JsonObject, RpcClient } from "@asym/database/types";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ensureJsonBody } from "../../shared/http-errors";
import { accessSubject } from "./data-tools-access";
import type { AccessSubject } from "./data-tools-access";
import {
  FILE_HEADERS,
  REQUEST_FILE_BYTES,
  separatorSchema,
} from "./import-answers";
import type {
  FileStartAnswer,
  ImportAnswer,
  KindsAnswer,
  OutcomesAnswer,
  ProblemsAnswer,
  SavedAnswer,
} from "./import-answers";
import { createImportCommands } from "./import-commands";
import type {
  CommandResult,
  ConfirmResult,
  ImportCaller,
  ImportCommandPorts,
} from "./import-commands";
import { createImportQueries } from "./import-queries";
import type { ImportView, OutcomeView, ProblemView } from "./import-queries";
import type { FileStart } from "./import-files";
import { refusal } from "./outcome-codes";
import type { Refused } from "./source-binding-ports";
import { sendJob } from "./telemetry";

export interface ImportHandlerPorts extends ImportCommandPorts {
  readonly hidesValues: (
    request: NextRequest,
    subject: AccessSubject,
  ) => Promise<boolean>;
  readonly later: (task: () => Promise<boolean>) => void;
  readonly dispatch?: Parameters<typeof sendJob>[1];
}

export interface ImportRequest {
  readonly auth: AuthenticatedContext;
  readonly request: NextRequest;
  readonly client: RpcClient;
}

const IMPORT_ADDRESS = /^\/api\/admin\/data-tools\/imports\/([^/]+)/;

const objectSchema = z.record(z.string(), z.json());

const fileNameSchema = z.string().transform((encoded, context) => {
  try {
    return decodeURIComponent(encoded);
  } catch {
    context.addIssue({ code: "custom", message: "Not a file name" });

    return z.NEVER;
  }
});

const uploadSchema = z.object({
  fileName: fileNameSchema,
  sizeBytes: z.coerce.number().int().nonnegative(),
  expectedRevision: z.coerce.number().int().positive(),
});

const fileTypeSchema = z.enum(["csv", "tsv", "txt", "xlsx"]);

type Refusable =
  | CommandResult
  | ConfirmResult
  | ImportView
  | FileStart
  | ProblemView
  | OutcomeView;

const isRefused = (answer: Refusable): answer is Refused =>
  "outcome" in answer && answer.outcome === "refused";

function requireAccepted<Answer extends Refusable>(
  answer: Answer,
): asserts answer is Exclude<Answer, Refused> {
  if (isRefused(answer)) {
    throw refusal(answer.code);
  }
}

const importIdOf = ({ nextUrl }: NextRequest) =>
  IMPORT_ADDRESS.exec(nextUrl.pathname)?.[1] ?? "";

const callerOf = ({ auth, client }: ImportRequest): ImportCaller => ({
  subject: accessSubject(auth),
  client,
});

function foundImport(request: NextRequest): string {
  const importId = importIdOf(request);

  if (!z.guid().safeParse(importId).success) {
    throw refusal("import_not_found");
  }

  return importId;
}

async function givenIn(request: NextRequest): Promise<JsonObject> {
  const given = objectSchema.safeParse(await ensureJsonBody(request));

  if (!given.success) {
    throw refusal("request_refused");
  }

  return given.data;
}

const afterRowOf = ({ nextUrl }: NextRequest) =>
  Number(nextUrl.searchParams.get("afterRow") ?? 0);

const answerWith = (body: Json, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });

function savedAs(result: CommandResult): NextResponse {
  requireAccepted(result);

  const { id, revision } = result.import;

  return answerWith({ importId: id, revision } satisfies SavedAnswer);
}

const shownMapping = (
  mapping: NonNullable<ImportView["prepared"]>["mapping"],
  hidden: boolean,
) =>
  mapping === undefined
    ? null
    : {
        ...mapping,
        columns: mapping.columns.map((column) =>
          hidden && column.proposed === null
            ? { ...column, header: "" }
            : column,
        ),
      };

function shownImport(
  { outcome: _, prepared, kind, plan, ...view }: ImportView,
  hidden: boolean,
): ImportAnswer {
  const shown = (text: string | null) => (hidden ? null : text);

  return {
    ...view,
    hidden,
    name: shown(view.name),
    kind: kind.label,
    plan: plan ?? null,
    confirm: view.confirm ?? null,
    notice: view.notice ?? null,
    prepared:
      prepared === undefined
        ? null
        : {
            file: prepared.hasFile
              ? { name: shown(prepared.fileName ?? null) }
              : null,
            mapping: shownMapping(prepared.mapping, hidden),
            fields: [...prepared.fields],
          },
  };
}

export function createImportHandlers({
  hidesValues,
  later,
  dispatch,
  ...ports
}: ImportHandlerPorts) {
  const commands = createImportCommands(ports);
  const queries = createImportQueries(ports);

  const change =
    (command: "confirmHeader" | "confirmColumns" | "buildPlan") =>
    async (asked: ImportRequest): Promise<NextResponse> => {
      const importId = foundImport(asked.request);
      const given = await givenIn(asked.request);

      return savedAs(
        await commands[command](callerOf(asked), { ...given, importId }),
      );
    };

  return {
    async kinds(asked: ImportRequest): Promise<NextResponse> {
      const kinds = await queries.offeredKinds(callerOf(asked));

      return answerWith({
        kinds: kinds.map(({ kind, label }) => ({ kind, label })),
      } satisfies KindsAnswer);
    },

    async start(asked: ImportRequest): Promise<NextResponse> {
      return savedAs(
        await commands.start(callerOf(asked), await givenIn(asked.request)),
      );
    },

    async view(asked: ImportRequest): Promise<NextResponse> {
      const caller = callerOf(asked);
      const view = await queries.readImport(caller, foundImport(asked.request));
      requireAccepted(view);

      return answerWith(
        shownImport(view, await hidesValues(asked.request, caller.subject)),
      );
    },

    async upload(asked: ImportRequest): Promise<NextResponse> {
      const { request } = asked;
      const importId = foundImport(request);
      const { searchParams } = request.nextUrl;

      const given = uploadSchema.safeParse({
        fileName: request.headers.get(FILE_HEADERS.name),
        sizeBytes: request.headers.get(FILE_HEADERS.size),
        expectedRevision: searchParams.get("expectedRevision"),
      });

      if (!given.success || request.body === null) {
        throw refusal("request_refused");
      }

      const { fileName, sizeBytes } = given.data;

      const type = fileTypeSchema.safeParse(
        fileName.split(".").at(-1)?.toLowerCase(),
      );

      if (!type.success) {
        throw refusal("file_type_not_readable");
      }

      if (sizeBytes > REQUEST_FILE_BYTES) {
        throw refusal("file_too_large");
      }

      return savedAs(
        await commands.recordUpload(
          callerOf(asked),
          {
            ...given.data,
            importId,
            operationId: searchParams.get("operationId"),
            fileType: type.data,
          },
          request.body,
        ),
      );
    },

    async fileStart(asked: ImportRequest): Promise<NextResponse> {
      const caller = callerOf(asked);
      const importId = foundImport(asked.request);

      const separator = separatorSchema
        .nullable()
        .safeParse(asked.request.nextUrl.searchParams.get("separator"));

      if (!separator.success) {
        throw refusal("request_refused");
      }

      const start = await queries.readFileStart(
        caller,
        separator.data === null
          ? { importId }
          : { importId, separator: separator.data },
      );

      requireAccepted(start);

      const hidden = await hidesValues(asked.request, caller.subject);

      return answerWith({
        separator: start.separator,
        rows: start.rows.map(({ row, cells }) => ({
          row,
          cells: hidden ? null : [...cells],
          count: cells.length,
        })),
      } satisfies FileStartAnswer);
    },

    headerRow: change("confirmHeader"),
    columns: change("confirmColumns"),
    plan: change("buildPlan"),

    async problems(asked: ImportRequest): Promise<NextResponse> {
      const page = await queries.readProblems(callerOf(asked), {
        importId: foundImport(asked.request),
        afterRow: afterRowOf(asked.request),
      });

      requireAccepted(page);

      return answerWith({
        rows: page.rows.map(({ row, problems }) => ({
          row,
          problems: problems.map((problem) => ({ ...problem })),
        })),
        nextAfterRow: page.nextAfterRow ?? null,
      } satisfies ProblemsAnswer);
    },

    async confirm(asked: ImportRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);
      const given = await givenIn(asked.request);

      const confirmed = await commands.confirm(callerOf(asked), {
        ...given,
        importId,
      });

      requireAccepted(confirmed);

      const { job } = confirmed;

      if (job !== undefined) {
        later(async () => await sendJob(job, dispatch));
      }

      return savedAs(confirmed);
    },

    async outcomes(asked: ImportRequest): Promise<NextResponse> {
      const page = await queries.readOutcomes(callerOf(asked), {
        importId: foundImport(asked.request),
        outcome: asked.request.nextUrl.searchParams.get("outcome"),
        afterRow: afterRowOf(asked.request),
      });

      requireAccepted(page);

      return answerWith({
        rows: page.rows.map(({ row, happened, nextStep }) => ({
          row,
          happened,
          nextStep: nextStep ?? null,
        })),
        nextAfterRow: page.nextAfterRow ?? null,
      } satisfies OutcomesAnswer);
    },
  };
}
