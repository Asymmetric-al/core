"use client";

import { paymentCardFeeAnswerSchema } from "@asym/api/admin/payment-accounts/answer";
import type { CardFeeSetting } from "@asym/api/admin/payment-accounts/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@asym/ui/components/shadcn/input-group";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { Loader2 } from "lucide-react";
import { useRef, useState } from "react";
import type { SubmitEvent } from "react";
import { toast } from "sonner";

import { runDetached } from "../../_lib/route-guards";

import {
  isUnknownOutcome,
  RefusedWriteError,
  UNKNOWN_CHANGE,
  UnknownOutcomeError,
} from "@/features/mission-control/route-answer";
import type { writeRoute } from "@/features/mission-control/route-answer";

export type CardFeeDraft = {
  choice: CardFeeSetting["choice"];
  rate: string;
  revision: number;
};

type Problems = { rate?: string; reason?: string; form?: string };

const CHOICES: readonly {
  value: CardFeeSetting["choice"];
  title: string;
  atCheckout: string;
}[] = [
  {
    value: "off",
    title: "Donors don't pay it",
    atCheckout: "Checkout shows no fee.",
  },
  {
    value: "optional_opt_in",
    title: "Donors can add it",
    atCheckout: "The box at checkout starts empty.",
  },
  {
    value: "optional_opt_out",
    title: "Donors pay it unless they take it off",
    atCheckout: "The box at checkout starts ticked.",
  },
];

const WRONG_RATE =
  "Enter a rate above 0 and at most 5%, with no more than two decimals.";

const WRONG_REASON = "Enter a reason of 3 to 500 characters.";

const ID = "card-fee";
const RATE_ID = `${ID}-rate`;
const REASON_ID = `${ID}-reason`;

const percentOf = (rateBps: number) => String(rateBps / 100);

function basisPointsOf(typed: string): number | null {
  const parts = /^(\d{0,3})(?:[.,](\d{0,2}))?$/u.exec(typed.trim());

  if (!parts) {
    return null;
  }

  const [, whole = "", decimals = ""] = parts;
  const rateBps = Number(whole) * 100 + Number(decimals.padEnd(2, "0"));

  return rateBps >= 1 && rateBps <= 500 ? rateBps : null;
}

