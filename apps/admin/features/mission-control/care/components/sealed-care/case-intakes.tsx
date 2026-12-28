"use client";

import { Button } from "@asym/ui/components/shadcn/button";

import { useSealedCareCaseIntakes } from "../../hooks/use-care";
import { CaseCard } from "./case-card";
import { IntakeItem } from "./intake-item";

export function CaseIntakes({ caseId }: { caseId: string }) {
  const query = useSealedCareCaseIntakes(caseId);
  const items = query.data?.items ?? [];

  if (query.isError && !query.data) {
    return (
      <p role="alert" className="text-sm">
        Couldn’t load the conversations from Support.{" "}
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            query.refetch().catch(globalThis.reportError);
          }}
        >
          Try again
        </Button>
      </p>
    );
  }

  return items.length === 0 ? null : (
    <CaseCard
      title="Conversations from Support"
      description="Support handed these over. Only the people on this case can open them, unless somebody uses emergency access."
    >
      <ul className="flex flex-col gap-2">
        {items.map((intake) => (
          <IntakeItem key={intake.id} intake={intake} />
        ))}
      </ul>
    </CaseCard>
  );
}
