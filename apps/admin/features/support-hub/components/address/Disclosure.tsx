"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import type { ReactNode } from "react";

export function Disclosure({
  children,
  title,
}: {
  children: ReactNode;
  title: string;
}) {
  return (
    <Collapsible className="flex flex-col items-start gap-2">
      <CollapsibleTrigger
        render={
          <Button type="button" variant="link" size="multiline">
            {title}
          </Button>
        }
      />
      <CollapsibleContent className="w-full">
        <div className="flex min-w-0 flex-col gap-3 text-sm leading-relaxed">
          {children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
