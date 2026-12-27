"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { runDetached } from "../detached";
import { parseJsonResponse } from "../http/parse-json-response";
import { readErrorStatus, useListLoadOptions } from "../load-failure";
import { jsonObjectSchema } from "../types/json";

import type { JsonObject } from "../types/json";

import type { Query, QueryClient } from "@tanstack/react-query";

export type DonorPortalDonation = {
  id: string;
  date: string;
  dateKind?: "started";
  amountCents: number;
  amount: number;
  /** Refunded so far; a partly refunded gift is still Paid. */
  refundedAmountCents?: number;
  /** Posted dispute losses in minor units, net of reinstatements. */
  reversedAmountCents?: number;
  refundedAmount?: number;
  currency: string;
  status:
    | "Paid"
    | "Received"
    | "Processing"
    | "Failed"
    | "Refunded"
    | "Voided"
    | "Reversed";
  type: "Recurring" | "One-Time";
  method: string;
  statementYear: number | null;
  designation: {
    id: string | null;
    name: string;
    type: "missionary" | "fund" | "general";
    avatarUrl: string | null;
  };
  /** The missionary the gift supports, when it supports one. */
  missionary: DonorPortalGiftMissionary | null;
  /** The fund it was designated to, when it has one. */
  fund: DonorPortalGiftFund | null;
  purposes?: DonorPortalGiftPurpose[];
  feeCoverCents?: number;
};

export type DonorPortalGiftPurpose = {
  id: string | null;
  name: string;
  type: "missionary" | "fund" | "general";
  amountCents: number | null;
  keptCents?: number;
};

export type DonorPortalGiftMissionary = {
  id: string;
  name: string;
  avatarUrl: string | null;
};

export type DonorPortalGiftFund = {
  id: string;
  name: string;
};

export type DonorPortalRecurringGift = {
  id: string;
  amountCents: number;
  amount: number;
  currency: string;
  frequency: string;
  status: string;
  startedAt: string | null;
  endsAt: string | null;
  nextChargeAt: string | null;
  stripeSubscriptionId: string | null;
  paymentMethodLabel: string;
  totalPaidCents: number;
  totalExpectedCents: number;
  paymentsCompleted: number;
  paymentsRemaining: number | null;
  designation: DonorPortalDonation["designation"];
  missionary: DonorPortalGiftMissionary | null;
  fund: DonorPortalGiftFund | null;
};

export type DonorPortalSnapshot = {
  profile?: {
    id?: string;
    displayName?: string;
    firstName?: string | null;
    lastName?: string | null;
    fullName?: string | null;
    email?: string | null;
    phone?: string | null;
    avatarUrl?: string | null;
  };
  donor?: {
    id: string;
    name?: string | null;
    status: string;
    joinedDate: string | null;
    preferredContact: string;
    receiptEmailFrequency: string;
    defaultUpdateFrequency: string | null;
    preferredLanguage: string;
    doNotContact: boolean;
    doNotEmail: boolean;
    newsOptOut: boolean;
    givingPreferences: JsonObject;
    address: DonorPortalAddress | null;
    stripeCustomerConfigured: boolean;
  };
  summary?: {
    yearToDateCents?: number | null;
    yearToDateByCurrency?: {
      currency: string;
      amountCents: number;
      amount: number;
    }[];
    lifetimeGivenCents?: number;
    giftCount?: number;
    activeRecurringGiftCount?: number;
    supportedDesignationCount?: number;
    receiptCount?: number;
    statementYears?: number[];
    latestImpactLabel?: string | null;
  };
  donations?: DonorPortalDonation[];
  /**
   * False when only the newest gifts were loaded, so totals over `donations`
   * can miss older gifts. Absent means the list is complete.
   */
  donationsComplete?: boolean;
  recurringGifts?: DonorPortalRecurringGift[];
  /**
   * False when only the newest recurring gifts were loaded, so a total over
   * them can miss an older active gift. Absent means the list is complete.
   */
  recurringGiftsComplete?: boolean;
  paymentMethods?: {
    id: string;
    label: string;
    source: "stripe_subscription" | "pledge" | "donation_history";
    stripeManaged: boolean;
    recurringGiftIds: string[];
  }[];
  feedPreferences?: {
    showOrgPosts: boolean;
    showMissionaryPosts: boolean;
    followOrg: boolean;
    emailOrgPosts: boolean;
    emailMissionaryPosts: boolean;
    pushOrgPosts: boolean;
    pushMissionaryPosts: boolean;
  };
  organizationWebsiteHost?: string | null;
};

