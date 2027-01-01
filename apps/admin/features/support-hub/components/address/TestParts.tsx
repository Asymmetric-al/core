"use client";

import { Badge } from "@asym/ui/components/shadcn/badge";
import {
  CircleCheckIcon,
  CircleDashedIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { useSpokenChange } from "../../hooks/use-spoken-change";
import { PART_WORDS, spokenPart } from "../../lib/route-test";
import type { PartState, TestPart } from "../../lib/route-test";

import { Moment } from "@/app/(app)/settings/editor-parts";

interface Look {
  readonly Icon: LucideIcon;
  readonly variant: ComponentProps<typeof Badge>["variant"];
}

const LOOKS: Record<PartState, Look> = {
  attention: { Icon: TriangleAlertIcon, variant: "warning" },
  done: { Icon: CircleCheckIcon, variant: "success" },
  open: { Icon: CircleDashedIcon, variant: "info" },
};

export function TestPartLine({
  children,
  part,
}: {
  children?: ReactNode;
  part: TestPart;
}) {
  const { at, problem, state, title, todo } = part;
  const { Icon, variant } = LOOKS[state];
  useSpokenChange(spokenPart(part));

  return (
    <li className="flex min-w-0 gap-3 text-sm">
      <Icon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 leading-relaxed">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 font-medium">{title}</span>{" "}
          <Badge variant={variant}>{PART_WORDS[state]}</Badge>
        </div>
        {at === null ? null : (
          <p className="text-muted-foreground">
            <Moment at={at} />
          </p>
        )}
        {problem === null ? null : <p>{problem}</p>}
        {todo === null ? null : <p>{todo}</p>}
        {children}
      </div>
    </li>
  );
}
