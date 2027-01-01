"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { focusOn, useFocusHandoff } from "@asym/ui/hooks";
import type { ReactNode, Ref } from "react";

import type { useActivateAddress } from "../../hooks/use-support-address";
import { readAddressRefusal } from "../../lib/address-refusal";
import { testInUse } from "../../lib/address-review";
import type { OpenReview } from "../../lib/address-review";
import type { OpenAddressDetails } from "../../lib/address-steps";
import { CommandNotice } from "./CommandNotice";
import { Task } from "./Task";

import { Moment } from "@/app/(app)/settings/editor-parts";

const USE = "Use the new test";

const CHANGED =
  "Somebody else changed this address. Check it again before you use the test.";

export interface LiveReview {
  readonly review: OpenReview;
  readonly activate: ReturnType<typeof useActivateAddress>;
}

function UseTest({
  command,
  revision,
  route,
}: {
  command: LiveReview["activate"];
  revision: number;
  route: OpenAddressDetails["route"];
}) {
  const { error, isPending, isUnconfirmed } = command;
  const isOutdated = readAddressRefusal(error)?.name === "changed";
  const until = route?.state === "proved" ? route.expiresAt : null;

  return (
    <Task title={USE}>
      <p className="text-sm leading-relaxed">
        It has passed, but this address still counts on the one that was lost.
        Replies can leave again once you use the new one.
      </p>
      {until === null ? null : (
        <p className="text-sm leading-relaxed">
          That is possible until <Moment at={until} />.
        </p>
      )}
      <CommandNotice
        command={command}
        title="The new test isn’t in use"
        words={isOutdated ? CHANGED : undefined}
      />
      <Button
        type="button"
        disabled={isPending}
        focusableWhenDisabled
        onClick={() => {
          if (isUnconfirmed) {
            command.sendAgain();
          } else {
            command.run({ expectedRevision: revision });
          }
        }}
      >
        {isPending && "One moment…"}
        {!isPending && (isUnconfirmed ? "Send again" : USE)}
      </Button>
    </Task>
  );
}

export function TestPlace({
  children,
  live,
  ref,
  route,
}: {
  children: ReactNode;
  live: LiveReview | null;
  ref?: Ref<HTMLDivElement>;
  route: OpenAddressDetails["route"];
}) {
  const toTest = useFocusHandoff((from) => focusOn(from.querySelector("h3")));

  return (
    <div ref={ref} className="flex min-w-0 flex-col gap-5">
      {live && testInUse(live.review).isUnused ? (
        <div ref={toTest}>
          <UseTest
            command={live.activate}
            revision={live.review.setup.revision}
            route={route}
          />
        </div>
      ) : null}
      {children}
    </div>
  );
}
