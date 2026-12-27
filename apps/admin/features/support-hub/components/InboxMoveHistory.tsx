"use client";

import { useSupportInboxMoves } from "@asym/database/hooks";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@asym/ui/components/shadcn/dialog";
import { SearchableSelect } from "@asym/ui/components/shadcn/searchable-select";
import { History } from "lucide-react";
import { useState } from "react";

import { ActivityEntry } from "./detail/timeline/ActivityEntry";
import { useSupportInboxes } from "../hooks/use-support-inbox-settings";
import type { SupportReadOutcome } from "../lib/api-client";

function HistoryError({ retry }: { retry: () => Promise<SupportReadOutcome> }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="alert">Couldn’t load move history.</p>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          retry().catch(globalThis.reportError);
        }}
      >
        Try again
      </Button>
    </div>
  );
}

function Departures({ inboxId }: { inboxId: string }) {
  const moves = useSupportInboxMoves(inboxId);

  if (moves.isError || moves.isPaused) {
    return <HistoryError retry={moves.refetch} />;
  }

  if (moves.isPending) {
    return <p role="status">Loading move history…</p>;
  }

  if (!moves.data.length) {
    return <p role="status">No conversations have moved out of this inbox.</p>;
  }

  return (
    <ol aria-label="Conversations moved out" className="space-y-2">
      {[...moves.data].reverse().map((move) => (
        <ActivityEntry key={move.id} message={move} departure />
      ))}
    </ol>
  );
}

function InboxHistory() {
  const inboxes = useSupportInboxes();
  const [selected, setSelected] = useState<string | null>(null);

  if (inboxes.isError) {
    return <HistoryError retry={inboxes.refetch} />;
  }

  if (!inboxes.isReady) {
    return <p role="status">Loading inboxes…</p>;
  }

  const inbox =
    inboxes.data.find((item) => item.id === selected) ?? inboxes.data[0];

  if (!inbox) {
    return <p role="status">No inboxes available.</p>;
  }

  return (
    <>
      <SearchableSelect
        label="From inbox"
        value={inbox.id}
        items={inboxes.data.map((item) => ({
          value: item.id,
          label: item.name,
        }))}
        onValueChange={setSelected}
      />
      <Departures inboxId={inbox.id} />
    </>
  );
}

export function InboxMoveHistory() {
  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button type="button" variant="ghost" size="sm">
            <History aria-hidden="true" />
            Move history
          </Button>
        }
      />
      <DialogContent scrollable>
        <DialogHeader>
          <DialogTitle>Move history</DialogTitle>
          <DialogDescription>
            See where conversations went when they left an inbox.
          </DialogDescription>
        </DialogHeader>
        <InboxHistory />
      </DialogContent>
    </Dialog>
  );
}
