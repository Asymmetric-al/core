import type { JsonObject } from "@asym/database/types";
import { z } from "zod";

import { cardFeeOf } from "./card-fee";
import { fundTermsOf } from "./fund-terms";
import type { CheckoutTerms } from "./fund-terms";
import type { CardFee } from "../fee-policy";

export type GivingConfigCommand =
  | "checkout_giving_config"
  | "checkout_shown_terms"
  | "checkout_card_fee"
  | "signed_in_gift_for_fund"
  | "signed_in_gift_for_worker"
  | "signed_in_giver_starts_unnamed";

export type GivingConfigRpc = (
  fn: GivingConfigCommand,
  args: JsonObject,
  signal?: AbortSignal,
) => Promise<{
  data: unknown;
  error: { code?: string; message: string } | null;
}>;

export type GivingReadDeps = {
  enabled: () => boolean;
  publishableKey: () => string | undefined;
  rpc: () => GivingConfigRpc | null;
};

export const configRowSchema = z.object({
  connected_account_id: z.string().regex(/^acct_[A-Za-z0-9]+$/),
  way_back_host: z.string().min(1).max(300).nullable(),
  recipient_name: z.string().nullish(),
  fund_terms: z.json().optional(),
  card_fee: z.json().optional(),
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

type ConfigRow = z.infer<typeof configRowSchema>;

export type GivingTarget = { fund_id: string } | { missionary_id: string };

export type OpenGiving = { publishableKey: string; call: GivingConfigRpc };

export type GivingConfig = {
  publishableKey: string;
  connectedAccountId: string;
  wayBackHost: string | null;
  recipientName: string | null;
  needsLegalName?: boolean;
  fundTerms?: CheckoutTerms[];
  cardFee?: CardFee;
};

export const configOf = (
  publishableKey: string,
  row: ConfigRow,
): GivingConfig => {
  const fundTerms = fundTermsOf(row.fund_terms);
  const cardFee = cardFeeOf(row.card_fee);

  return {
    publishableKey,
    connectedAccountId: row.connected_account_id,
    wayBackHost: row.way_back_host,
    recipientName: shownName(row.recipient_name),
    ...(fundTerms.length > 0 && { fundTerms }),
    ...(cardFee && { cardFee }),
  };
};

export function openGiving(deps: GivingReadDeps): OpenGiving | null {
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
