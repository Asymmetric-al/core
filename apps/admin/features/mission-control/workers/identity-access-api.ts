import {
  accessRequestBodySchema,
  changedSchema,
  decisionBodySchema,
  emergencyBodySchema,
  identityAccessAnswerSchema,
  reviewBodySchema,
  sensitiveReadsAnswerSchema,
  startedEmergencySchema,
  startedRequestSchema,
} from "@asym/api/admin/worker-clearance/contract";
import { ownApiFetch } from "@asym/database/own-api";
import type { z } from "zod";

import { readRoute, writeRoute } from "../route-answer";

const base = "/api/admin/worker-clearance";
const access = `${base}/access`;

export async function readAccess(partyId: string | null) {
  return await readRoute(
    () =>
      ownApiFetch(
        partyId === null
          ? access
          : `${access}?partyId=${encodeURIComponent(partyId)}`,
        { cache: "no-store" },
      ),
    identityAccessAnswerSchema,
    {
      refused: "You can’t review this access.",
      unread: "Couldn’t confirm access. Check again before making changes.",
    },
  );
}

export async function readSensitiveReads(
  grantId: string | null,
  after: { read_at: string; id: string } | null,
) {
  const query = new URLSearchParams({ category: "security" });

  if (grantId !== null) {
    query.set("grantId", grantId);
  }

  if (after !== null) {
    query.set("beforeAt", after.read_at);
    query.set("beforeId", after.id);
  }

  return await readRoute(
    () => ownApiFetch(`${base}/audit?${query}`, { cache: "no-store" }),
    sensitiveReadsAnswerSchema.refine(
      ({ reads }) =>
        grantId === null || reads.every((read) => read.grant_id === grantId),
    ),
    {
      refused: "You can’t see these reads.",
      unread: "Couldn’t load the reads.",
    },
  );
}

type AccessCommand =
  | z.output<typeof accessRequestBodySchema>
  | z.output<typeof emergencyBodySchema>
  | z.output<typeof decisionBodySchema>
  | z.output<typeof reviewBodySchema>;

async function send(
  url: string,
  body: AccessCommand | null,
  schema: z.ZodType,
) {
  await writeRoute(
    () =>
      ownApiFetch(
        url,
        body === null
          ? { method: "DELETE" }
          : {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
              },
              body: JSON.stringify(body),
            },
      ),
    schema,
    { refused: "The access change was refused." },
  );
}

export function askForAccess(
  partyId: string,
  reason: string,
  days: number | null,
) {
  return send(
    `${base}/workers/${encodeURIComponent(partyId)}/request`,
    accessRequestBodySchema.parse({
      requestId: crypto.randomUUID(),
      reason,
      days,
    }),
    startedRequestSchema,
  );
}

export function openEmergency(partyId: string, reason: string) {
  return send(
    `${base}/workers/${encodeURIComponent(partyId)}/emergency`,
    emergencyBodySchema.parse({ requestId: crypto.randomUUID(), reason }),
    startedEmergencySchema,
  );
}

export function decideAccess(
  grantId: string,
  decision: z.input<typeof decisionBodySchema>,
) {
  return send(
    `${access}/${encodeURIComponent(grantId)}/decision`,
    decisionBodySchema.parse(decision),
    changedSchema,
  );
}

export function endAccess(grantId: string) {
  return send(`${access}/${encodeURIComponent(grantId)}`, null, changedSchema);
}

export function reviewEmergency(grantId: string, note: string) {
  return send(
    `${access}/${encodeURIComponent(grantId)}/review`,
    reviewBodySchema.parse({ note }),
    changedSchema,
  );
}
