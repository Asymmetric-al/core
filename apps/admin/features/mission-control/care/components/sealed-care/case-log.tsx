"use client";

import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { Button } from "@asym/ui/components/shadcn/button";
import { useState } from "react";

import { useSealedCareLog } from "../../hooks/use-care";
import { CaseCard } from "./case-card";
import { LoadMore } from "./load-more";
import { logSentence } from "./sealed-care-words";

function LogEntries({ caseId }: { caseId: string }) {
  const { formatDateTime } = useLocaleFormat();
  const log = useSealedCareLog(caseId);
  const items = log.data?.pages.flatMap((page) => page.items) ?? [];

  if (log.isPending) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading the log…
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <ol className="flex flex-col gap-3 text-sm">
        {items.map((item) => (
          <li key={item.id}>
            <p className="wrap-anywhere">{logSentence(item)}</p>
            <p className="text-muted-foreground">
              {formatDateTime(item.logged_at, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </p>
          </li>
        ))}
      </ol>
      <LoadMore query={log} failure="Couldn’t load the log." more="Load more" />
    </div>
  );
}

export function CaseLog({ caseId }: { caseId: string }) {
  const [shown, setShown] = useState(false);

  return (
    <CaseCard
      title="Log"
      description="Who opened or changed this case, and when. Only leads see it. It holds no text from the notes or the files."
    >
      {shown ? (
        <LogEntries caseId={caseId} />
      ) : (
        <Button variant="outline" size="sm" onClick={() => setShown(true)}>
          Show the log
        </Button>
      )}
    </CaseCard>
  );
}
