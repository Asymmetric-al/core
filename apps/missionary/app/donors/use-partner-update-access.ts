"use client";

import { isWorkerRecordNotSetUpError } from "@asym/database/worker-record-state";
import * as React from "react";
import { toast } from "sonner";

import { setPartnerUpdateAccess } from "./donor-mutation-client";

import type { DonorMutationResult } from "./donor-mutation-client";
import type { Donor } from "./donor-types";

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
  ) => ((answer: DonorMutationResult) => Promise<boolean>) | null;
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
      return false;
    }

    const finish = beginChange(donorId, removed);

    if (!finish) {
      return false;
    }

    inFlight.current = true;
    setIsSaving(true);
    setError(null);

    try {
      const outcome = await setPartnerUpdateAccess({ donorId, removed });

      if (!(await finish(outcome))) {
        return false;
      }

      if (outcome.ok) {
        return true;
      }

      if (isWorkerRecordNotSetUpError(outcome)) {
        onNotSetUp();
      } else if (removed) {
        setError(NOT_SAVED);
      } else {
        toast.error(NOT_SAVED);
      }

      return false;
    } finally {
      inFlight.current = false;
      setIsSaving(false);
    }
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
      if (partnerId && (await save(partnerId, true))) {
        setAskedFor((current) => (current === partnerId ? null : current));
        toast.success(
          `${partner?.name} is removed from your partners-only updates`,
        );
      }
    },
    letBackIn: async () => {
      if (partnerId && (await save(partnerId, false))) {
        toast.success(`${partner?.name} is no longer removed`);
      }
    },
  };
}
