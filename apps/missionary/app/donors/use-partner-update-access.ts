"use client";

import { isWorkerRecordNotSetUpError } from "@asym/database/worker-record-state";
import * as React from "react";
import { toast } from "sonner";

import { setPartnerUpdateAccess } from "./donor-mutation-client";

import type { DonorMutationResult } from "./donor-mutation-client";
import type { Donor } from "./donor-types";
import type { UpdateRemovalMessage } from "@asym/database/hooks";

const UNNAMED = "This partner";

const NOT_SAVED = "This couldn’t be saved. Please try again.";

export type PartnerUpdateAccess = {
  isOpen: boolean;
  isSaving: boolean;
  error: string | null;
  ask: () => void;
  close: () => void;
  remove: () => Promise<void>;
  letBackIn: () => Promise<void>;
};

export function usePartnerUpdateAccess({
  partner,
  beginChange,
  onNotSetUp,
}: {
  partner: Donor | null;
  beginChange: (
    donorId: string,
    removed: boolean,
  ) => ((answer: DonorMutationResult) => Promise<UpdateRemovalMessage>) | null;
  onNotSetUp: () => void;
}): PartnerUpdateAccess {
  const partnerId = partner && !partner.is_anonymous ? partner.id : null;
  const [askedFor, setAskedFor] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [isSaving, setIsSaving] = React.useState(false);
  const inFlight = React.useRef(false);

  if (askedFor !== null && askedFor !== partnerId) {
    setAskedFor(null);
    setError(null);
  }

  const save = async (donorId: string, removed: boolean) => {
    if (inFlight.current) {
      return null;
    }

    const finish = beginChange(donorId, removed);

    if (!finish) {
      return null;
    }

    inFlight.current = true;
    setIsSaving(true);
    setError(null);

    let outcome: DonorMutationResult;

    try {
      outcome = await setPartnerUpdateAccess({ donorId, removed });
    } finally {
      inFlight.current = false;
      setIsSaving(false);
    }

    if (outcome.ok && removed) {
      setAskedFor((current) => (current === donorId ? null : current));
    }

    const message = await finish(outcome);

    if (message === "none") {
      return null;
    }

    if (outcome.ok) {
      return message === "named" ? (partner?.name ?? UNNAMED) : UNNAMED;
    }

    if (isWorkerRecordNotSetUpError(outcome)) {
      onNotSetUp();
    } else if (removed) {
      setError(NOT_SAVED);
    } else {
      toast.error(NOT_SAVED);
    }

    return null;
  };

  return {
    isOpen: askedFor !== null && askedFor === partnerId,
    isSaving,
    error,
    ask: () => {
      if (inFlight.current) {
        return;
      }

      setError(null);
      setAskedFor(partnerId);
    },
    close: () => {
      if (!inFlight.current) {
        setAskedFor(null);
      }
    },
    remove: async () => {
      const who = partnerId && (await save(partnerId, true));

      if (who) {
        toast.success(`${who} is removed from your partners-only updates`);
      }
    },
    letBackIn: async () => {
      const who = partnerId && (await save(partnerId, false));

      if (who) {
        toast.success(`${who} is no longer removed`);
      }
    },
  };
}
