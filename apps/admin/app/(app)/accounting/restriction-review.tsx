"use client";

import type { AskedReview } from "@asym/api/admin/accounting/restrictions-answer";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { RadioQuestion } from "./books-form";
import { ChangeForm } from "./change-form";
import { PRIVACY_NOTE, oneLine } from "./entries-words";
import { REVIEW_OPTIONS } from "./restrictions-words";

import type { ReviewToSave } from "./restrictions-api";
import type { Sending } from "./use-change";

export interface ReviewAsked {
  title: string;
  open: boolean;
  restriction: AskedReview["restriction"];
  line: AskedReview["line"];
}

export function RestrictionReview({
  asked: { title, open, restriction, line },
  legalEntityId,
  sending,
  onCancel,
  children,
}: {
  asked: ReviewAsked;
  legalEntityId: string;
  sending: Sending<ReviewToSave>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();

  const [finding, setFinding] = useState<AskedReview["finding"] | undefined>(
    line === null ? "not_released" : undefined,
  );

  const asksWhy = !open && line !== null;

  return (
    <ChangeForm<ReviewToSave>
      id={id}
      title={open ? `Take back: ${title}` : `Set aside: ${title}`}
      description={
        open
          ? `Asym can then suggest it for release again. ${PRIVACY_NOTE}`
          : `Asym stops suggesting it for release. It stays on record, and you can take it back. ${PRIVACY_NOTE}`
      }
      reasonLabel={
        open ? "Why can it be released again?" : "Why isn’t it released?"
      }
      submitLabel={open ? "Take back" : "Set aside"}
      sending={sending}
      problems={[
        {
          id: `${id}-finding`,
          message:
            asksWhy && finding === undefined ? "Choose an answer." : undefined,
        },
      ]}
      changeOf={(reason) => {
        const next = open ? "open_again" : finding;

        return next === undefined
          ? null
          : {
              legalEntityId,
              review: {
                finding: next,
                restriction: next === "other_source" ? null : restriction,
                line,
                reason: oneLine(reason),
              },
            };
      }}
      onCancel={onCancel}
      renderFields={
        asksWhy
          ? (problemOf) => (
              <RadioQuestion
                id={`${id}-finding`}
                question="What is the case?"
                options={REVIEW_OPTIONS}
                value={finding}
                onChange={(value) =>
                  setFinding(
                    REVIEW_OPTIONS.find((one) => one.value === value)?.value,
                  )
                }
                problem={problemOf(`${id}-finding`)}
                required
              />
            )
          : undefined
      }
    >
      {children}
    </ChangeForm>
  );
}
