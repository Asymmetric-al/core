import { isOrganizationNameRequest } from "@asym/auth/organization-name";
import { z } from "zod";

import { accountOrganizationOf } from "./account-organization";
import { normalizeRequestHost } from "./challenge";
import type { GuestActor } from "./intake-handler";
import type { RecurringRpc } from "./recurring-intake-handler";

const attempt = z.strictObject({
  key: z.guid(),
  monthly: z.boolean(),
  target: z.strictObject({
    kind: z.enum(["fund", "missionary"]),
    id: z.guid(),
  }),
});

const question = z.union([
  attempt.extend({ intakeId: z.guid() }),
  attempt.extend({ paymentIntentId: z.string().regex(/^pi_[A-Za-z0-9]+$/) }),
]);

const maxQuestionBytes = 1024;

async function readQuestion(request: Request) {
  const length = Number(request.headers.get("content-length"));

  if (!request.body || !(length <= maxQuestionBytes)) {
    return null;
  }

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let body = "";

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      return question.parse(JSON.parse(body + decoder.decode()));
    }

    size += value.byteLength;

    if (size > maxQuestionBytes) {
      await reader.cancel();

      return null;
    }

    body += decoder.decode(value, { stream: true });
  }
}

function answer(state: "paid" | "canceled" | "pending" = "pending") {
  return Response.json(
    { state },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export function createPaymentStateHandler(deps: {
  enabled: () => boolean;
  rpc: () => RecurringRpc | null;
  resolveActor: () => Promise<GuestActor | null>;
}) {
  return async function readPayment(request: Request) {
    try {
      if (!deps.enabled()) {
        return Response.json(
          { error: "giving_unavailable" },
          { status: 503, headers: { "Cache-Control": "private, no-store" } },
        );
      }

      const host = request.headers.get("host")?.trim();
      const parsed = await readQuestion(request);

      if (!host || !normalizeRequestHost(host) || !parsed) {
        return answer();
      }

      const { account_organization: organization } =
        accountOrganizationOf(request);

      if (organization === null) {
        return answer();
      }

      const guest = isOrganizationNameRequest(request);
      const actor = guest ? null : await deps.resolveActor();
      const rpc = deps.rpc();

      if ((!guest && !actor) || !rpc) {
        return answer();
      }

      const { key, monthly, target } = parsed;
      const fund = target.kind === "fund";

      const result = await rpc("checkout_payment_state", {
        p_account_organization: organization ?? null,
        p_host: host,
        p_key: key,
        p_intake_id: "intakeId" in parsed ? parsed.intakeId : null,
        p_payment_intent:
          "paymentIntentId" in parsed ? parsed.paymentIntentId : null,
        p_user_id: actor?.user_id ?? null,
        p_monthly: monthly,
        p_fund_id: fund ? target.id : null,
        p_missionary_id: fund ? null : target.id,
      });

      if (
        result.error ||
        (result.data !== "paid" && result.data !== "canceled")
      ) {
        return answer();
      }

      return answer(result.data);
    } catch {
      return answer();
    }
  };
}