export type DonorPortalAddress = {
  street: string;
  street2: string;
  city: string;
  state: string;
  zip: string;
  country: string;
};

export type DonorPortalPatch = {
  firstName?: string;
  lastName?: string;
  displayName?: string;
  phone?: string | null;
  avatarUrl?: string | null;
  preferredContact?: string;
  receiptEmailFrequency?: string;
  defaultUpdateFrequency?: string | null;
  preferredLanguage?: string;
  doNotContact?: boolean;
  newsOptOut?: boolean;
  givingPreferences?: JsonObject;
  address?: Partial<DonorPortalAddress> | null;
};

const DONOR_PORTAL_QUERY_KEY = ["donor", "portal"] as const;

const DONOR_PORTAL_HEADERS = {
  Accept: "application/json",
  "x-asym-pledge-methods": "1",
};

const giftMissionarySchema: z.ZodType<DonorPortalGiftMissionary> =
  z.looseObject({
    id: z.string(),
    name: z.string(),
    avatarUrl: z.string().nullable(),
  });

const giftFundSchema: z.ZodType<DonorPortalGiftFund> = z.looseObject({
  id: z.string(),
  name: z.string(),
});

const designationSchema: z.ZodType<DonorPortalDonation["designation"]> =
  z.looseObject({
    id: z.string().nullable(),
    name: z.string(),
    type: z.enum(["missionary", "fund", "general"]),
    avatarUrl: z.string().nullable(),
  });

const giftPurposeSchema: z.ZodType<DonorPortalGiftPurpose> = z.looseObject({
  id: z.string().nullable(),
  name: z.string(),
  type: z.enum(["missionary", "fund", "general"]),
  amountCents: z.number().nullable(),
  keptCents: z.number().optional(),
});

const donationSchema: z.ZodType<DonorPortalDonation> = z.looseObject({
  id: z.string(),
  date: z.string(),
  amountCents: z.number(),
  amount: z.number(),
  refundedAmountCents: z.number().optional(),
  reversedAmountCents: z.number().optional(),
  refundedAmount: z.number().optional(),
  currency: z.string(),
  status: z.enum([
    "Paid",
    "Received",
    "Processing",
    "Failed",
    "Refunded",
    "Voided",
    "Reversed",
  ]),
  type: z.enum(["Recurring", "One-Time"]),
  method: z.string(),
  statementYear: z.number().nullable(),
  designation: designationSchema,
  missionary: giftMissionarySchema.nullable(),
  fund: giftFundSchema.nullable(),
  purposes: z.array(giftPurposeSchema).optional(),
  feeCoverCents: z.number().optional(),
});

const recurringGiftSchema: z.ZodType<DonorPortalRecurringGift> = z.looseObject({
  id: z.string(),
  amountCents: z.number(),
  amount: z.number(),
  currency: z.string(),
  frequency: z.string(),
  status: z.string(),
  startedAt: z.string().nullable(),
  endsAt: z.string().nullable(),
  nextChargeAt: z.string().nullable(),
  stripeSubscriptionId: z.string().nullable(),
  paymentMethodLabel: z.string(),
  totalPaidCents: z.number(),
  totalExpectedCents: z.number(),
  paymentsCompleted: z.number(),
  paymentsRemaining: z.number().nullable(),
  designation: designationSchema,
  missionary: giftMissionarySchema.nullable(),
  fund: giftFundSchema.nullable(),
});

