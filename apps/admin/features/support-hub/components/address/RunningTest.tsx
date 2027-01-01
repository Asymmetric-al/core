"use client";

import { CopyField } from "@asym/ui/components/primitives/copy-field";
import { Button } from "@asym/ui/components/shadcn/button";
import type { ReactNode } from "react";

import { useSpokenChange } from "../../hooks/use-spoken-change";
import type { AddressStep } from "../../lib/address-steps";
import {
  isLost,
  isWaiting,
  needsConnection,
  testParts,
  testSituation,
} from "../../lib/route-test";
import type { RouteTest } from "../../lib/route-test";
import { Task } from "./Task";
import { TestPartLine } from "./TestParts";

import { Moment } from "@/app/(app)/settings/editor-parts";

export function RunningTest({
  children,
  isBusy,
  onNew,
  onStep,
  test,
}: {
  children: ReactNode;
  isBusy: boolean;
  onNew: () => void;
  onStep: (step: AddressStep) => void;
  test: RouteTest;
}) {
  const { problems, spoken, title } = testSituation(test);
  const isOver = isLost(test);
  const isDisconnected = needsConnection(test);
  useSpokenChange(spoken);

  return (
    <Task title={title}>
      {problems.map((problem) => (
        <p key={problem} className="text-sm leading-relaxed">
          {problem}
        </p>
      ))}
      {isDisconnected ? (
        <Button type="button" onClick={() => onStep("connection")}>
          Look at the connection
        </Button>
      ) : null}
      {isOver ? null : (
        <p className="text-sm leading-relaxed">
          It runs until <Moment at={test.expiresAt} />. You can leave this page:
          the test goes on.
        </p>
      )}
      <ol className="flex w-full flex-col gap-4">
        {testParts(test).map((part) => (
          <TestPartLine key={part.key} part={part}>
            {part.key === "arrival" && part.state !== "done" ? (
              <CopyField label="Subject" value={test.reference} />
            ) : null}
          </TestPartLine>
        ))}
      </ol>
      {isWaiting(test) ? (
        <p className="text-sm leading-relaxed text-muted-foreground">
          Mail can take a few minutes, and a missing message alone doesn’t show
          what is wrong: a spam filter or a forwarding rule can hold it back
          too.
        </p>
      ) : null}
      {children}
      <Button
        type="button"
        variant={isOver && !isDisconnected ? "default" : "outline"}
        disabled={isBusy}
        focusableWhenDisabled
        onClick={onNew}
      >
        Start a new test
      </Button>
    </Task>
  );
}
