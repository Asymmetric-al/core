"use client";

import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import {
  CheckIcon,
  CircleIcon,
  LockIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { cn } from "@asym/ui/lib/utils";

import type { ComponentProps, KeyboardEvent, ReactElement } from "react";

type StepperName =
  | { "aria-label": string; "aria-labelledby"?: never }
  | { "aria-label"?: never; "aria-labelledby": string };

export type StepperStep = {
  key: string;
  title: string;
  stateText: string;
} & (
  | {
      state: "complete" | "open" | "attention";
      reason?: never;
      render?: ReactElement;
    }
  | { state: "unavailable"; reason: string; render?: never }
);

const STATE_ICONS = {
  complete: CheckIcon,
  open: CircleIcon,
  attention: TriangleAlertIcon,
  unavailable: LockIcon,
} as const;

function nextIndex(key: string, index: number, count: number) {
  switch (key) {
    case "ArrowRight":
    case "ArrowDown": {
      return (index + 1) % count;
    }

    case "ArrowLeft":
    case "ArrowUp": {
      return (index - 1 + count) % count;
    }

    case "Home": {
      return 0;
    }

    case "End": {
      return count - 1;
    }

    default: {
      return null;
    }
  }
}

function moveFocus(event: KeyboardEvent<HTMLElement>, index: number) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return;
  }

  const triggers = event.currentTarget
    .closest("ol")
    ?.querySelectorAll<HTMLElement>('[data-slot="stepper-trigger"]');

  const next = nextIndex(event.key, index, triggers?.length ?? 0);

  if (next === null) {
    return;
  }

  event.preventDefault();
  triggers?.[next]?.focus();
}

type StepperTriggerProps = {
  step: StepperStep;
  index: number;
  current: boolean;
  tabStop: boolean;
  reasonId: string;
  onFocus: () => void;
  onSelect: () => void;
};

function StepperTrigger({
  step,
  index,
  current,
  tabStop,
  reasonId,
  onFocus,
  onSelect,
}: StepperTriggerProps) {
  const unavailable = step.state === "unavailable";
  const Icon = STATE_ICONS[step.state];

  return useRender({
    defaultTagName: "button",
    render: step.render,
    state: { slot: "stepper-trigger", state: step.state, current },
    props: mergeProps<"button">(step.render ? {} : { type: "button" }, {
      tabIndex: tabStop ? 0 : -1,
      "aria-current": current ? "step" : undefined,
      "aria-disabled": unavailable ? true : undefined,
      "aria-describedby": unavailable ? reasonId : undefined,
      className:
        "group/trigger flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-md p-1.5 text-left outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 aria-disabled:cursor-default aria-disabled:hover:bg-transparent",
      onFocus,
      onKeyDown: (event) => {
        moveFocus(event, index);
      },
      onClick: unavailable || current ? undefined : onSelect,
      children: (
        <>
          <span
            aria-hidden="true"
            className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground group-data-current/trigger:ring-2 group-data-current/trigger:ring-primary group-data-[state=attention]/trigger:bg-warning/10 group-data-[state=attention]/trigger:text-warning group-data-[state=complete]/trigger:bg-primary group-data-[state=complete]/trigger:text-primary-foreground group-data-[state=unavailable]/trigger:text-muted-foreground"
          >
            <Icon className="size-3.5" />
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="text-sm leading-snug font-medium wrap-anywhere group-data-current/trigger:font-semibold">
              {step.title}
            </span>{" "}
            <span className="text-xs text-muted-foreground wrap-anywhere">
              {step.stateText}
            </span>
          </span>
        </>
      ),
    }),
  });
}

export type StepperProps = Omit<
  ComponentProps<"nav">,
  "aria-label" | "aria-labelledby" | "children"
> &
  StepperName & {
    steps: readonly StepperStep[];
    value: string;
    onStepSelect?: (key: string) => void;
  };

export function Stepper({
  steps,
  value,
  onStepSelect,
  className,
  ...props
}: StepperProps) {
  const id = useId();

  const [focused, setFocused] = useState({ key: value, value });

  const has = (key: string) => steps.some((step) => step.key === key);

  const tabStop = [focused.value === value ? focused.key : value, value].find(
    has,
  );

  return (
    <nav
      data-slot="stepper"
      className={cn("@container w-full", className)}
      {...props}
    >
      <ol className="flex flex-col gap-1 @2xl:flex-row @2xl:gap-3">
        {steps.map((step, index) => {
          const reasonId = `${id}-reason-${index}`;

          return (
            <li
              key={step.key}
              data-slot="stepper-item"
              className="flex min-w-0 flex-col @2xl:flex-1"
            >
              <StepperTrigger
                step={step}
                index={index}
                current={step.key === value}
                tabStop={step.key === (tabStop ?? steps[0]?.key)}
                reasonId={reasonId}
                onFocus={() => {
                  setFocused({ key: step.key, value });
                }}
                onSelect={() => {
                  onStepSelect?.(step.key);
                }}
              />
              {step.state === "unavailable" ? (
                <p
                  id={reasonId}
                  className="pr-1.5 pb-1.5 pl-10 text-xs text-muted-foreground wrap-anywhere"
                >
                  {step.reason}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