const addressSchema: z.ZodType<DonorPortalAddress> = z.looseObject({
  street: z.string(),
  street2: z.string(),
  city: z.string(),
  state: z.string(),
  zip: z.string(),
  country: z.string(),
});

const donorPortalSnapshotSchema: z.ZodType<DonorPortalSnapshot> = z.looseObject(
  {
    profile: z
      .looseObject({
        id: z.string().optional(),
        displayName: z.string().optional(),
        firstName: z.string().nullish(),
        lastName: z.string().nullish(),
        fullName: z.string().nullish(),
        email: z.string().nullish(),
        phone: z.string().nullish(),
        avatarUrl: z.string().nullish(),
      })
      .optional(),
    donor: z
      .looseObject({
        id: z.string(),
        name: z.string().nullish(),
        status: z.string(),
        joinedDate: z.string().nullable(),
        preferredContact: z.string(),
        receiptEmailFrequency: z.string(),
        defaultUpdateFrequency: z.string().nullable(),
        preferredLanguage: z.string(),
        doNotContact: z.boolean(),
        doNotEmail: z.boolean(),
        newsOptOut: z.boolean(),
        givingPreferences: jsonObjectSchema,
        address: addressSchema.nullable(),
        stripeCustomerConfigured: z.boolean(),
      })
      .optional(),
    summary: z
      .looseObject({
        yearToDateCents: z.number().nullish(),
        yearToDateByCurrency: z
          .array(
            z.looseObject({
              currency: z.string(),
              amountCents: z.number(),
              amount: z.number(),
            }),
          )
          .optional(),
        lifetimeGivenCents: z.number().optional(),
        giftCount: z.number().optional(),
        activeRecurringGiftCount: z.number().optional(),
        supportedDesignationCount: z.number().optional(),
        receiptCount: z.number().optional(),
        statementYears: z.array(z.number()).optional(),
        latestImpactLabel: z.string().nullish(),
      })
      .optional(),
    donations: z.array(donationSchema).optional(),
    donationsComplete: z.boolean().optional(),
    recurringGifts: z.array(recurringGiftSchema).optional(),
    recurringGiftsComplete: z.boolean().optional(),
    paymentMethods: z
      .array(
        z.looseObject({
          id: z.string(),
          label: z.string(),
          source: z.enum(["stripe_subscription", "pledge", "donation_history"]),
          stripeManaged: z.boolean(),
          recurringGiftIds: z.array(z.string()),
        }),
      )
      .optional(),
    feedPreferences: z
      .looseObject({
        showOrgPosts: z.boolean(),
        showMissionaryPosts: z.boolean(),
        followOrg: z.boolean(),
        emailOrgPosts: z.boolean(),
        emailMissionaryPosts: z.boolean(),
        pushOrgPosts: z.boolean(),
        pushMissionaryPosts: z.boolean(),
      })
      .optional(),
    organizationWebsiteHost: z.string().nullish(),
  },
);

const donorPortalResponseSchema = z.looseObject({
  portal: donorPortalSnapshotSchema,
});

const donorPortalSaveResponseSchema = z.looseObject({
  saved: z.literal(true),
  portal: donorPortalSnapshotSchema.nullable().catch(null),
  refreshError: z.string().min(1).optional().catch(undefined),
});

const EMPTY_DONOR_PORTAL_ADDRESS: DonorPortalAddress = {
  street: "",
  street2: "",
  city: "",
  state: "",
  zip: "",
  country: "",
};

function storedNameParts(profile: DonorPortalSnapshot["profile"] | null) {
  const firstName = profile?.firstName?.trim() || null;
  const lastName = profile?.lastName?.trim() || null;
  const fullName = profile?.fullName?.trim() || null;

  if (firstName || lastName || !fullName) {
    return { firstName, lastName, fullName, fromFullName: false };
  }

  const [head = "", ...rest] = fullName.split(/\s+/);

  return {
    firstName: head || null,
    lastName: rest.join(" ") || null,
    fullName,
    fromFullName: true,
  };
}

