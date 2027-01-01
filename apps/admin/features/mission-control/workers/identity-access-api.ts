import {
  accessRequestBodySchema,
  changedSchema,
  decisionBodySchema,
  emergencyBodySchema,
  identityAccessAnswerSchema,
  reviewBodySchema,
  startedEmergencySchema,
  startedRequestSchema,
} from "@asym/api/admin/worker-clearance/contract";
import { ownApiFetch } from "@asym/database/own-api";
import type { z } from "zod";

import { readRoute, writeRoute } from "../route-answer";

const base = "/api/admin/worker-clearance";
const access = `${base}/access`;

export async function readAccess(partyId: string) {
  return await readRoute(
    () =>
      ownApiFetch(`${access}?partyId=${encodeURIComponent(partyId)}`, {
        cache: "no-store",
      }),
    identityAccessAnswerSchema,
    {
      refused: "You can’t review this access.",
      unread: "Couldn’t confirm access. Check again before making changes.",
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
