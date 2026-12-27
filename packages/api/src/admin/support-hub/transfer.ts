import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  SUPPORT_CONVERSATION_TRANSFERRED,
  SUPPORT_TRANSFER_UNAVAILABLE,
  supportTransferAnswer,
} from "./answers";
import { getSupportHubRequestSessionClient } from "./request-context";
import { ApiHttpError, logApiError } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

type ConversationRoute = { params: Promise<{ id: string }> };

const REFUSED = new Map([
  [
    "42501",
    { status: 403, error: "Only an active Support agent can do this." },
  ],
  ["22004", { status: 403, error: "Forbidden" }],
  ["P0002", { status: 404, error: "Not found" }],
]);

function refuse(status: number, body: { error: string; code?: string }) {
  return NextResponse.json(body, { status, headers: SESSION_CACHE_HEADERS });
}

export const POST = withOperation<ConversationRoute>(
  async ({ sessionClient }, context) => {
    const id = (await context?.params)?.id ?? "";

    const { data, error } = await sessionClient.rpc(
      "transfer_support_conversation",
      { p_conversation_id: id },
    );

    if (error?.hint === "SUPPORT_TRANSFER_UNAVAILABLE") {
      return refuse(409, {
        error: SUPPORT_TRANSFER_UNAVAILABLE,
        code: error.hint,
      });
    }

    const refusal = REFUSED.get(error?.code ?? "");

    if (refusal) {
      return refuse(refusal.status, { error: refusal.error });
    }

    const answer = supportTransferAnswer.safeParse(data);

    if (error || !answer.success) {
      logApiError(
        "admin.support-hub.transfer",
        error ?? new Error("The database gave an unexpected answer."),
      );
      throw new ApiHttpError(500, "Couldn’t transfer this conversation.");
    }

    return NextResponse.json(answer.data, { headers: SESSION_CACHE_HEADERS });
  },
  { capability: "admin.dashboard.access" },
);

export async function missingSupportConversation(
  conversationId: string,
): Promise<Response> {
  const client = getSupportHubRequestSessionClient();

  const { data, error } = client
    ? await client.rpc("support_conversation_was_transferred", {
        p_conversation_id: conversationId,
      })
    : { data: false, error: null };

  if (error) {
    throw error;
  }

  const answer = z.boolean().safeParse(data);

  if (!answer.success) {
    throw new Error("Could not confirm the Support conversation transfer.");
  }

  return answer.data
    ? refuse(410, {
        error: SUPPORT_CONVERSATION_TRANSFERRED,
        code: "SUPPORT_CONVERSATION_TRANSFERRED",
      })
    : refuse(404, { error: "Not found" });
}