function patchedDonorAddress(
  current: DonorPortalAddress | null,
  patch: DonorPortalPatch["address"],
): DonorPortalAddress | null {
  if (patch === undefined) {
    return current;
  }

  if (patch === null) {
    return null;
  }

  return { ...(current ?? EMPTY_DONOR_PORTAL_ADDRESS), ...patch };
}

export function applyCommittedDonorPortalPatch(
  snapshot: DonorPortalSnapshot,
  patch: DonorPortalPatch,
): DonorPortalSnapshot {
  const personalNameChanged =
    patch.firstName !== undefined || patch.lastName !== undefined;

  const stored = storedNameParts(snapshot.profile);

  const keptFirstName =
    personalNameChanged && stored.fromFullName
      ? stored.firstName
      : (snapshot.profile?.firstName ?? null);

  const keptLastName =
    personalNameChanged && stored.fromFullName
      ? stored.lastName
      : (snapshot.profile?.lastName ?? null);

  const firstName =
    patch.firstName === undefined
      ? keptFirstName
      : patch.firstName.trim() || null;

  const lastName =
    patch.lastName === undefined ? keptLastName : patch.lastName.trim() || null;

  const nameShownBefore =
    stored.fullName ??
    ([stored.firstName, stored.lastName].filter(Boolean).join(" ") || null);

  const explicitDisplayName =
    nameShownBefore !== null &&
    snapshot.profile?.displayName !== nameShownBefore;

  const nextFullName =
    patch.displayName?.trim() ||
    (personalNameChanged
      ? [firstName, lastName].filter(Boolean).join(" ") || null
      : (snapshot.profile?.fullName ?? null));

  const next: DonorPortalSnapshot = { ...snapshot };

  const {
    profile,
    donor,
  }: Partial<Pick<DonorPortalSnapshot, "profile" | "donor">> = snapshot;

  if (profile !== undefined && profile !== null) {
    const derivedDisplayName =
      personalNameChanged && !donor?.name && !explicitDisplayName
        ? [firstName, lastName].filter(Boolean).join(" ") || profile.displayName
        : profile.displayName;

    next.profile = {
      ...profile,
      displayName: patch.displayName ?? derivedDisplayName,
      firstName,
      lastName,
      phone: patch.phone === undefined ? profile.phone : patch.phone,
      avatarUrl:
        patch.avatarUrl === undefined ? profile.avatarUrl : patch.avatarUrl,
    };

    if (nextFullName !== (profile.fullName ?? null)) {
      next.profile.fullName = nextFullName;
    }
  }

  if (donor !== undefined && donor !== null) {
    next.donor = {
      ...donor,
      preferredContact: patch.preferredContact ?? donor.preferredContact,
      receiptEmailFrequency:
        patch.receiptEmailFrequency ?? donor.receiptEmailFrequency,
      defaultUpdateFrequency:
        patch.defaultUpdateFrequency === undefined
          ? donor.defaultUpdateFrequency
          : patch.defaultUpdateFrequency,
      preferredLanguage: patch.preferredLanguage ?? donor.preferredLanguage,
      doNotContact: patch.doNotContact ?? donor.doNotContact,
      doNotEmail: patch.newsOptOut === false ? false : donor.doNotEmail,
      newsOptOut: patch.newsOptOut ?? donor.newsOptOut,
      givingPreferences:
        patch.givingPreferences === undefined
          ? donor.givingPreferences
          : { ...donor.givingPreferences, ...patch.givingPreferences },
      address: patchedDonorAddress(donor.address, patch.address),
    };
  }

  return next;
}

type PortalOwner = { profileId?: string; donorId?: string };

type PortalRead = {
  afterSave?: boolean;
  changes: { owner: PortalOwner; patch: DonorPortalPatch }[];
};

type PortalRequests = {
  started: number;
  confirmed: number;
  fieldVersions: Map<string, number>;
  read?: PortalRead;
  expiredOwner?: PortalOwner;
};

