"use client";

import { Stepper } from "@asym/ui/components/primitives/stepper";
import type { StepperStep } from "@asym/ui/components/primitives/stepper";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Card, CardContent, CardHeader } from "@asym/ui/components/shadcn/card";
import { useEffect, useId, useRef } from "react";
import type { ComponentProps, ReactNode } from "react";

import type { AddressStep, SetupStatus } from "../../lib/address-steps";

const STATUS: Record<SetupStatus, ComponentProps<typeof Badge>["variant"]> = {
  "Not saved": "outline",
  "Saved draft": "secondary",
  Checking: "info",
  Active: "success",
  Canceled: "outline",
};

export function SetupFrame({
  about,
  arrives,
  children,
  onStep,
  status,
  step,
  steps,
}: {
  about?: ReactNode;
  arrives: boolean;
  children: ReactNode;
  onStep?: (step: string) => void;
  status: SetupStatus;
  step: AddressStep;
  steps: readonly StepperStep[];
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(arrives ? null : step);

  useEffect(() => {
    if (shown.current !== step) {
      shown.current = step;
      heading.current?.focus();
    }
  }, [step]);

  return (
    <Card className="min-w-0">
      <CardHeader className="flex flex-col gap-4">
        <div className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-sm wrap-anywhere">
          <Badge variant={STATUS[status]}>{status}</Badge>
          {about}
        </div>
        <Stepper
          aria-label="Setup steps"
          steps={steps}
          value={step}
          onStepSelect={onStep}
        />
      </CardHeader>
      <CardContent>
        <section
          aria-labelledby={id}
          className="flex max-w-2xl min-w-0 flex-col gap-5 border-t pt-5 wrap-anywhere"
        >
          <h2
            ref={heading}
            id={id}
            tabIndex={-1}
            className="w-fit rounded-sm text-lg font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {steps.find(({ key }) => key === step)?.title}
          </h2>
          {children}
        </section>
      </CardContent>
    </Card>
  );
}
