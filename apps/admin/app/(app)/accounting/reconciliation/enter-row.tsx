"use client";

import type {
  BankSide,
  Reconciliation,
} from "@asym/api/admin/accounting/reconciliation-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { useState } from "react";
import type { ReactNode, RefObject } from "react";

import {
  ACCOUNTING_QUERY_KEY,
  isNotAllowed,
  postEntry,
} from "../accounting-api";
import { NOT_ALLOWED } from "../books-words";
import { EntryWriter } from "../entry-writer";
import { useDayName } from "../moment";
import { ChartStatus, useChart } from "../use-chart";
import { ReadingStatus, useEntries } from "../use-entries";
import { VIEW_TITLES, moneyWords } from "./reconciliation-words";
import { useRowPosting } from "./unanswered";
import { refusedForGood } from "./use-reconciliation";

import type { RowPosting } from "./unanswered";

const TITLES = {
  loading: "Loading the entry form",
  failed: "The entry form couldn’t load",
  old: "This may be out of date",
};

interface NotPosted {
  why: string;
  wrote: string;
}

function Back({ onCancel }: { onCancel: () => void }) {
  return (
    <Button
      variant="outline"
      className="self-start"
      autoFocus
      onClick={onCancel}
    >
      Back to matching
    </Button>
  );
}

const wroteIn = ({ entry: { entry } }: RowPosting) =>
  [entry.reason, entry.reference && `Reference ${entry.reference}`]
    .filter(Boolean)
    .join(" · ");

function Unconfirmed({
  posting,
  row,
  onPosted,
  onRefused,
  onCancel,
}: {
  posting: RowPosting;
  row: BankSide;
  onPosted: () => void;
  onRefused: (refused: NotPosted) => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const dayName = useDayName();
  const wrote = wroteIn(posting);

  const again = useMutation({
    mutationFn: () => postEntry(posting.entry, posting.commandId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });
      onPosted();
    },
    onError: (error) => {
      if (refusedForGood(error)) {
        onRefused({ why: error.message, wrote });
      }
    },
  });

  return (
    <>
      <Alert variant="warning">
        <AlertCircle aria-hidden="true" />
        <AlertTitle>The entry isn’t confirmed</AlertTitle>
        <AlertDescription>
          <p>
            We couldn’t tell whether your entry was posted. Post it again as it
            is: it won’t be posted twice.
          </p>
          <p className="wrap-anywhere">
            {`${dayName(posting.entry.entry.entryDate)}: ${moneyWords(row.amountCents)}. You wrote: ${wrote}`}
          </p>
          {again.error && isNotAllowed(again.error) ? (
            <p>{NOT_ALLOWED}</p>
          ) : null}
        </AlertDescription>
      </Alert>
      <div className="flex flex-wrap gap-2">
        <Button
          autoFocus
          disabled={again.isPending}
          focusableWhenDisabled
          onClick={() => again.mutate()}
        >
          {again.isPending ? "Posting…" : "Post it again"}
        </Button>
        <Button variant="outline" disabled={again.isPending} onClick={onCancel}>
          Back to matching
        </Button>
      </div>
    </>
  );
}

function RowNote({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Alert variant="warning">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

export function EnterRow({
  shown,
  row,
  heading,
  onPosted,
  onCancel,
}: {
  shown: Reconciliation;
  row: BankSide;
  heading: RefObject<HTMLHeadingElement | null>;
  onPosted: () => void;
  onCancel: () => void;
}) {
  const reading = useChart();
  const { chart } = reading;

  const { first, failed, retry } = useEntries(
    { legalEntityId: shown.legalEntityId },
    {},
  );

  const rowId = row.observationId;
  const { postings, posting } = useRowPosting(rowId);
  const [found] = useState(posting);
  const [notPosted, setNotPosted] = useState<NotPosted | null>(null);
  const attempts = postings.attemptsOf(rowId);

  const isUnconfirmed =
    posting?.state === "unanswered" ||
    (posting?.state === "sent" && posting === found);

  const finish = () => {
    postings.posted(rowId);
    onPosted();
  };

  if (posting && isUnconfirmed) {
    return (
      <Unconfirmed
        posting={posting}
        row={row}
        onPosted={() => {
          finish();
          heading.current?.focus();
        }}
        onRefused={(refused) => {
          attempts.forget(posting.entry);
          setNotPosted(refused);
        }}
        onCancel={onCancel}
      />
    );
  }

  return (
    <>
      {notPosted ? (
        <RowNote title="The entry wasn’t posted">
          <p>{notPosted.why}</p>
          <p className="wrap-anywhere">{`You wrote: ${notPosted.wrote}`}</p>
        </RowNote>
      ) : null}
      {posting?.state === "posted" ? (
        <RowNote title="This row has an entry">
          <p>
            {`You already posted an entry for this row. Match it under “${VIEW_TITLES.match}” instead of entering it again.`}
          </p>
        </RowNote>
      ) : null}
      <ChartStatus {...reading} />
      <ReadingStatus
        titles={TITLES}
        shown={first !== null}
        failed={failed}
        retry={retry}
      />
      {chart && first ? (
        <EntryWriter
          writing={{
            correction: null,
            original: null,
            start: {
              date: row.date,
              accountId: shown.accountId,
              amountCents: row.amountCents,
            },
          }}
          chart={chart}
          entries={first}
          heading={heading}
          unanswered={attempts}
          onPosted={finish}
          onCancel={onCancel}
        />
      ) : (
        <Back onCancel={onCancel} />
      )}
    </>
  );
}
