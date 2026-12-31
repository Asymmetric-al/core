import { isOrganizationNameRequest } from "@asym/auth/organization-name";
import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import type { JsonObject } from "@asym/database/types";
import { z } from "zod";

import { accountOrganizationOf } from "./account-organization";
import { shownName } from "./config-handler";
import type { GuestActor } from "./intake-handler";
import type { RecurringRpc } from "./recurring-intake-handler";
import { RecurringRestartTerms } from "../recurring-contract";
import type { RecurringRestartTermsRow } from "../recurring-contract";

type Dependencies = {
  enabled: () => boolean;
  rpc: () => RecurringRpc | null;
  resolveActor: (request: Request) => Promise<GuestActor | null>;
};

const bodySchema = z.object({ groupId: z.guid() });

const answer = (status: number, body: JsonObject) =>
  Response.json(body, { status, headers: SESSION_CACHE_HEADERS });

const unavailable = () => answer(503, { error: "giving_unavailable" });

function termsOf(terms: RecurringRestartTermsRow) {
  if (terms.state !== "ready") {
    return { state: terms.state, groupId: terms.group_id };
  }

  return {
    state: terms.state,
    groupId: terms.group_id,
    stoppedOn: terms.stopped_on,
    currency: terms.currency,
    coverFees: terms.cover_fees,
    wasAnonymous: terms.was_anonymous,
    hadFinalDate: terms.had_final_date,
    restartedAs: terms.restarted_as.map((gift) => ({
      groupId: gift.group_id,
      startedFrom: gift.started_from,
      startedOn: gift.started_on,
      state: gift.state,
      targets: gift.targets,
    })),
    destinations: terms.destinations.map((destination) =>
      destination.open
        ? {
            ...(destination.fund_id === undefined
              ? { missionaryId: destination.missionary_id }
              : { fundId: destination.fund_id }),
            amountCents: destination.amount_cents,
            open: true,
            label: shownName(destination.label),
          }
        : { amountCents: destination.amount_cents, open: false },
    ),
  };
}

export function createRestartTermsHandler(deps: Dependencies) {
  return async function POST(request: Request): Promise<Response> {
    try {
      const rpc = deps.enabled() ? deps.rpc() : null;

      if (!rpc || isOrganizationNameRequest(request)) {
        return unavailable();
      }

      const actor = await deps.resolveActor(request);

      if (!actor) {
        return answer(401, { error: "sign_in_required" });
      }

      const raw: unknown = await request.json().catch(() => null);
      const body = bodySchema.safeParse(raw);

      const { data, error } = body.success
        ? await rpc("recurring_restart_terms", {
            p_group: body.data.groupId,
            p_actor: { ...actor, ...accountOrganizationOf(request) },
          })
        : { data: null, error: { code: "P0002", message: "" } };

      if (error) {
        return error.code === "P0002"
          ? answer(404, { error: "restart_unavailable" })
          : unavailable();
      }

      return answer(200, termsOf(RecurringRestartTerms.parse(data)));
    } catch {
      return unavailable();
    }
  };
}
