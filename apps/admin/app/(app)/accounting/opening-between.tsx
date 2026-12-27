"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { AlertCircle, Info } from "lucide-react";
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import { focusField } from "./books-form";

import type { OpeningReview } from "@asym/api/admin/accounting/opening-answer";

export function useBetween(id: string, { preparation }: OpeningReview) {
  const agreed = useRef(0);

  const [asked, setAsked] = useState<{
    preparation: number;
    says: ReactNode;
  } | null>(null);

  return {
    asked: asked?.preparation === preparation ? asked.says : null,
    holds: (says: ReactNode) => {
      if (says === null || agreed.current === preparation) {
        return false;
      }

      setAsked({ preparation, says });
      focusField(id);

      return true;
    },
    agree: () => {
      agreed.current = preparation;
    },
    forget: () => {
      agreed.current = 0;
      setAsked(null);
    },
  };
}

export function Between({
  id,
  review,
  opened,
  says,
  pending,
  onAgree,
  hint,
  agreeing = "Save mine anyway",
  children,
}: {
  id: string;
  review: OpeningReview;
  opened: number;
  says: ReactNode;
  pending: boolean;
  onAgree: () => void;
  hint?: string;
  agreeing?: string;
  children?: ReactNode;
}) {
  if (review.preparation === opened) {
    return null;
  }

  const who = review.savedByName;

  return (
    <Alert
      id={id}
      tabIndex={-1}
      role="status"
      variant={says === null ? "default" : "warning"}
    >
      {says === null ? (
        <Info aria-hidden="true" />
      ) : (
        <AlertCircle aria-hidden="true" />
      )}
      <AlertTitle>Version {review.version} came in between</AlertTitle>
      <AlertDescription>
        <p className="wrap-anywhere">
          {who ? `${who} saved it. ` : null}What you chose or typed is still
          here.
          {says === null
            ? " When you save, it goes on top of that version."
            : null}
        </p>
        {says}
        {says === null
          ? null
          : (children ?? (
              <>
                {hint ? <p>{hint}</p> : null}
                <Button
                  type="submit"
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  focusableWhenDisabled
                  onClick={onAgree}
                >
                  {agreeing}
                </Button>
              </>
            ))}
      </AlertDescription>
    </Alert>
  );
}
