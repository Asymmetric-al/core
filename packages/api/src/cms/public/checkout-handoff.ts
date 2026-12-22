import type { PublicRequestContext } from "./context";

export const PUBLIC_CHECKOUT_ENTRY_METHOD = "public_checkout";

export const DEFAULT_CHECKOUT_PARTY_KIND = "person";

export type CheckoutHandoffTarget =
  | { missionaryId: string; fundId: null }
  | { missionaryId: null; fundId: string }
  | { missionaryId: null; fundId: null };

export type CheckoutHandoffTargetDraft =
  | { missionaryId: string; fundId?: null }
  | { missionaryId?: null; fundId: string }
  | { missionaryId?: null; fundId?: null };

export type CheckoutHandoffAttribution = {
  siteId: string | null;
  sourceCode: string | null;
  currency: string | null;
  locale: string | null;
  entryMethod: typeof PUBLIC_CHECKOUT_ENTRY_METHOD;
};

export type CheckoutTributeAnnotation = {
  tributeType: string | null;
  honoree: string | null;
  notifyPartyReference: string | null;
};

export type CheckoutGivingIntentHints = {
  dafIntent: string | null;
  matchingIntent: string | null;
  employerIntent: string | null;
};

export type CheckoutHandoff = {
  target: CheckoutHandoffTarget;
  suggestedAmount: string | null;
  suggestedFrequency: string | null;
  attribution: CheckoutHandoffAttribution;
  tribute: CheckoutTributeAnnotation;
  intent: CheckoutGivingIntentHints;
  partyKind: string;
  orgType: string | null;
};

export type CheckoutHandoffDraft = {
  target?: CheckoutHandoffTargetDraft;
  suggestedAmount?: string | null;
  suggestedFrequency?: string | null;
  attribution?: Partial<
    Omit<CheckoutHandoffAttribution, "entryMethod" | "siteId">
  >;
  tribute?: Partial<CheckoutTributeAnnotation>;
  intent?: Partial<CheckoutGivingIntentHints>;
  partyKind?: string;
  orgType?: string | null;
};

export const CHECKOUT_HANDOFF_PARAM_NAMES = {
  missionaryId: "missionary_id",
  fundId: "fund_id",
  suggestedAmount: "amount",
  suggestedFrequency: "frequency",
  siteId: "site_id",
  sourceCode: "source_code",
  currency: "currency",
  locale: "locale",
  entryMethod: "entry_method",
  tributeType: "tribute_type",
  honoree: "honoree",
  notifyPartyReference: "notify_party_ref",
  dafIntent: "daf_intent",
  matchingIntent: "matching_intent",
  employerIntent: "employer_intent",
  partyKind: "party_kind",
  orgType: "org_type",
} as const;

function buildCheckoutHandoffTarget(
  draft: CheckoutHandoffTargetDraft | undefined,
): CheckoutHandoffTarget {
  const missionaryId = draft?.missionaryId ?? null;
  const fundId = draft?.fundId ?? null;

  if (missionaryId !== null && fundId !== null) {
    throw new Error(
      "Checkout handoff must have at most one designation target",
    );
  }

  if (missionaryId !== null) {
    return { missionaryId, fundId: null };
  }

  if (fundId !== null) {
    return { missionaryId: null, fundId };
  }

  return { missionaryId: null, fundId: null };
}

function setParam(
  params: URLSearchParams,
  name: string,
  value: string | null,
): void {
  if (value === null || value === "") {
    return;
  }

  params.set(name, value);
}

export function buildCheckoutHandoff(
  context: PublicRequestContext,
  draft: CheckoutHandoffDraft = {},
): CheckoutHandoff {
  return {
    target: buildCheckoutHandoffTarget(draft.target),
    suggestedAmount: draft.suggestedAmount ?? null,
    suggestedFrequency: draft.suggestedFrequency ?? null,
    attribution: {
      siteId: context.siteId,
      sourceCode: draft.attribution?.sourceCode ?? null,
      currency: draft.attribution?.currency ?? null,
      locale: draft.attribution?.locale ?? null,
      entryMethod: PUBLIC_CHECKOUT_ENTRY_METHOD,
    },
    tribute: {
      tributeType: draft.tribute?.tributeType ?? null,
      honoree: draft.tribute?.honoree ?? null,
      notifyPartyReference: draft.tribute?.notifyPartyReference ?? null,
    },
    intent: {
      dafIntent: draft.intent?.dafIntent ?? null,
      matchingIntent: draft.intent?.matchingIntent ?? null,
      employerIntent: draft.intent?.employerIntent ?? null,
    },
    partyKind: draft.partyKind ?? DEFAULT_CHECKOUT_PARTY_KIND,
    orgType: draft.orgType ?? null,
  };
}

export function checkoutHandoffSearchParams(
  _context: PublicRequestContext,
  handoff: CheckoutHandoff,
): URLSearchParams {
  const params = new URLSearchParams();
  const names = CHECKOUT_HANDOFF_PARAM_NAMES;

  setParam(params, names.missionaryId, handoff.target.missionaryId);
  setParam(params, names.fundId, handoff.target.fundId);
  setParam(params, names.suggestedAmount, handoff.suggestedAmount);
  setParam(params, names.suggestedFrequency, handoff.suggestedFrequency);
  setParam(params, names.siteId, handoff.attribution.siteId);
  setParam(params, names.sourceCode, handoff.attribution.sourceCode);
  setParam(params, names.currency, handoff.attribution.currency);
  setParam(params, names.locale, handoff.attribution.locale);
  setParam(params, names.entryMethod, handoff.attribution.entryMethod);
  setParam(params, names.tributeType, handoff.tribute.tributeType);
  setParam(params, names.honoree, handoff.tribute.honoree);
  setParam(
    params,
    names.notifyPartyReference,
    handoff.tribute.notifyPartyReference,
  );
  setParam(params, names.dafIntent, handoff.intent.dafIntent);
  setParam(params, names.matchingIntent, handoff.intent.matchingIntent);
  setParam(params, names.employerIntent, handoff.intent.employerIntent);
  setParam(params, names.partyKind, handoff.partyKind);
  setParam(params, names.orgType, handoff.orgType);

  return params;
}
