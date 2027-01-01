"use client";

import type { MailboxConfirmed } from "@asym/api/email/reply-destination-answers";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { Input } from "@asym/ui/components/shadcn/input";
import { useRef, useState } from "react";

import { useFieldRefusal } from "../../hooks/use-field-refusal";
import { useConfirmMailbox } from "../../hooks/use-reply-destinations";
import { useSpokenAnswer } from "../../hooks/use-spoken-answer";
import { refusedWords } from "../../lib/address-refusal";

const WRONG =
  "This isn’t the code from the newest message. Compare it and enter it again.";

const UNCLEAR =
  "It isn’t clear whether the code was taken. If this step stays here, enter it again.";

const CONFIRMED = "This mailbox is confirmed.";

const ANSWERS: Record<MailboxConfirmed["outcome"], string | null> = {
  confirmed: CONFIRMED,
  ended: "This code doesn’t count any more. Ask for a new one.",
  other_person: "Somebody else asked for this code. Ask for your own.",
  wrong: null,
};

export function CodeForm({ checkId }: { checkId: string }) {
  const announce = useStatusAnnouncer();
  const field = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState("");
  const [isMissing, setIsMissing] = useState(false);

  const { data, error, isPending, mutate, reset } = useConfirmMailbox(
    checkId,
    () => announce(CONFIRMED),
  );

  const refused = data?.outcome === "wrong" ? WRONG : undefined;
  const form = useFieldRefusal(refused);
  const answer = data ? ANSWERS[data.outcome] : null;
  const words = error ? (refusedWords(error) ?? UNCLEAR) : answer;

  useSpokenAnswer(words);

  return (
    <form
      ref={form}
      noValidate
      className="flex w-full flex-col items-start gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const typed = code.trim();
        setIsMissing(typed === "");

        if (typed === "") {
          field.current?.focus();
        } else if (!isPending) {
          mutate(typed);
        }
      }}
    >
      <LabeledField
        className="w-full sm:max-w-sm"
        label="Code from the message"
        description="It starts with ASYM."
        error={isMissing ? "Enter the code." : refused}
      >
        <Input
          ref={field}
          type="text"
          dir="ltr"
          autoCapitalize="characters"
          autoComplete="one-time-code"
          autoCorrect="off"
          maxLength={100}
          spellCheck={false}
          value={code}
          readOnly={isPending}
          onChange={(event) => {
            setCode(event.target.value);
            setIsMissing(false);
            reset();
          }}
        />
      </LabeledField>
      {words === null ? null : (
        <p className="text-sm leading-relaxed">{words}</p>
      )}
      <Button type="submit" disabled={isPending} focusableWhenDisabled>
        {isPending ? "One moment…" : "Confirm the code"}
      </Button>
    </form>
  );
}