const portalRequests = new WeakMap<
  Query<DonorPortalSnapshot>,
  PortalRequests
>();

function portalRequestsFor(queryClient: QueryClient) {
  const options = queryClient.defaultQueryOptions<DonorPortalSnapshot>({
    queryKey: DONOR_PORTAL_QUERY_KEY,
  });

  const query = queryClient.getQueryCache().build(queryClient, options);
  let requests = portalRequests.get(query);

  if (!requests) {
    requests = { started: 0, confirmed: 0, fieldVersions: new Map() };
    portalRequests.set(query, requests);
  }

  return { query, requests };
}

function portalOwner(portal?: DonorPortalSnapshot): PortalOwner {
  return { profileId: portal?.profile?.id, donorId: portal?.donor?.id };
}

function samePortalOwner(
  portal: DonorPortalSnapshot | undefined,
  owner: PortalOwner,
) {
  return (
    portal?.profile?.id === owner.profileId &&
    portal?.donor?.id === owner.donorId
  );
}

export async function fetchDonorPortalSnapshot(
  signal?: AbortSignal,
): Promise<DonorPortalSnapshot> {
  const init: RequestInit = {
    credentials: "same-origin",
    headers: DONOR_PORTAL_HEADERS,
    method: "GET",
  };

  if (signal !== undefined) {
    init.signal = signal;
  }

  const response = await ownApiFetch("/api/donor/portal", init);

  if ([401, 403, 404, 410].includes(response.status)) {
    throw Object.assign(new Error("Couldn’t load your donor information."), {
      status: response.status,
    });
  }

  const payload = await parseJsonResponse(response, donorPortalResponseSchema);

  return payload.portal;
}

export function useDonorPortalSnapshot() {
  return useQuery({
    ...useListLoadOptions(DONOR_PORTAL_QUERY_KEY),
    queryKey: DONOR_PORTAL_QUERY_KEY,
    queryFn: async ({ client: queryClient, signal }) => {
      const { requests } = portalRequestsFor(queryClient);
      const read: PortalRead = { changes: [] };
      requests.read = read;

      try {
        let snapshot = await fetchDonorPortalSnapshot(signal);

        for (const { owner, patch } of read.changes) {
          if (samePortalOwner(snapshot, owner)) {
            snapshot = applyCommittedDonorPortalPatch(snapshot, patch);
          }
        }

        return snapshot;
      } finally {
        if (requests.read === read) {
          delete requests.read;
        }
      }
    },
  });
}

function rememberDraftOwner(queryClient: QueryClient) {
  const { queryHash } = queryClient.defaultQueryOptions({
    queryKey: DONOR_PORTAL_QUERY_KEY,
  });

  return queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type !== "updated" ||
      event.query.queryHash !== queryHash ||
      (event.action.type !== "error" &&
        event.action.type !== "success" &&
        event.action.type !== "setState")
    ) {
      return;
    }

    const { query, requests } = portalRequestsFor(queryClient);
    const { data, error } = query.state;

    if (readErrorStatus(error) !== 401) {
      delete requests.expiredOwner;
    } else if (data) {
      requests.expiredOwner = portalOwner(data);
    }
  });
}

function refreshSavedPortal(
  queryClient: QueryClient,
  requests: PortalRequests,
) {
  const pending = requests.read;
  runDetached(
    queryClient.invalidateQueries(
      { queryKey: DONOR_PORTAL_QUERY_KEY, exact: true },
      { cancelRefetch: false },
    ),
  );

  if (requests.read && requests.read !== pending) {
    requests.read.afterSave = true;
  }
}

