"use client";

import type { CheckStarted } from "@asym/api/email/reply-destination-answers";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { Button } from "@asym/ui/components/shadcn/button";
import { Input } from "@asym/ui/components/shadcn/input";
import { focusOn, useFocusHandoff } from "@asym/ui/hooks";
import { useState } from "react";

import { useFieldRefusal } from "../../hooks/use-field-refusal";
import { useAskForCode } from "../../hooks/use-reply-destinations";
import { useSpokenAnswer } from "../../hooks/use-spoken-answer";
import { useSpokenChange } from "../../hooks/use-spoken-change";
import { isUsedUp } from "../../lib/address-refusal";
import {
  codeMailWords,
  lastCodeWords,
  takesCode,
} from "../../lib/mailbox-words";
import type { MailboxCheckAnswer, MailboxProof } from "../../lib/mailbox-words";
import { CodeForm } from "./CodeForm";
import { CommandNotice } from "./CommandNotice";
import { StartAnswer, startRefusal } from "./StartAnswer";

import { Moment } from "@/app/(app)/settings/editor-parts";

const HOW_IT_WORKS =
  "Asym sends a message with a code to this mailbox. Read it there and enter the code here within 15 minutes.";

const START_WORDS = {
  later: "You can ask for a new code from",
  notNow: "You can’t ask for a code right now. Try again later.",
};

const refusedMailbox = (answer: CheckStarted | null) =>
  answer?.outcome === "refused" && answer.reason !== "sender_not_ready"
    ? answer.message
    : undefined;

export function MailboxCode({
  check,
  isEnabled,
  mailbox,
  onMailbox,
  proof,
  setupId,
}: {
  check: MailboxCheckAnswer | null;
  isEnabled: boolean;
  mailbox: string;
  onMailbox?: (typed: string | null) => void;
  proof: MailboxProof;
  setupId: string;
}) {
  const command = useAskForCode(setupId);
  const { answer, isLocked, isPending, isUnconfirmed } = command;
  const [isMissing, setIsMissing] = useState(false);

  const refused = onMailbox ? refusedMailbox(answer) : undefined;
  const form = useFieldRefusal(refused);
  useSpokenAnswer(refused ? null : startRefusal(answer, START_WORDS));

  const address = mailbox.trim();
  const own = check?.mailbox === address ? check : null;
  const open = own !== null && takesCode(own) ? own : null;
  const last = lastCodeWords(check, address, proof);
  const status = open ? codeMailWords(open) : (last ?? HOW_IT_WORKS);
  useSpokenChange(status);

  const toNextView = useFocusHandoff(
    (from) =>
      focusOn(from.querySelector("input, button")) ||
      focusOn(from.parentElement?.querySelector("h3")),
  );

  const change = (typed: string | null) => {
    setIsMissing(false);
    command.forget();
    onMailbox?.(typed);
  };

  const send = () => {
    if (isUnconfirmed) {
      command.sendAgain();

      return;
    }

    const isUnwritten =
      own?.state === "not_written" && !isUsedUp(command.error);

    command.run(
      { mailbox: address, label: null },
      isUnwritten ? own.id : undefined,
    );
  };

  const usual = open ? "Send a new code" : "Send a code to this mailbox";
  const label = isUnconfirmed ? "Send again" : usual;

  return (
    <div
      key={open ? "enter" : "ask"}
      ref={toNextView}
      className="flex w-full flex-col items-start gap-3"
    >
      <p className="text-sm leading-relaxed">
        {status}
        {open?.expiresAt ? (
          <>
            {" The code counts until "}
            <Moment at={open.expiresAt} />.
          </>
        ) : null}
      </p>
      {open ? <CodeForm key={open.id} checkId={open.id} /> : null}
      {open || last === null ? null : (
        <p className="text-sm leading-relaxed">{HOW_IT_WORKS}</p>
      )}
      {isEnabled ? (
        <form
          ref={form}
          noValidate
          className="flex w-full flex-col items-start gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            setIsMissing(address === "");

            if (address === "") {
              form.current?.querySelector("input")?.focus();
            } else {
              send();
            }
          }}
        >
          {onMailbox && open === null ? (
            <LabeledField
              className="w-full sm:max-w-sm"
              label="Mailbox outside Asym"
              description="Use one that you can read outside Asym, for example a private one."
              error={isMissing ? "Enter the mailbox." : refused}
            >
              <Input
                type="text"
                inputMode="email"
                dir="ltr"
                autoCapitalize="none"
                autoComplete="email"
                autoCorrect="off"
                spellCheck={false}
                value={mailbox}
                readOnly={isLocked}
                onChange={(event) => change(event.target.value)}
              />
            </LabeledField>
          ) : null}
          {refused === undefined ? (
            <StartAnswer answer={answer} words={START_WORDS} />
          ) : null}
          <CommandNotice
            command={command}
            title="Nothing was sent"
            words={
              isUsedUp(command.error)
                ? "That request can’t be used any more. Press the button again to ask for a new code."
                : undefined
            }
          />
          <Button
            type="submit"
            variant={open ? "outline" : "default"}
            disabled={isPending}
            focusableWhenDisabled
          >
            {isPending ? "One moment…" : label}
          </Button>
        </form>
      ) : null}
      {isEnabled || open ? null : (
        <p className="text-sm leading-relaxed">
          Codes can’t be sent yet. Your setup stays saved.
        </p>
      )}
      {onMailbox && open ? (
        <Button
          type="button"
          variant="ghost"
          disabled={isLocked}
          focusableWhenDisabled
          onClick={() => change("")}
        >
          Use another mailbox
        </Button>
      ) : null}
      {onMailbox && open === null && check !== null && takesCode(check) ? (
        <Button
          type="button"
          variant="ghost"
          disabled={isLocked}
          focusableWhenDisabled
          onClick={() => change(null)}
        >
          Enter that code
        </Button>
      ) : null}
    </div>
  );
}
