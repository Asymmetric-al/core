"use client";

import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { unstable_rethrow } from "next/navigation";
import { useState, useTransition } from "react";

import { requestDataToolsAccess, requestDataToolsManage } from "../actions";

export function RequestAccess({
  onGranted,
}: {
  onGranted?: () => Promise<void>;
}) {
  const announceStatus = useStatusAnnouncer();
  const [status, setStatus] = useState<string | null>(null);
  const [sending, startSending] = useTransition();
  const sent = status === DATA_TOOLS_WORDS.requested;

  const tell = (words: string) => {
    setStatus(words);
    announceStatus(words);
  };

  const requestAccess = () => {
    if (sending || sent) {
      return;
    }

    startSending(async () => {
      announceStatus(DATA_TOOLS_WORDS.requesting);

      try {
        if (onGranted === undefined) {
          await requestDataToolsAccess();
        } else {
          const result = await requestDataToolsManage();

          if (result === "unavailable") {
            tell(DATA_TOOLS_WORDS.requestNotSent);

            return;
          }

          if (result === "has_access") {
            await onGranted();

            return;
          }
        }

        tell(DATA_TOOLS_WORDS.requested);
      } catch (error) {
        unstable_rethrow(error);
        tell(DATA_TOOLS_WORDS.requestNotSent);
      }
    });
  };

  return (
    <>
      <Button aria-disabled={sending || sent} onClick={requestAccess}>
        {sending ? DATA_TOOLS_WORDS.requesting : DATA_TOOLS_WORDS.requestAccess}
      </Button>
      {status === null ? null : <p>{status}</p>}
    </>
  );
}
