"use client";

import type { SupportAddressObstacle } from "@asym/api/admin/support-hub/address-setup-answers";
import { Button } from "@asym/ui/components/shadcn/button";
import { focusOn, useFocusHandoff } from "@asym/ui/hooks";

import type { OpenAddressDesk } from "../../lib/address-draft";
import { domainOf } from "../../lib/address-steps";
import type { AddressStep, OpenAddressDetails } from "../../lib/address-steps";
import { DomainRecords } from "./DomainRecords";
import { ForwardingInstructions } from "./ForwardingInstructions";
import { ObstacleTask } from "./ObstacleTask";
import { StartKeeping } from "./StartKeeping";
import { Task } from "./Task";

function connectionProblem({
  connection: { reason, state },
}: OpenAddressDetails): SupportAddressObstacle | null {
  if (state === "ready") {
    return null;
  }

  return state === "unavailable"
    ? { outcome: "not_available" }
    : { outcome: "connection_not_ready", reason: reason ?? state };
}

const DOMAIN_PROBLEM = {
  unknown: "domain_unchecked",
  not_moved: "domain_not_moved",
  pending: "domain_not_ready",
  failed: "domain_not_ready",
  unqualified: "domain_not_ready",
} as const;

const LACKS_RECORDS = new Set(["failed", "pending"]);

function domainProblem(
  { connection, setup }: OpenAddressDetails,
  receivingAddress: string,
): SupportAddressObstacle | null {
  const domain = domainOf(receivingAddress);
  const known = connection.domains.find(({ name }) => name === domain);

  if (!known) {
    return { outcome: "domain_unknown" };
  }

  const isRecordTask = setup.path === "new" && LACKS_RECORDS.has(known.state);

  return known.state === "ready" || isRecordTask
    ? null
    : { outcome: DOMAIN_PROBLEM[known.state], domain };
}

function OutsideWork({
  details,
  hasOtherTask,
  receivingAddress,
}: {
  details: OpenAddressDetails;
  hasOtherTask: boolean;
  receivingAddress: string;
}) {
  if (details.setup.path === "new") {
    return <DomainRecords details={details} hasOtherTask={hasOtherTask} />;
  }

  return details.forwards === false ? (
    <Task title="Nothing to change in your mail service">
      <p className="text-sm leading-relaxed">
        {`Mail to ${receivingAddress} already comes to Asym. Go on and test it.`}
      </p>
    </Task>
  ) : (
    <ForwardingInstructions
      receivingAddress={receivingAddress}
      setup={details.setup}
    />
  );
}

export function ConnectionStep({
  canGoOn,
  desk,
  details,
  onStep,
}: {
  canGoOn: boolean;
  desk: OpenAddressDesk;
  details: OpenAddressDetails;
  onStep: (step: AddressStep) => void;
}) {
  const { receivingAddress } = details.setup;

  const toNextTask = useFocusHandoff((from) =>
    focusOn(from.querySelector("h3")),
  );

  if (receivingAddress === null) {
    const { obstacle } = details;

    return (
      <div key={obstacle?.outcome ?? "start"} ref={toNextTask}>
        {obstacle ? (
          <ObstacleTask
            desk={desk}
            details={details}
            obstacle={obstacle}
            onStep={onStep}
          />
        ) : (
          <StartKeeping desk={desk} details={details} />
        )}
      </div>
    );
  }

  const stopped = connectionProblem(details);
  const problem = stopped ?? domainProblem(details, receivingAddress);

  return (
    <div
      key={problem?.outcome ?? "outside"}
      ref={toNextTask}
      className="flex min-w-0 flex-col gap-6"
    >
      {problem ? (
        <ObstacleTask
          desk={desk}
          details={details}
          obstacle={problem}
          onStep={onStep}
        />
      ) : null}
      {stopped ? null : (
        <OutsideWork
          details={details}
          hasOtherTask={problem !== null}
          receivingAddress={receivingAddress}
        />
      )}
      {canGoOn && !stopped ? (
        <Button
          type="button"
          className="self-start"
          onClick={() => onStep("verify")}
        >
          Continue
        </Button>
      ) : null}
    </div>
  );
}
