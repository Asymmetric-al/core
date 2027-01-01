"use client";

import type { ReplyDestinations } from "@asym/api/email/reply-destination-answers";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { focusOn, useFocusHandoff } from "@asym/ui/hooks";
import { useId, useState } from "react";

import { useStartRouteTest } from "../../hooks/use-reply-destinations";
import { useSpokenAnswer } from "../../hooks/use-spoken-answer";
import { storedDomainWords } from "../../lib/address-obstacles";
import { isUsedUp } from "../../lib/address-refusal";
import { domainOf } from "../../lib/address-steps";
import type { OpenAddressDetails } from "../../lib/address-steps";
import { testMailboxes } from "../../lib/route-test";
import type { TestMailbox } from "../../lib/route-test";
import { CommandNotice } from "./CommandNotice";
import { CheckDomain } from "./DomainCheck";
import { OtherMailbox } from "./OtherMailbox";
import { StartAnswer, startRefusal } from "./StartAnswer";
import { Task } from "./Task";

import { Moment } from "@/app/(app)/settings/editor-parts";

const START_WORDS = {
  later: "You can send a new test message from",
  notNow: "You can’t send a test message right now. Try again later.",
};

const OTHER = "other";

interface Choice {
  readonly id: string | null;
  readonly known: ReadonlySet<string>;
}

const choose = (
  id: string | null,
  mailboxes: readonly TestMailbox[],
): Choice => ({ id, known: new Set(mailboxes.map((known) => known.id)) });

function MailboxChoice({
  chosen,
  isLocked,
  mailboxes,
  onChoose,
}: {
  chosen: TestMailbox | null;
  isLocked: boolean;
  mailboxes: readonly TestMailbox[];
  onChoose: (id: string | null) => void;
}) {
  const id = useId();

  return (
    <FieldSet className="gap-3">
      <FieldLegend variant="label" id={`${id}-legend`} className="mb-0">
        Send the test message to
      </FieldLegend>
      <RadioGroup
        aria-labelledby={`${id}-legend`}
        value={chosen?.id ?? OTHER}
        readOnly={isLocked}
        onValueChange={(next) =>
          onChoose(mailboxes.find((known) => known.id === next)?.id ?? null)
        }
      >
        {mailboxes.map(({ id: mailboxId, label, mailbox, provedAt }) => (
          <Field key={mailboxId} orientation="horizontal">
            <RadioGroupItem
              id={`${id}-${mailboxId}`}
              value={mailboxId}
              aria-describedby={`${id}-${mailboxId}-about`}
            />
            <FieldContent>
              <FieldLabel htmlFor={`${id}-${mailboxId}`}>
                {label === null ? mailbox : `${label} (${mailbox})`}
              </FieldLabel>
              <FieldDescription id={`${id}-${mailboxId}-about`}>
                Confirmed on <Moment at={provedAt} />
              </FieldDescription>
            </FieldContent>
          </Field>
        ))}
        <Field orientation="horizontal">
          <RadioGroupItem id={`${id}-${OTHER}`} value={OTHER} />
          <FieldLabel htmlFor={`${id}-${OTHER}`}>Another mailbox</FieldLabel>
        </Field>
      </RadioGroup>
    </FieldSet>
  );
}

const waitsForDomain = ({ connection, setup }: OpenAddressDetails) =>
  connection.domains.find(
    ({ name, state }) =>
      state !== "ready" && name === domainOf(setup.receivingAddress ?? ""),
  );

