"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { resolveMissionControlHref } from "@asym/lib/mission-control/routes";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { ChevronRight } from "lucide-react";
import { useId } from "react";

import type { Workflow } from "@asym/lib/mission-control/types";

export function WorkflowsPanel({ workflows }: { workflows: Workflow[] }) {
  const headingId = useId();

  if (workflows.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <h2 id={headingId} className="text-lg font-semibold text-foreground">
        Common tasks
      </h2>
      <div className="grid gap-4 sm:grid-cols-2">
        {workflows.map((workflow) => (
          <Item
            key={workflow.id}
            variant="outline"
            size="sm"
            render={<Link href={resolveMissionControlHref(workflow.route)} />}
          >
            <ItemContent className="min-w-0 self-start">
              <ItemTitle>{workflow.title}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {workflow.description}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <ChevronRight
                aria-hidden="true"
                className="size-4 text-muted-foreground"
              />
            </ItemActions>
          </Item>
        ))}
      </div>
    </section>
  );
}
