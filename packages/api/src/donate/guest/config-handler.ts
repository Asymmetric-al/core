import { isOrganizationNameRequest } from "@asym/auth/organization-name";
import { withinPublicReadDeadline } from "@asym/auth/release-admission";
import type { Json, JsonObject } from "@asym/database/types";
import { z } from "zod";

import { fundTermsOf } from "./fund-terms";
import type { FundTerms } from "./fund-terms";
import { noDonorAccount } from "./intake-handler";
import type { GuestActor } from "./intake-handler";

export type GivingConfigCommand =
  | "checkout_giving_config"
  | "checkout_shown_terms"
  | "signed_in_gift_for_fund"
  | "signed_in_gift_for_worker"
  | "signed_in_giver_starts_unnamed";

export type NameStart = "show" | "hide" | "unread";

export type GivingConfigRpc = (
  fn: GivingConfigCommand,
  args: JsonObject,
  signal?: AbortSignal,
) => Promise<{
  data: unknown;
  error: { code?: string; message: string } | null;
}>;

export type GivingConfigDeps = {
  enabled: () => boolean;
  publishableKey: () => string | undefined;
  rpc: () => GivingConfigRpc | null;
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

const configRowSchema = z.object({
  connected_account_id: z.string().regex(/^acct_[A-Za-z0-9]+$/),
  way_back_host: z.string().min(1).max(300).nullable(),
  recipient_name: z.string().nullish(),
  fund_terms: z.json().optional(),
  verified_held_key: z.string().optional(),
  needs_legal_name: z.boolean().optional(),
});

const rowsSchema = z.tuple([configRowSchema]);

const NAME_MAX = 300;

const UNSHOWABLE = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;

export const shownName = (name: string | null | undefined) =>
  name &&
  name.length <= NAME_MAX &&
  name.trim() !== "" &&
  !UNSHOWABLE.test(name)
    ? name
    : null;

const unavailable = () =>
  Response.json({ error: "giving_unavailable" }, { status: 503 });

type ConfigRow = z.infer<typeof configRowSchema>;

export type GivingTarget = { fund_id: string } | { missionary_id: string };

export type OpenGiving = { publishableKey: string; call: GivingConfigRpc };

export type GivingConfig = {
  publishableKey: string;
  connectedAccountId: string;
  wayBackHost: string | null;
  recipientName: string | null;
  needsLegalName?: boolean;
  fundTerms?: FundTerms[];
};

const configOf = (publishableKey: string, row: ConfigRow): GivingConfig => {
  const fundTerms = fundTermsOf(row.fund_terms);

  return {
    publishableKey,
    connectedAccountId: row.connected_account_id,
    wayBackHost: row.way_back_host,
    recipientName: shownName(row.recipient_name),
    ...(fundTerms.length > 0 && { fundTerms }),
  };
};

export function openGiving(deps: GivingConfigDeps): OpenGiving | null {
  let enabled: boolean;
  let publishableKey: string | undefined;
  let rpc: GivingConfigRpc | null;

  try {
    enabled = deps.enabled();
    publishableKey = enabled ? deps.publishableKey()?.trim() : undefined;
    rpc = enabled ? deps.rpc() : null;
  } catch {
    return null;
  }

  if (!enabled) {
    return null;
  }

  if (!publishableKey || !/^pk_test_[A-Za-z0-9]+$/.test(publishableKey)) {
    return null;
  }

  if (!rpc) {
    return null;
  }

  return { publishableKey, call: rpc };
}

export async function askGivingConfig(
  open: OpenGiving,
  question: {
    host: string;
    targets: readonly GivingTarget[];
    surface: "website" | "donor_account";
    sourceSiteId: string | null;
    signal?: AbortSignal;
  },
): Promise<GivingConfig | null> {
  const args = {
    p_host: question.host,
    p_targets: [...question.targets],
    p_surface: question.surface,
    p_source_site: question.sourceSiteId,
  };

  let answer: Awaited<ReturnType<GivingConfigRpc>>;

  try {
    answer = await (question.signal
      ? open.call("checkout_giving_config", args, question.signal)
      : open.call("checkout_giving_config", args));
  } catch {
    return null;
  }

  if (answer.error) {
    return null;
  }

  const rows = rowsSchema.safeParse(answer.data);

  if (!rows.success) {
    return null;
  }

  return configOf(open.publishableKey, rows.data[0]);
}

async function askFundTerms(
  open: OpenGiving,
  question: {
    host: string;
    targets: readonly GivingTarget[];
    sourceSite: string | null;
  },
): Promise<FundTerms[]> {
  if (!question.targets.some((target) => "fund_id" in target)) {
    return [];
  }

  try {
    const answer = await withinPublicReadDeadline((signal) =>
      open.call(
        "checkout_shown_terms",
        {
          p_host: question.host,
          p_targets: [...question.targets],
          p_source_site: question.sourceSite,
        },
        signal,
      ),
    );

    const terms = z.json().safeParse(answer?.data);

    return answer?.error || !terms.success ? [] : fundTermsOf(terms.data);
  } catch {
    return [];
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

      const fundTerms = await askFundTerms(open, { host, targets, sourceSite });

      return configured(
        fundTerms.length > 0 ? { ...config, fundTerms } : config,
      );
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

    const wrapper: GivingConfigCommand = first.fundId
      ? "signed_in_gift_for_fund"
      : "signed_in_gift_for_worker";

    const anchor: JsonObject = first.fundId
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
        };

        if (name === "config" && heldKey) {
          requestPayload.key = heldKey;
        }

        if (name === "config" && returnHost) {
          requestPayload.return_host = returnHost;
        }

        return await open.call(wrapper, {
          ...anchor,
          p_step: name,
          p_request: requestPayload,
        });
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
