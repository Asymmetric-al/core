import { NextResponse } from "next/server";
import { z } from "zod";

import { withOperatorOperation } from "../shared/with-operator-operation";
import {
  ORGANIZATION_SEARCH_MAX,
  operatorOrganizationsAnswerSchema,
} from "./tenant-answers";

const ORGANIZATIONS_SHOWN = 50;

const searchSchema = z.string().trim().max(ORGANIZATION_SEARCH_MAX);

const REFUSALS = {
  FORBIDDEN: { status: 403, error: "Platform operator permission denied." },
  INVALID_INPUT: { status: 400, error: "Invalid organization search." },
  INTERNAL_ERROR: { status: 500, error: "Organizations could not be read." },
} as const;

function refuse(code: keyof typeof REFUSALS, requestId: string) {
  const { status, error } = REFUSALS[code];

  return NextResponse.json({ error, code, requestId }, { status });
}

export const GET = withOperatorOperation(
  async ({ request, sessionClient, requestId }) => {
    const search = searchSchema.safeParse(
      request.nextUrl.searchParams.get("search") ?? "",
    );

    if (!search.success) {
      return refuse("INVALID_INPUT", requestId);
    }

    const { data, error } = await sessionClient.rpc("operator_organizations", {
      p_search: search.data,
      p_limit: ORGANIZATIONS_SHOWN,
    });

    if (error?.code === "42501") {
      return refuse("FORBIDDEN", requestId);
    }

    if (error?.code === "22023") {
      return refuse("INVALID_INPUT", requestId);
    }

    const answer = operatorOrganizationsAnswerSchema.safeParse(data);

    return error || !answer.success
      ? refuse("INTERNAL_ERROR", requestId)
      : NextResponse.json(answer.data);
  },
);
