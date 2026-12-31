"use client";

import { ownApiFetch } from "@asym/database/own-api";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { useState } from "react";

type Asked = "idle" | "sending" | "received" | "refused";

const ANSWERS: Record<Exclude<Asked, "idle">, string> = {
  sending: "Sending your request…",
  received:
    "Request received. If we can send a link, it arrives within a few minutes. Check your spam folder too.",
  refused:
    "We couldn’t take your request. Reload this page and try again in a few minutes.",
};

export function ClaimRequest({
  organization,
}: {
  organization: string | null;
}) {
  const [asked, setAsked] = useState<Asked>("idle");

  async function ask() {
    setAsked("sending");

    try {
      const response = await ownApiFetch("/api/account/claim", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });

      setAsked(response.ok ? "received" : "refused");
    } catch {
      setAsked("refused");
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        If {organization ?? "this organization"} can match your account’s email
        address to its giving records, we’ll send a one-time link there. Open it
        in this browser within one hour while signed in to this account.
      </p>
      <div>
        <Button
          type="button"
          onClick={() => {
            ask().catch(() => undefined);
          }}
          disabled={asked === "sending" || asked === "received"}
        >
          Email me a link
        </Button>
      </div>
      <div role="status" aria-atomic="true" className="empty:sr-only">
        {asked === "idle" ? null : (
          <Alert
            role="presentation"
            variant={asked === "refused" ? "destructive" : "default"}
          >
            <AlertDescription>{ANSWERS[asked]}</AlertDescription>
          </Alert>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        No email? Ask {organization ?? "the organization"} to check the email on
        your record. They can also tell you if your giving is under another
        address.
      </p>
    </div>
  );
}