function keepSavedPortalFields(
  client: QueryClient,
  query: Query<DonorPortalSnapshot>,
  data: DonorPortalSnapshot,
) {
  const { error, dataUpdateCount, fetchStatus } = query.state;

  if (!error) {
    client.setQueryData(DONOR_PORTAL_QUERY_KEY, data);

    return;
  }

  const saved = { data, dataUpdateCount: dataUpdateCount + 1 };
  query.setState(saved);

  if (fetchStatus === "idle") {
    return;
  }

  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.query !== query) {
      return;
    }

    if (event.type === "removed") {
      unsubscribe();
    }

    if (event.type !== "updated") {
      return;
    }

    const state = query.state;

    if (state.fetchStatus !== "idle" && state.data === data) {
      return;
    }

    unsubscribe();

    if (
      event.action.type === "setState" &&
      state.error === error &&
      state.dataUpdateCount < saved.dataUpdateCount &&
      state.data &&
      samePortalOwner(state.data, portalOwner(data))
    ) {
      query.setState(saved);
    }
  });
}

function guardDonorPortalSave(queryClient: QueryClient) {
  const { query, requests } = portalRequestsFor(queryClient);
  requests.started += 1;
  const generation = requests.started;
  const priorRead = requests.read;
  const { data, error, dataUpdateCount } = query.state;
  const expired = readErrorStatus(error) === 401;

  const owner =
    !data && expired && requests.expiredOwner
      ? requests.expiredOwner
      : portalOwner(data);

  const { profileId, donorId } = owner;
  let lastSave = requests.confirmed;
  let current = data !== undefined || error === null || expired;

  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (event.query !== query) {
      return;
    }

    if (event.type === "removed") {
      current = false;
    }

    if (event.type !== "updated") {
      return;
    }

    const { action } = event;

    if (action.type === "setState") {
      lastSave = requests.confirmed;

      if (!query.state.data || !samePortalOwner(query.state.data, owner)) {
        current = false;
      }
    }

    if (action.type === "success") {
      if (
        (action.manual && requests.confirmed === lastSave) ||
        !samePortalOwner(query.state.data, owner)
      ) {
        current = false;
      }

      lastSave = requests.confirmed;
    }
  });

  return {
    confirm(portal: DonorPortalSnapshot | null, patch: DonorPortalPatch) {
      if (
        !current ||
        (profileId && portal?.profile?.id && portal.profile.id !== profileId) ||
        (donorId && portal?.donor?.id && portal.donor.id !== donorId) ||
        queryClient.getQueryState(DONOR_PORTAL_QUERY_KEY) !== query.state
      ) {
        return;
      }

      const fields = Object.entries(patch).filter(
        ([key, value]) =>
          value !== undefined &&
          (requests.fieldVersions.get(key) ?? 0) < generation,
      );

      if (fields.length === 0 && Object.keys(patch).length > 0) {
        return;
      }

      for (const [key] of fields) {
        requests.fieldVersions.set(key, generation);
      }

      const committed: DonorPortalPatch = Object.fromEntries(fields);
      requests.confirmed += 1;

      if (priorRead?.afterSave && requests.read === priorRead) {
        runDetached(
          queryClient.cancelQueries({
            queryKey: DONOR_PORTAL_QUERY_KEY,
            exact: true,
          }),
        );
        delete requests.read;
      }

      requests.read?.changes.push({
        owner: portal ? portalOwner(portal) : owner,
        patch: committed,
      });

      const snapshot = query.state.data;

      if (
        snapshot &&
        (!portal || query.state.dataUpdateCount !== dataUpdateCount)
      ) {
        keepSavedPortalFields(
          queryClient,
          query,
          applyCommittedDonorPortalPatch(snapshot, committed),
        );
      } else if (portal) {
        queryClient.setQueryData(DONOR_PORTAL_QUERY_KEY, portal);
      }

      if (!portal) {
        refreshSavedPortal(queryClient, requests);
      }
    },
    unsubscribe,
  };
}

