"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ownApiFetch } from "@asym/database/own-api";

import { parseJsonResponse } from "../http/parse-json-response";
import { getQueryClient } from "../providers/query-client";

import type { QueryClient } from "@tanstack/react-query";

export type DonorPortalDonation = {
  id: string;
  date: string;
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
  profile: {
    id: string;
    displayName: string;
    firstName: string | null;
    lastName: string | null;
    fullName?: string | null;
    email: string | null;
    phone: string | null;
    avatarUrl: string | null;
  };
  donor: {
    id: string;
    name: string | null;
    status: string;
    joinedDate: string | null;
    preferredContact: string;
    receiptEmailFrequency: string;
    defaultUpdateFrequency: string | null;
    preferredLanguage: string;
    doNotContact: boolean;
    doNotEmail: boolean;
    givingPreferences: Record<string, unknown>;
    address: DonorPortalAddress | null;
    stripeCustomerConfigured: boolean;
  };
  summary: {
    yearToDateCents: number | null;
    yearToDateByCurrency: Array<{
      currency: string;
      amountCents: number;
      amount: number;
    }>;
    lifetimeGivenCents: number;
    giftCount: number;
    activeRecurringGiftCount: number;
    supportedDesignationCount: number;
    receiptCount: number;
    statementYears: number[];
    latestImpactLabel: string | null;
  };
  donations: DonorPortalDonation[];
  /**
   * False when only the newest gifts were loaded, so totals over `donations`
   * can miss older gifts. Absent means the list is complete.
   */
  donationsComplete?: boolean;
  recurringGifts: DonorPortalRecurringGift[];
  /**
   * False when only the newest recurring gifts were loaded, so a total over
   * them can miss an older active gift. Absent means the list is complete.
   */
  recurringGiftsComplete?: boolean;
  paymentMethods: Array<{
    id: string;
    label: string;
    source: "stripe_subscription" | "donation_history";
    stripeManaged: boolean;
    recurringGiftIds: string[];
  }>;
  feedPreferences: {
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
  doNotEmail?: boolean;
  givingPreferences?: Record<string, unknown>;
  address?: Partial<DonorPortalAddress> | null;
};

const DONOR_PORTAL_QUERY_KEY = ["donor", "portal"] as const;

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
    patch.firstName !== undefined
      ? patch.firstName.trim() || null
      : keptFirstName;

  const lastName =
    patch.lastName !== undefined ? patch.lastName.trim() || null : keptLastName;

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

  const nextProfile = snapshot.profile
    ? {
        ...snapshot.profile,
        displayName:
          patch.displayName !== undefined
            ? patch.displayName
            : personalNameChanged &&
                !snapshot.donor?.name &&
                !explicitDisplayName
              ? [firstName, lastName].filter(Boolean).join(" ") ||
                snapshot.profile.displayName
              : snapshot.profile.displayName,
        firstName,
        lastName,
        ...(nextFullName !== (snapshot.profile.fullName ?? null)
          ? { fullName: nextFullName }
          : {}),
        phone: patch.phone !== undefined ? patch.phone : snapshot.profile.phone,
        avatarUrl:
          patch.avatarUrl !== undefined
            ? patch.avatarUrl
            : snapshot.profile.avatarUrl,
      }
    : snapshot.profile;

  const nextDonor = snapshot.donor
    ? {
        ...snapshot.donor,
        preferredContact:
          patch.preferredContact !== undefined
            ? patch.preferredContact
            : snapshot.donor.preferredContact,
        receiptEmailFrequency:
          patch.receiptEmailFrequency !== undefined
            ? patch.receiptEmailFrequency
            : snapshot.donor.receiptEmailFrequency,
        defaultUpdateFrequency:
          patch.defaultUpdateFrequency !== undefined
            ? patch.defaultUpdateFrequency
            : snapshot.donor.defaultUpdateFrequency,
        preferredLanguage:
          patch.preferredLanguage !== undefined
            ? patch.preferredLanguage
            : snapshot.donor.preferredLanguage,
        doNotContact:
          patch.doNotContact !== undefined
            ? patch.doNotContact
            : snapshot.donor.doNotContact,
        doNotEmail:
          patch.doNotEmail !== undefined
            ? patch.doNotEmail
            : snapshot.donor.doNotEmail,
        givingPreferences:
          patch.givingPreferences !== undefined
            ? {
                ...snapshot.donor.givingPreferences,
                ...patch.givingPreferences,
              }
            : snapshot.donor.givingPreferences,
        address:
          patch.address === undefined
            ? snapshot.donor.address
            : patch.address === null
              ? null
              : {
                  ...(snapshot.donor.address ?? EMPTY_DONOR_PORTAL_ADDRESS),
                  ...patch.address,
                },
      }
    : snapshot.donor;

  return {
    ...snapshot,
    ...(nextProfile !== undefined ? { profile: nextProfile } : {}),
    ...(nextDonor !== undefined ? { donor: nextDonor } : {}),
  };
}

