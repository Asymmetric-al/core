import { isOrganizationNameRequest } from "@asym/auth/organization-name";
import { visitorAddress } from "@asym/auth/visitor-address";
import { z } from "zod";

import { normalizeRequestHost } from "./challenge";
import type { GuestActor } from "./intake-handler";
import type { RecurringRpc } from "./recurring-intake-handler";

const question = z.strictObject({
  key: z.guid(),
  intakeId: z.guid(),
  monthly: z.boolean(),
  target: z.strictObject({
    kind: z.enum(["fund", "missionary"]),
    id: z.guid(),
  }),
});

const admitted = z.object({ admitted: z.literal(true) });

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
      const address = visitorAddress(request);
      const parsed = question.safeParse(await request.json());

      if (!host || !normalizeRequestHost(host) || !address || !parsed.success) {
        return answer();
      }

      const guest = isOrganizationNameRequest(request);
      const actor = guest ? null : await deps.resolveActor();
      const rpc = deps.rpc();

      if ((!guest && !actor) || !rpc) {
        return answer();
      }

      const { key, intakeId, monthly, target } = parsed.data;
      const fund = target.kind === "fund";

      const limit = actor
        ? await rpc(
            fund ? "signed_in_gift_for_fund" : "signed_in_gift_for_worker",
            {
              ...(fund
                ? { p_fund_id: target.id }
                : { p_missionary_id: target.id }),
              p_step: "limit",
              p_request: { host, key, actor, address },
            },
          )
        : await rpc("take_intake_attempt", {
            p_host: host,
            p_surface: "website",
            p_address: address,
            p_client_key: key,
            p_user_id: null,
          });

      if (limit.error || !admitted.safeParse(limit.data).success) {
        return answer();
      }

      const result = await rpc("checkout_payment_state", {
        p_host: host,
        p_key: key,
        p_intake_id: intakeId,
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
