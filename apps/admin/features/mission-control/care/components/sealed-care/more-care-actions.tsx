"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { MoreHorizontal, ShieldAlert } from "lucide-react";
import { useState } from "react";

import { EmergencyAccessDialog } from "./emergency-access";

export function MoreCareActions({ personnelId }: { personnelId: string }) {
  const [asking, setAsking] = useState(false);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="More care actions"
            >
              <MoreHorizontal aria-hidden="true" />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => setAsking(true)}>
            <ShieldAlert aria-hidden="true" />
            Emergency access…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {asking ? (
        <EmergencyAccessDialog
          personnelId={personnelId}
          onClose={() => setAsking(false)}
        />
      ) : null}
    </>
  );
}