const donorPortalMutationGenerations = new WeakMap<QueryClient, number>();

function getDonorPortalMutationGeneration(queryClient: QueryClient): number {
  return donorPortalMutationGenerations.get(queryClient) ?? 0;
}

function bumpDonorPortalMutationGeneration(queryClient: QueryClient): number {
  const next = getDonorPortalMutationGeneration(queryClient) + 1;
  donorPortalMutationGenerations.set(queryClient, next);

  return next;
}

export async function fetchDonorPortalSnapshot(
  signal?: AbortSignal,
): Promise<DonorPortalSnapshot> {
  const response = await ownApiFetch("/api/donor/portal", {
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
    },
    method: "GET",
    ...(signal ? { signal } : {}),
  });

  const payload = await parseJsonResponse<{ portal: DonorPortalSnapshot }>(
    response,
  );

  return payload.portal;
}

/**
 * A missionary the signed-in donor already gives to, from portal data this
 * visit has loaded. It never fetches, so public pages such as checkout make
 * no account request for anonymous visitors.
 */
export function knownDonorRecipient(missionaryId: string | null) {
  if (!missionaryId) {
    return null;
  }

  const snapshot = getQueryClient().getQueryData<DonorPortalSnapshot>(
    DONOR_PORTAL_QUERY_KEY,
  );

  const gifts = [
    ...(snapshot?.donations ?? []),
    ...(snapshot?.recurringGifts ?? []),
  ];

  return (
    gifts.find((gift) => gift.missionary?.id === missionaryId)?.missionary ??
    null
  );
}

export function useDonorPortalSnapshot() {
  const queryClient = useQueryClient();

  return useQuery({
    queryKey: DONOR_PORTAL_QUERY_KEY,
    queryFn: async ({ signal }) => {
      const generationAtStart = getDonorPortalMutationGeneration(queryClient);
      const snapshot = await fetchDonorPortalSnapshot(signal);

      if (
        signal.aborted ||
        getDonorPortalMutationGeneration(queryClient) !== generationAtStart
      ) {
        const current = queryClient.getQueryData<DonorPortalSnapshot>(
          DONOR_PORTAL_QUERY_KEY,
        );

        if (current) {
          return current;
        }
      }

      return snapshot;
    },
  });
}

export function useUpdateDonorPortal() {
  const queryClient = useQueryClient();

  return useMutation({
    onMutate: async () => {
      bumpDonorPortalMutationGeneration(queryClient);
      await queryClient.cancelQueries({ queryKey: DONOR_PORTAL_QUERY_KEY });
    },
    mutationFn: async (patch: DonorPortalPatch) => {
      const response = await ownApiFetch("/api/donor/portal", {
        body: JSON.stringify(patch),
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        method: "PATCH",
      });

      return parseJsonResponse<{
        portal: DonorPortalSnapshot | null;
        saved: true;
        refreshError?: string;
      }>(response);
    },
    onSuccess: async ({ portal }, patch) => {
      bumpDonorPortalMutationGeneration(queryClient);
      await queryClient.cancelQueries({ queryKey: DONOR_PORTAL_QUERY_KEY });

      if (portal) {
        queryClient.setQueryData(DONOR_PORTAL_QUERY_KEY, portal);

        return;
      }

      queryClient.setQueryData<DonorPortalSnapshot | undefined>(
        DONOR_PORTAL_QUERY_KEY,
        (current) =>
          current ? applyCommittedDonorPortalPatch(current, patch) : current,
      );
      void queryClient.invalidateQueries({ queryKey: DONOR_PORTAL_QUERY_KEY });
    },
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

function isBillingUnavailable(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as { status?: unknown }).status === 503 &&
    (error as { code?: unknown }).code === "billing_unavailable"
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
    return await parseJsonResponse<{ url: string; stripeManaged: true }>(
      response,
    );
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
    return await parseJsonResponse<DonorWallet>(response);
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
    queryKey: DONOR_WALLET_QUERY_KEY,
    queryFn: fetchDonorWallet,
  });
}
