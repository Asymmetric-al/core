"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { focusOn, useFocusHandoff } from "@asym/ui/hooks";
import { useRef } from "react";
import type { ComponentProps } from "react";

import { useSpokenChange } from "../../hooks/use-spoken-change";
import { useLetInOlderMail } from "../../hooks/use-support-address";
import { readAddressRefusal } from "../../lib/address-refusal";
import type { OpenReview } from "../../lib/address-review";
import {
  comingWords,
  decisionWords,
  heldWords,
  waitingWords,
} from "../../lib/older-mail";
import { SettingsListState } from "../settings/SettingsListState";
import { SettingsPanel } from "../settings/SettingsPanel";
import { useConfirm } from "../workspace/confirm-provider";
import { CommandNotice } from "./CommandNotice";
import { Task } from "./Task";

import { Moment } from "@/app/(app)/settings/editor-parts";
import { runDetached } from "@/lib/detached";

const NONE = "No older mail is waiting.";

const CHANGED =
  "Somebody else changed this address. Check it again before you let the mail in.";

function LetIn({
  command,
  inbox,
  review: { olderMail, setup },
}: {
  command: ReturnType<typeof useLetInOlderMail>;
  inbox: string;
  review: OpenReview;
}) {
  const confirm = useConfirm();
  const { error, isPending, isUnconfirmed } = command;
  const isOutdated = readAddressRefusal(error)?.name === "changed";
  const { count, oldestAt, until } = olderMail;
  const words = decisionWords(olderMail, inbox);

  const ask = async () => {
    const isSure = await confirm({
      title: words.question,
      description: words.consequence,
      confirmLabel: words.action,
      dismissLabel: "Not now",
    });

    if (isSure) {
      command.run({ count, expectedRevision: setup.revision, until });
    }
  };

  return (
    <Task title={waitingWords(olderMail)}>
      {oldestAt === null ? null : (
        <p className="text-sm leading-relaxed">
          {words.origin} <Moment at={oldestAt} />.
        </p>
      )}
      <p className="text-sm leading-relaxed">{words.effect}</p>
      <CommandNotice
        command={command}
        title="The mail wasn’t let in"
        words={isOutdated ? CHANGED : undefined}
      />
      <Button
        type="button"
        variant="outline"
        disabled={isPending}
        focusableWhenDisabled
        onClick={() => {
          if (isUnconfirmed) {
            command.sendAgain();
          } else {
            runDetached(ask());
          }
        }}
      >
        {isPending && "One moment…"}
        {!isPending && (isUnconfirmed ? "Send again" : words.action)}
      </Button>
    </Task>
  );
}

type View = "blocked" | "decide" | "moving" | "none";

function viewOf({ olderMail, unmet, waiting }: OpenReview): View {
  if (olderMail.count > 0) {
    return unmet.length > 0 ? "blocked" : "decide";
  }

  return waiting.count > 0 || olderMail.onItsWay > 0 ? "moving" : "none";
}

const SPOKEN = {
  blocked: "Older mail waits for a decision.",
  decide: "Older mail waits for a decision.",
  moving: "Older mail is on its way into the inbox.",
  none: NONE,
} satisfies Record<View, string>;

export function OlderMail({
  inbox,
  isUnread,
  onRetry,
  review,
}: {
  inbox: string;
  isUnread: boolean;
  onRetry: ComponentProps<typeof SettingsListState>["onRetry"];
  review: OpenReview;
}) {
  const { olderMail, setup, waiting } = review;
  const command = useLetInOlderMail(setup.id, setup.revision);
  const place = useRef<HTMLDivElement>(null);
  const view = viewOf(review);
  useSpokenChange(SPOKEN[view]);

  const toPanel = useFocusHandoff(() =>
    focusOn(place.current?.querySelector("h2")),
  );

  return (
    <div ref={place}>
      <SettingsPanel title="Older mail">
        <div
          key={isUnread ? "unread" : view}
          ref={toPanel}
          className="flex min-w-0 flex-col gap-4 text-sm leading-relaxed"
        >
          <SettingsListState
            noun="the older mail"
            isLoading={false}
            isError={isUnread}
            itemCount={isUnread ? 0 : 1}
            onRetry={onRetry}
          >
            {waiting.count === 0 ? null : <p>{heldWords(waiting.count)}</p>}
            {olderMail.onItsWay === 0 ? null : <p>{comingWords(olderMail)}</p>}
            {view === "none" ? <p>{NONE}</p> : null}
            {view === "decide" ? (
              <LetIn command={command} inbox={inbox} review={review} />
            ) : null}
            {view === "blocked" ? (
              <Task title={waitingWords(olderMail)}>
                <p className="text-sm leading-relaxed">
                  You can decide once the problem above is solved.
                </p>
              </Task>
            ) : null}
          </SettingsListState>
        </div>
      </SettingsPanel>
    </div>
  );
}
