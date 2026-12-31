import type { Json } from "@asym/database/types";
import { NextResponse } from "next/server";
import type { z } from "zod";

import { AGENT_REFUSALS, isAgentRefusalCode } from "./refusals";
import type { AgentRefusalCode } from "./refusals";
import { staffRefusalError } from "../../identity/staff-refusal";
import {
  ApiHttpError,
  ApiResponseContractError,
  ensureJsonBody,
} from "../../shared/http-errors";

export const AGENTS_CAPABILITY = "people.manage_members";

const NO_STORE = { "Cache-Control": "no-store" } as const;

interface DatabaseError {
  readonly code: string;
  readonly hint?: string | null;
}

const REFUSAL_OF_CODE = new Map<string, AgentRefusalCode>([
  ["P0002", "AGENT_NOT_FOUND"],
  ["40001", "AGENT_CHANGED"],
  ["55P03", "AGENT_BUSY"],
  ["57014", "AGENT_BUSY"],
  ["40P01", "AGENT_BUSY"],
]);

export function agentRefused(code: AgentRefusalCode): ApiHttpError {
  const { status, error } = AGENT_REFUSALS[code];

  return new ApiHttpError(status, error, NO_STORE, code);
}

function refusalOf(error: DatabaseError): Error {
  const hint = error.hint ?? "";
  const staff = staffRefusalError({ code: error.code, hint });

  if (staff) {
    return staff;
  }

  const code = isAgentRefusalCode(hint)
    ? hint
    : REFUSAL_OF_CODE.get(error.code);

  if (code) {
    return agentRefused(code);
  }

  if (error.code === "42501") {
    return new ApiHttpError(
      403,
      "Only an administrator of this organization can do that.",
      NO_STORE,
    );
  }

  return error.code.startsWith("22")
    ? new ApiHttpError(400, "Invalid request.", NO_STORE)
    : Object.assign(new Error("An agents command failed."), {
        code: error.code,
      });
}

export function databaseAnswer<Schema extends z.ZodType>(
  schema: Schema,
  { data, error }: { data: Json; error: DatabaseError | null },
): z.output<Schema> {
  if (error) {
    throw refusalOf(error);
  }

  const parsed = schema.safeParse(data);

  if (!parsed.success) {
    throw new ApiResponseContractError(500, "Unexpected answer.");
  }

  return parsed.data;
}

export async function readBody<Schema extends z.ZodType>(
  request: Request,
  schema: Schema,
): Promise<z.output<Schema>> {
  const parsed = schema.safeParse(await ensureJsonBody(request));

  if (!parsed.success) {
    throw new ApiHttpError(400, "Invalid request.", NO_STORE);
  }

  return parsed.data;
}

export const answered = <Body>(body: Body) =>
  NextResponse.json(body, { headers: NO_STORE });
