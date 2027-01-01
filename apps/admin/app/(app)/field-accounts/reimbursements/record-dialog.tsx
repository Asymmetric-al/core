"use client";

import {
  AlertDialog,
  AlertDialogContent,
} from "@asym/ui/components/shadcn/alert-dialog";
import { useRef, useState } from "react";
import type { RefObject } from "react";

import { HandoffForm } from "./handoff-form";
import { PaymentForm } from "./payment-form";
import { RecordForm } from "./record-form";
import { money } from "./reimbursement-words";
import { recordHandoff, recordPayment, useSaving } from "./reimbursements-api";

import type { AmountQuestion, Ask } from "./amount-item";
import type { PackageQuestion } from "./payment-package";
import type { Handoff, PaymentChange } from "./reimbursements-api";
import type {
  PackageSaved,
  PaymentSaved,
} from "@asym/api/field-accounts/reimbursements/answer";

export type Question = AmountQuestion | PackageQuestion;

export function useRecordDialog(
  notice: RefObject<HTMLElement | null>,
  onSaved: (words: string) => void,
) {
  const [open, setOpen] = useState(false);

  const [asked, setAsked] = useState<{
    question: Question;
    count: number;
  } | null>(null);

  const opener = useRef<HTMLButtonElement | null>(null);
  const ended = useRef(false);
  const handoffs = useSaving<Handoff, PackageSaved>(recordHandoff);
  const payments = useSaving<PaymentChange, PaymentSaved>(recordPayment);
  const isPending = handoffs.isPending || payments.isPending;

  const ask: Ask<Question> = (question, button) => {
    opener.current = button;
    ended.current = false;
    handoffs.reset();
    payments.reset();
    setAsked((before) => ({
      question,
      count: (before?.count ?? 0) + 1,
    }));
    setOpen(true);
  };

  const done = (words: string) => {
    ended.current = true;
    setOpen(false);
    onSaved(words);
  };

  function form() {
    if (!asked) {
      return null;
    }

    const { question, count } = asked;

    if (question.kind === "handoff") {
      return (
        <HandoffForm
          key={count}
          chosen={question.chosen}
          saving={handoffs}
          onSaved={done}
        />
      );
    }

    if (question.kind !== "correction") {
      return (
        <PaymentForm
          key={count}
          question={question}
          saving={payments}
          onSaved={done}
        />
      );
    }

    const { amount, record } = question;
    const sum = money(Math.abs(record.amountMinor), amount.currency);

    return (
      <RecordForm
        key={count}
        title="Correct this record?"
        description={
          record.kind === "payment"
            ? `The payment of ${sum} for ${amount.merchant} then counts for nothing, also for other expenses it covered. The record stays visible. If the money was paid and came back, record a returned payment instead.`
            : `The ${sum} for ${amount.merchant} then doesn’t count as returned. The record stays visible.`
        }
        failure={payments.error}
        isPending={payments.isPending}
        submitLabel="Correct the record"
        onSubmit={() =>
          payments.send(
            { kind: "correction", recordId: record.recordId },
            {
              onSaved: () =>
                done("Corrected. The record stays visible and doesn’t count."),
            },
          )
        }
      />
    );
  }

  return {
    ask,
    dialog: (
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!isPending) {
            setOpen(next);
          }
        }}
      >
        <AlertDialogContent
          scrollable
          finalFocus={() =>
            !ended.current && opener.current?.isConnected
              ? opener.current
              : notice.current
          }
        >
          {form()}
        </AlertDialogContent>
      </AlertDialog>
    ),
  };
}