export function CardFeeForm({
  setting,
  draft,
  held,
  readOnly,
  write,
  onDraftChange,
  onStoredChange,
  onUnknown,
}: {
  setting: CardFeeSetting;
  draft: CardFeeDraft | null;
  held: boolean;
  readOnly: boolean;
  write: typeof writeRoute;
  onDraftChange: (draft: CardFeeDraft) => void;
  onStoredChange: (sent: CardFeeDraft) => Promise<void>;
  onUnknown: (error: UnknownOutcomeError) => void;
}) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [problems, setProblems] = useState<Problems>({});
  const rateField = useRef<HTMLInputElement>(null);
  const reasonField = useRef<HTMLInputElement>(null);

  const shown = draft ?? {
    choice: setting.choice,
    rate: percentOf(setting.rateBps),
    revision: setting.revision,
  };

  const disabled = readOnly || saving;

  const save = async (rateBps: number, trimmed: string) => {
    const { choice, revision } = shown;

    try {
      const { result } = await write(
        () =>
          ownApiFetch("/api/admin/payment-accounts/card-fee", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              choice,
              rateBps,
              revision,
              reason: trimmed,
            }),
          }),
        paymentCardFeeAnswerSchema,
        { refused: "Request failed." },
      );

      if (result.choice !== choice || result.rateBps !== rateBps) {
        throw new UnknownOutcomeError(UNKNOWN_CHANGE);
      }

      const stored = { ...shown, revision: result.revision };

      setReason("");
      toast.success("Card processing fee saved");
      onDraftChange(stored);
      await onStoredChange(stored);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Request failed.";

      if (isUnknownOutcome(error)) {
        toast.error("Card processing fee may have been saved", {
          description: message,
        });
        onUnknown(error);

        return;
      }

      setProblems({ form: message });
      toast.error("Unable to save card processing fee", {
        description: message,
      });

      if (error instanceof RefusedWriteError && error.status === 409) {
        await onStoredChange(shown);
      }
    }
  };

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (disabled || held) {
      return;
    }

    const rateBps = basisPointsOf(shown.rate);
    const trimmed = reason.trim();
    const reasonFits = trimmed.length >= 3 && trimmed.length <= 500;

    if (rateBps === null || !reasonFits) {
      setProblems({
        rate: rateBps === null ? WRONG_RATE : undefined,
        reason: reasonFits ? undefined : WRONG_REASON,
      });
      (rateBps === null ? rateField : reasonField).current?.focus();

      return;
    }

    setProblems({});
    setSaving(true);
    await save(rateBps, trimmed);
    setSaving(false);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Card processing fee</CardTitle>
        <CardDescription>
          One setting for your whole organization. What donors pay goes to your
          Processing Fee Fund.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(event) => runDetached(handleSubmit(event))}
          className="flex flex-col gap-6"
        >
          <FieldSet>
            <FieldLegend id={`${ID}-legend`} variant="label">
              Do donors pay the fee?
            </FieldLegend>
            <RadioGroup
              aria-required="true"
              aria-labelledby={`${ID}-legend`}
              value={shown.choice}
              disabled={disabled}
              onValueChange={(given) => {
                const option = CHOICES.find(({ value }) => value === given);

                if (option) {
                  onDraftChange({ ...shown, choice: option.value });
                }
              }}
            >
              {CHOICES.map(({ value, title, atCheckout }) => {
                const optionId = `${ID}-${value}`;

                return (
                  <Field key={value} orientation="horizontal">
                    <RadioGroupItem
                      id={optionId}
                      value={value}
                      aria-describedby={`${optionId}-checkout`}
                    />
                    <FieldContent>
                      <FieldLabel htmlFor={optionId}>{title}</FieldLabel>
                      <FieldDescription id={`${optionId}-checkout`}>
                        {atCheckout}
                      </FieldDescription>
                    </FieldContent>
                  </Field>
                );
              })}
            </RadioGroup>
          </FieldSet>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field data-invalid={problems.rate ? true : undefined}>
              <FieldLabel htmlFor={RATE_ID}>Your card rate</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id={RATE_ID}
                  ref={rateField}
                  inputMode="decimal"
                  autoComplete="off"
                  value={shown.rate}
                  disabled={disabled}
                  aria-required="true"
                  aria-invalid={problems.rate ? true : undefined}
                  aria-describedby={
                    problems.rate
                      ? `${RATE_ID}-description ${RATE_ID}-error`
                      : `${RATE_ID}-description`
                  }
                  onChange={(event) => {
                    const rate = event.target.value;
                    onDraftChange({ ...shown, rate });

                    if (basisPointsOf(rate) !== null) {
                      setProblems((prev) => ({ ...prev, rate: undefined }));
                    }
                  }}
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupText>%</InputGroupText>
                </InputGroupAddon>
              </InputGroup>
              <FieldDescription id={`${RATE_ID}-description`}>
                The percentage your payment processor charges for cards.
                Nonprofits often get a lower one.
              </FieldDescription>
              {problems.rate ? (
                <FieldError id={`${RATE_ID}-error`}>{problems.rate}</FieldError>
              ) : null}
            </Field>
            <Field data-invalid={problems.reason ? true : undefined}>
              <FieldLabel htmlFor={REASON_ID}>
                Card processing fee audit reason
              </FieldLabel>
              <Input
                id={REASON_ID}
                ref={reasonField}
                value={reason}
                maxLength={500}
                disabled={disabled}
                aria-required="true"
                aria-invalid={problems.reason ? true : undefined}
                aria-describedby={
                  problems.reason ? `${REASON_ID}-error` : undefined
                }
                onChange={(event) => {
                  setReason(event.target.value);

                  if (event.target.value.trim().length >= 3) {
                    setProblems((prev) => ({ ...prev, reason: undefined }));
                  }
                }}
                placeholder="e.g. Our nonprofit rate from Stripe"
              />
              {problems.reason ? (
                <FieldError id={`${REASON_ID}-error`}>
                  {problems.reason}
                </FieldError>
              ) : null}
            </Field>
          </div>

          {problems.form ? <FieldError>{problems.form}</FieldError> : null}

          <div className="flex flex-wrap *:h-auto *:min-h-8 *:max-w-full *:whitespace-normal">
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={disabled || held}
            >
              {saving ? (
                <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              ) : null}
              Save card fee
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