export function useUpdateDonorPortal() {
  const queryClient = useQueryClient();
  useEffect(() => rememberDraftOwner(queryClient), [queryClient]);

  return useMutation({
    onMutate: () => guardDonorPortalSave(queryClient),
    mutationFn: async (patch: DonorPortalPatch) => {
      const response = await ownApiFetch("/api/donor/portal", {
        body: JSON.stringify(patch),
        credentials: "same-origin",
        headers: {
          ...DONOR_PORTAL_HEADERS,
          "Content-Type": "application/json",
        },
        method: "PATCH",
      });

      const receipt = await parseJsonResponse(
        response,
        donorPortalSaveResponseSchema,
      );

      if (receipt.portal !== null || receipt.refreshError) {
        return receipt;
      }

      return {
        ...receipt,
        refreshError:
          "Your changes were saved. Reload to see your latest giving history.",
      };
    },
    onSuccess: ({ portal }, patch, guard) => guard.confirm(portal, patch),
    onSettled: (_data, _error, _patch, context) => context?.unsubscribe(),
  });
}

/** A saved payment method as the wallet shows it (read from Stripe). */
export type DonorWalletPaymentMethod = {
  id: string;
  kind: "card" | "bank";
  brand: string;
  last4: string;
  expMonth: number | null;
  expYear: number | null;
  isDefault: boolean;
  recurringGiftIds: string[];
};

export type DonorWallet =
  | { status: "linked"; methods: DonorWalletPaymentMethod[] }
  | { status: "not_linked"; methods: [] }
  | { status: "unavailable"; methods: [] };

export type DonorBillingPortalSession =
  | { url: string; stripeManaged: true }
  | { status: "unavailable" };

const billingSessionSchema = z.looseObject({
  url: z.string(),
  stripeManaged: z.literal(true),
});

const walletSchema = z.discriminatedUnion("status", [
  z.looseObject({
    status: z.literal("linked"),
    methods: z.array(
      z.looseObject({
        id: z.string(),
        kind: z.enum(["card", "bank"]),
        brand: z.string(),
        last4: z.string(),
        expMonth: z.number().nullable(),
        expYear: z.number().nullable(),
        isDefault: z.boolean(),
        recurringGiftIds: z.array(z.string()),
      }),
    ),
  }),
  z.looseObject({ status: z.literal("not_linked"), methods: z.tuple([]) }),
  z.looseObject({ status: z.literal("unavailable"), methods: z.tuple([]) }),
]);

interface BillingUnavailableFailure {
  status: 503;
  code: "billing_unavailable";
}

function isBillingUnavailable(
  error: unknown,
): error is Error & BillingUnavailableFailure {
  return (
    error instanceof Error &&
    "status" in error &&
    error.status === 503 &&
    "code" in error &&
    error.code === "billing_unavailable"
  );
}

export async function openDonorBillingPortal(): Promise<DonorBillingPortalSession> {
  const response = await ownApiFetch("/api/donor/billing-portal", {
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
    },
    method: "POST",
  });

  try {
    return await parseJsonResponse(response, billingSessionSchema);
  } catch (error) {
    if (isBillingUnavailable(error)) {
      return { status: "unavailable" };
    }

    throw error;
  }
}

export async function fetchDonorWallet(): Promise<DonorWallet> {
  const response = await ownApiFetch("/api/donor/payment-methods", {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
    method: "GET",
  });

  try {
    return await parseJsonResponse(response, walletSchema);
  } catch (error) {
    if (isBillingUnavailable(error)) {
      return { status: "unavailable", methods: [] };
    }

    throw error;
  }
}

export function useCreateDonorBillingPortalSession() {
  // Creates a Stripe Billing Portal session and returns its redirect URL; it
  // changes no cached donor data, and the return trip is a full navigation.
  // react-doctor-disable-next-line react-doctor/query-mutation-missing-invalidation
  return useMutation({
    mutationFn: openDonorBillingPortal,
  });
}

const DONOR_WALLET_QUERY_KEY = ["donor", "wallet"] as const;

/** The donor's saved payment methods. Changes happen in Stripe's portal. */
export function useDonorWallet() {
  return useQuery({
    ...useListLoadOptions(DONOR_WALLET_QUERY_KEY),
    queryKey: DONOR_WALLET_QUERY_KEY,
    queryFn: fetchDonorWallet,
  });
}