export function StartTest({
  about,
  destinations,
  details,
  onBack,
}: {
  about: string | null;
  destinations: ReplyDestinations;
  details: OpenAddressDetails;
  onBack: (() => void) | null;
}) {
  const { setup } = details;
  const tested = setup.publicAddress ?? "";
  const mailboxes = testMailboxes(destinations.mailboxes, details);

  const [choice, setChoice] = useState(() =>
    choose(mailboxes[0]?.id ?? null, mailboxes),
  );

  const chosen =
    mailboxes.find(({ id }) => !choice.known.has(id)) ??
    mailboxes.find(({ id }) => id === choice.id) ??
    null;

  const toSend = useFocusHandoff((from) =>
    focusOn(from.lastElementChild?.querySelector("button")),
  );

  const domain = waitsForDomain(details);
  const toTitle = useFocusHandoff((from) => focusOn(from.querySelector("h3")));

  const command = useStartRouteTest(setup.id);
  const { answer, isLocked, isPending, isUnconfirmed } = command;
  useSpokenAnswer(startRefusal(answer, START_WORDS));
  const isTooOld = isUsedUp(command.error);

  const send = (mailbox: TestMailbox) => {
    if (isUnconfirmed) {
      command.sendAgain();

      return;
    }

    const { route } = destinations;

    const isUnwritten =
      route?.state === "not_written" &&
      route.mailbox === mailbox.mailbox &&
      !isTooOld;

    command.run(
      { generation: setup.generation, testMailboxId: mailbox.id },
      isUnwritten ? route.id : undefined,
    );
  };

  return (
    <Task title={`Test ${tested}`}>
      {about === null ? null : (
        <p className="text-sm leading-relaxed">{about}</p>
      )}
      <p className="text-sm leading-relaxed">
        This test shows that new mail reaches this inbox, and that answers come
        back to it:
      </p>
      <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm leading-relaxed">
        <li>
          Asym sends a test message to a mailbox that you read outside Asym.
        </li>
        <li>You answer it there.</li>
        <li>{`You write a new message from that mailbox to ${tested}.`}</li>
      </ol>
      <p className="text-sm leading-relaxed text-muted-foreground">
        You have 24 hours for it, and you can leave this page meanwhile. The
        messages of the test don’t become conversations.
      </p>
      {destinations.enabled && domain ? (
        <div ref={toTitle} className="flex flex-col items-start gap-2">
          <p className="text-sm leading-relaxed">
            First make sure that this domain can receive mail.
          </p>
          <CheckDomain
            about={`${domain.name}: ${storedDomainWords(domain.state)}`}
            domain={domain.name}
          />
        </div>
      ) : null}
      {destinations.enabled && !domain ? (
        <div className="flex w-full flex-col items-start gap-4">
          {mailboxes.length > 0 ? (
            <MailboxChoice
              chosen={chosen}
              isLocked={isLocked}
              mailboxes={mailboxes}
              onChoose={(id) => {
                setChoice(choose(id, mailboxes));
                command.forget();
              }}
            />
          ) : (
            <p className="text-sm leading-relaxed">
              First confirm the mailbox that you want to use for it.
            </p>
          )}
          <div
            key={chosen ? "send" : "confirm"}
            ref={toSend}
            className="flex w-full flex-col items-start gap-3"
          >
            {chosen ? (
              <>
                <StartAnswer answer={answer} words={START_WORDS} />
                <CommandNotice
                  command={command}
                  title="Nothing was sent"
                  words={
                    isTooOld
                      ? "That request can’t be used any more. Press the button again to start a new test."
                      : undefined
                  }
                />
                <Button
                  type="button"
                  disabled={isPending}
                  focusableWhenDisabled
                  onClick={() => send(chosen)}
                >
                  {isPending && "One moment…"}
                  {!isPending &&
                    (isUnconfirmed ? "Send again" : "Send the test message")}
                </Button>
              </>
            ) : (
              <OtherMailbox
                destinations={destinations}
                setupId={setup.id}
                tested={tested}
              />
            )}
          </div>
        </div>
      ) : null}
      {destinations.enabled ? null : (
        <p className="text-sm leading-relaxed">
          Test messages can’t be sent yet.
          {setup.stage === "active" ? null : " Your setup stays saved."}
        </p>
      )}
      {onBack ? (
        <Button
          type="button"
          variant="ghost"
          disabled={isLocked}
          focusableWhenDisabled
          onClick={onBack}
        >
          Back to the last test
        </Button>
      ) : null}
    </Task>
  );
}
