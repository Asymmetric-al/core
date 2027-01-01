"use client";

import { Button } from "@asym/ui/components/shadcn/button";

import { useSupportInboxCover } from "../../hooks/use-support-inbox-settings";
import type { OpenAddressDetails } from "../../lib/address-steps";
import { provedParts } from "../../lib/route-test";
import type { RouteTest } from "../../lib/route-test";
import { NO_NAME } from "../settings/inbox/PeopleChoice";
import { Task } from "./Task";
import { TestPartLine } from "./TestParts";

import { Moment } from "@/app/(app)/settings/editor-parts";

function Reader({ personId }: { personId: string }) {
  const { data } = useSupportInboxCover();
  const person = data?.staff?.find(({ id }) => id === personId);

  if (!data?.staff) {
    return null;
  }

  return (
    <p className="text-sm leading-relaxed">
      {person
        ? `${person.name ?? NO_NAME} reads what arrives here.`
        : "The person who was to read what arrives here isn’t on your staff any more. Test again to choose somebody else."}
    </p>
  );
}

function UntilWhen({ expiresAt }: { expiresAt: string }) {
  return (
    <p className="text-sm leading-relaxed">
      The test counts until <Moment at={expiresAt} />. Activate the inbox before
      that, or test again.
    </p>
  );
}

export function PassedTest({
  onContinue,
  onNew,
  route,
  test,
}: {
  onContinue: (() => void) | null;
  onNew: (() => void) | null;
  route: NonNullable<OpenAddressDetails["route"]>;
  test: RouteTest | null;
}) {
  return (
    <Task title="The test passed">
      {test?.state === "expired" ? (
        <p className="text-sm leading-relaxed">
          A newer test ran out before everything had arrived. The one that
          passed is still valid.
        </p>
      ) : null}
      <ol className="flex w-full flex-col gap-4">
        {provedParts(route).map((part) => (
          <TestPartLine key={part.key} part={part} />
        ))}
      </ol>
      <p className="text-sm leading-relaxed">
        This shows the way that mail took at that time. It doesn’t promise that
        every later message gets through. For example, a spam filter can still
        hold one back.
      </p>
      {onContinue && route.expiresAt !== null ? (
        <UntilWhen expiresAt={route.expiresAt} />
      ) : null}
      {onContinue ? null : (
        <p className="text-sm leading-relaxed">
          You don’t have to repeat it. This page tells you when a new test is
          needed.
        </p>
      )}
      {test?.monitoredBy ? <Reader personId={test.monitoredBy} /> : null}
      {onContinue || onNew ? (
        <div className="flex flex-wrap gap-2">
          {onContinue ? (
            <Button type="button" onClick={onContinue}>
              Continue
            </Button>
          ) : null}
          {onNew ? (
            <Button type="button" variant="outline" onClick={onNew}>
              Test again
            </Button>
          ) : null}
        </div>
      ) : null}
    </Task>
  );
}
