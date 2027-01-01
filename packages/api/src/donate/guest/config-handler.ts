import { isOrganizationNameRequest } from "@asym/auth/organization-name";
import { withinPublicReadDeadline } from "@asym/auth/release-admission";
import type { Json, JsonObject } from "@asym/database/types";
import { z } from "zod";

import { accountOrganizationOf } from "./account-organization";
import { cardFeeOf } from "./card-fee";
import { signedInGiftStep } from "./command-call";
import type { SignedInGiftAnchor } from "./command-call";
import {
  askGivingConfig,
  configOf,
  configRowSchema,
  openGiving,
} from "./giving-config";
import type {
  GivingConfig,
  GivingConfigRpc,
  GivingReadDeps,
  GivingTarget,
  OpenGiving,
} from "./giving-config";
import { noDonorAccount } from "./intake-handler";
import type { GuestActor } from "./intake-handler";

export { shownName } from "./giving-config";

export type { GivingConfigCommand, GivingConfigRpc } from "./giving-config";

export type NameStart = "show" | "hide" | "unread";

export type GivingConfigDeps = GivingReadDeps & {
  resolveActor?: (request: Request) => Promise<GuestActor | null>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const bodySchema = z.object({
  targets: z
    .array(
      z
        .object({
          fundId: z.string().regex(UUID).optional(),
          missionaryId: z.string().regex(UUID).optional(),
        })
        .refine(
          (target) =>
            (target.fundId === undefined) !==
            (target.missionaryId === undefined),
        ),
    )
    .min(1)
    .max(99),
  surface: z.enum(["website", "donor_account"]).default("website"),
  sourceSiteId: z.string().max(100).nullish(),
  key: z.json().optional(),
  returnHost: z.json().optional(),
});

const heldKeySchema = z.string().min(1).max(200);

const heldKeyOf = (key: Json | undefined) => {
  const parsed = heldKeySchema.safeParse(key);

  return parsed.success ? parsed.data : null;
};

const HOST =
  /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

const returnHostSchema = z.string().max(253).regex(HOST);

const returnHostOf = (host: Json | undefined) => {
  const parsed = returnHostSchema.safeParse(host);

  return parsed.success ? parsed.data : null;
};

const unavailable = () =>
  Response.json({ error: "giving_unavailable" }, { status: 503 });

async function askSaved(
  ask: (signal: AbortSignal) => ReturnType<GivingConfigRpc>,
): Promise<Json | undefined> {
  try {
    const answer = await withinPublicReadDeadline(ask);

    return answer?.error ? undefined : z.json().safeParse(answer?.data).data;
  } catch {
    return undefined;
  }
}

async function askNameStart(
  open: OpenGiving,
  target: GivingTarget,
  userId: string,
): Promise<NameStart> {
  try {
    const answer = await withinPublicReadDeadline((signal) =>
      open.call(
        "signed_in_giver_starts_unnamed",
        {
          p_fund_id: "fund_id" in target ? target.fund_id : null,
          p_missionary_id:
            "missionary_id" in target ? target.missionary_id : null,
          p_user_id: userId,
        },
        signal,
      ),
    );

    const unnamed = z.boolean().safeParse(answer?.data);

    if (!answer || answer.error || !unnamed.success) {
      return "unread";
    }

    return unnamed.data ? "hide" : "show";
  } catch {
    return "unread";
  }
}

export function createGivingConfigHandler(deps: GivingConfigDeps) {
  return async function POST(request: Request): Promise<Response> {
    const open = openGiving(deps);

    if (!open) {
      return unavailable();
    }

    const host = request.headers.get("host")?.trim();

    if (!host) {
      return unavailable();
    }

    let raw: unknown;

    try {
      raw = await request.json();
    } catch {
      return unavailable();
    }

    const parsed = bodySchema.safeParse(raw);

    if (!parsed.success) {
      return unavailable();
    }

    const targets = parsed.data.targets.map((target): GivingTarget =>
      target.fundId
        ? { fund_id: target.fundId }
        : { missionary_id: target.missionaryId ?? "" },
    );

    const sourceSite =
      parsed.data.sourceSiteId && UUID.test(parsed.data.sourceSiteId)
        ? parsed.data.sourceSiteId
        : null;

    const configured = (value: GivingConfig) => {
      const response = Response.json(value);

      response.headers.set(
        "X-Asym-Monthly-Start",
        new Date().toISOString().slice(0, 10),
      );

      return response;
    };

    if (isOrganizationNameRequest(request)) {
      if (parsed.data.surface === "donor_account") {
        return unavailable();
      }

      const config = await askGivingConfig(open, {
        host,
        targets,
        surface: "website",
        sourceSiteId: sourceSite,
      });

      if (!config) {
        return unavailable();
      }

      const [snapshot, savedFee] = await Promise.all([
        askSaved((signal) =>
          open.call(
            "checkout_shown_terms",
            {
              p_host: host,
              p_targets: { with_config: targets },
              p_source_site: sourceSite,
            },
            signal,
          ),
        ),
        askSaved((signal) =>
          open.call("checkout_card_fee", { p_host: host }, signal),
        ),
      ]);

      const current = configRowSchema.safeParse(snapshot);
      const termsOnly = Array.isArray(snapshot);

      if (!current.success && snapshot !== undefined && !termsOnly) {
        return unavailable();
      }

      const cardFee = cardFeeOf(savedFee);

      const value = current.success
        ? configOf(open.publishableKey, current.data)
        : config;

      const response = configured({
        ...value,
        ...(cardFee && { cardFee }),
      });

      const terms = current.data?.fund_terms;

      if (
        current.data?.recipient_name !== undefined &&
        Array.isArray(terms) &&
        terms.length === (value.fundTerms?.length ?? 0)
      ) {
        response.headers.set(
          "X-Asym-Checkout-Terms-Count",
          String(terms.length),
        );
      }

      return response;
    }

    if (parsed.data.surface !== "donor_account") {
      return unavailable();
    }

    let actor: GuestActor | null;

    try {
      actor = (await deps.resolveActor?.(request)) ?? null;
    } catch {
      return unavailable();
    }

    if (!actor) {
      return Response.json({ error: "sign_in_required" }, { status: 401 });
    }

    const first = parsed.data.targets.at(0);
    const firstTarget = targets.at(0);

    if (!first || !firstTarget) {
      return unavailable();
    }

    const anchor: SignedInGiftAnchor = first.fundId
      ? { p_fund_id: first.fundId }
      : { p_missionary_id: first.missionaryId ?? null };

    const heldKey = heldKeyOf(parsed.data.key);
    const returnHost = returnHostOf(parsed.data.returnHost);

    const step = async (name: string) => {
      try {
        const requestPayload: JsonObject = {
          host,
          actor,
          targets,
          source_site: sourceSite,
          ...accountOrganizationOf(request),
        };

        if (name === "config" && heldKey) {
          requestPayload.key = heldKey;
        }

        if (name === "config" && returnHost) {
          requestPayload.return_host = returnHost;
        }

        return await open.call(
          ...signedInGiftStep(anchor, name, requestPayload),
        );
      } catch {
        return { data: null, error: { message: "rpc_failed" } };
      }
    };

    const [answer, nameStart] = await Promise.all([
      step("config"),
      askNameStart(open, firstTarget, actor.user_id),
    ]);

    if (
      answer.error?.code === "42501" &&
      answer.error.message === "donor_assignment_required"
    ) {
      return noDonorAccount(await step("guest_way"));
    }

    if (answer.error) {
      return unavailable();
    }

    const row = configRowSchema.safeParse(answer.data);

    if (!row.success) {
      return unavailable();
    }

    const responseBody: GivingConfig & {
      verifiedHeldKey?: string;
      actorUserId?: string;
      nameStart: NameStart;
    } = { ...configOf(open.publishableKey, row.data), nameStart };

    if (row.data.verified_held_key) {
      responseBody.verifiedHeldKey = row.data.verified_held_key;
      responseBody.actorUserId = actor.user_id;
    }

    if (row.data.needs_legal_name !== undefined) {
      responseBody.needsLegalName = row.data.needs_legal_name;
    }

    return configured(responseBody);
  };
}
