"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { AlertCircle } from "lucide-react";
import { useEffect, useRef } from "react";

import { GiftList } from "./release-lines";

import type { ListedGift } from "./release-lines";

export interface ChangedPart {
  label: string;
  sums: string;
  gifts: readonly ListedGift[];
}

export function ChangedNotice({
  parts,
  otherwise,
  counted,
  takesFocus,
  quiet,
  onReviewAgain,
}: {
  parts: readonly ChangedPart[];
  otherwise: string;
  counted?: (count: number) => string;
  takesFocus: boolean;
  quiet: boolean;
  onReviewAgain: () => void;
}) {
  const again = useRef<HTMLButtonElement>(null);
  const known = parts.filter(({ gifts }) => gifts.length > 0);

  useEffect(() => {
    if (takesFocus) {
      again.current?.focus();
    }
  }, [takesFocus]);

  return (
    <Alert variant="warning" role={quiet ? "note" : "alert"}>
      <AlertCircle aria-hidden="true" />
      <AlertTitle>Changed since you looked</AlertTitle>
      <AlertDescription>
        {known.map(({ label, sums, gifts }) => (
          <div key={label}>
            <p>
              {label}: {sums}.
            </p>
            <GiftList
              gifts={gifts}
              label={label.toLowerCase()}
              counted={counted}
            />
          </div>
        ))}
        {known.length === 0 ? <p>{otherwise}</p> : null}
        <Button
          ref={again}
          type="button"
          variant="outline"
          size="sm"
          onClick={onReviewAgain}
        >
          Review again
        </Button>
      </AlertDescription>
    </Alert>
  );
}
