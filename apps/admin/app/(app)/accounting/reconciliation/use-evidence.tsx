"use client";

import { RECONCILIATION_REFUSED } from "@asym/api/admin/accounting/reconciliation-answer";
import type { BankEvidence } from "@asym/api/admin/accounting/reconciliation-answer";
import { useQuery } from "@tanstack/react-query";
import type { RefObject } from "react";

import { useChange } from "../use-change";
import {
  RECONCILIATION_QUERY_KEY,
  acceptEvidence,
  loadEvidence,
} from "./reconciliation-api";

import type { ChangeRules } from "../use-change";
import type { AcceptanceAsked } from "./reconciliation-api";

const evidenceKey = (reconciliationId: string) =>
  [...RECONCILIATION_QUERY_KEY, "evidence", reconciliationId] as const;

export const useEvidence = (reconciliationId: string) =>
  useQuery({
    queryKey: evidenceKey(reconciliationId),
    queryFn: ({ signal }) => loadEvidence(reconciliationId, signal),
    retry: false,
  });

const rulesFor = (
  reconciliationId: string,
): ChangeRules<AcceptanceAsked, BankEvidence> => ({
  send: acceptEvidence,
  latest: (queryClient) =>
    queryClient.getQueryData<BankEvidence>(evidenceKey(reconciliationId)) ??
    null,
  fateOf: ({ change, commandId }, { isAccepted, exceptions }) => {
    const ours = exceptions.find((one) => one.commandId === commandId);

    if (ours) {
      return ours.reason === change.reason ? "stored" : "earlier";
    }

    return isAccepted ? "overtaken" : "unknown";
  },
  titlesOf: () => ({
    refused: "The change wasn’t accepted",
    lost: "Accepting the change isn’t confirmed",
    saved: "The change was accepted",
  }),
  overtaken: RECONCILIATION_REFUSED.already_accepted,
});

export const useAcceptance = (
  shown: BankEvidence,
  heading: RefObject<HTMLHeadingElement | null>,
  close: () => void,
) => useChange(rulesFor(shown.reconciliationId), shown, heading, close);
