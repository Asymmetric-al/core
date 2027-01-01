import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ApiHttpError } from "../../shared/api-http-error";
import { readCappedBody } from "../../shared/capped-body";
import type { ReceivingIngress } from "../receiving/ingress";
import { receivingIngress } from "../sender-secrets";

const MAX_CALL_BYTES = 1024 * 1024;

const signedCallSchema = z.object({
  addressIds: z.tuple([z.guid()]),
  eventId: z.string().min(1).max(256),
  timestamp: z.string().min(1),
  signature: z.string().min(1),
});

const refusal = (status: number, code: string) =>
  NextResponse.json({ accepted: false, code }, { status });

function textOf(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    return null;
  }
}

export async function takeSignedCall(
  request: NextRequest,
  ingress: ReceivingIngress,
): Promise<NextResponse> {
  const { headers, nextUrl } = request;

  const named = signedCallSchema.safeParse({
    addressIds: nextUrl.searchParams.getAll("id"),
    eventId: headers.get("svix-id"),
    timestamp: headers.get("svix-timestamp"),
    signature: headers.get("svix-signature"),
  });

  if (!named.success) {
    return refusal(401, "call_refused");
  }

  let bytes: Uint8Array;

  try {
    bytes = await readCappedBody(request, {
      maxBytes: MAX_CALL_BYTES,
      tooLarge: "call_too_large",
      unreadable: "call_unreadable",
    });
  } catch (error) {
    if (error instanceof ApiHttpError) {
      return refusal(error.status, error.message);
    }

    throw error;
  }

  const body = textOf(bytes);

  if (body === null) {
    return refusal(401, "call_refused");
  }

  const { addressIds, eventId, timestamp, signature } = named.data;

  const answer = await ingress.take({
    addressId: addressIds[0],
    eventId,
    headers: {
      "svix-id": eventId,
      "svix-timestamp": timestamp,
      "svix-signature": signature,
    },
    body,
  });

  if (answer.outcome === "taken") {
    return NextResponse.json({ accepted: true, result: answer.result });
  }

  return answer.outcome === "refused"
    ? refusal(401, "call_refused")
    : refusal(503, answer.code);
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return await takeSignedCall(request, receivingIngress);
}
