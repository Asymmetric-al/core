"use client";

import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";
import type {
  AccountingEntries,
  EntryPosted,
} from "@asym/api/admin/accounting/entries-answer";
import type {
  AskedNamedEntry,
  GiftPart,
  NamedPreview,
} from "@asym/api/admin/accounting/named-entries-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId } from "react";
import type { ReactNode, RefObject } from "react";

import { AsksTerms } from "./ask-terms";
import { ENTRY_STEPS, ENTRY_TITLES, PLACE_HELP } from "./entries-words";
import { GiftInKindForm } from "./gift-in-kind-form";
import { GiftPartsForm } from "./gift-parts-form";
import { HistoryGiftsForm, WaitingGifts } from "./history-gifts-form";
import { useDayName } from "./moment";
import { checkNamedEntry, postNamedEntry } from "./named-entries-api";
import {
  ACT_WORDS,
  STANDING_TITLES,
  giftName,
  namedRefusalWords,
  partKey,
  partName,
  standingWords,
  whyNotNow,
} from "./named-entries-words";
import { NamedFacts } from "./named-facts";
import { CheckedEntry, CheckedSteps } from "./posting-steps";
import { ReadingStatus } from "./use-entries";
import { useHistoryGifts } from "./use-named-entries";

import type { AskTerms } from "./ask-terms";
import type { NamedToPost } from "./named-entries-api";
import type { GiftAct } from "./named-entries-words";
import type { Attempts, Sending } from "./use-change";

export type NamedWriting =
  | { act: GiftAct; entryId: string; parts: readonly GiftPart[] }
  | { act: "gift_in_kind" }
  | { act: "gift_from_history" };

type NamesById = ReadonlyMap<string, string>;

interface WriterProps {
  unanswered: Attempts<NamedToPost>;
  chart: AccountingChart;
  canDecide: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  onPosted: (posted: EntryPosted) => void;
  onCancel: () => void;
  onOpen: (entryId: string) => void;
}

const RULES = { send: postNamedEntry, titles: ENTRY_TITLES };

const TITLES = {
  loading: "Loading the gifts from another system",
  failed: "The gifts from another system couldn’t load",
  old: "These gifts may be out of date",
};

function StandingAfter({
  asked,
  preview: { standing },
  names,
}: {
  asked: AskedNamedEntry;
  preview: NamedPreview;
  names: NamesById;
}) {
  const headingId = useId();
  const [first] = standing;

  return first ? (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-1 text-sm"
    >
      <h4 id={headingId} className="font-medium">
        {STANDING_TITLES[first.kind]}
      </h4>
      <ul className="flex flex-col gap-0.5">
        {standing.map((one) => (
          <li key={one.part} className="wrap-anywhere tabular-nums">
            {standingWords(one, asked, names)}
          </li>
        ))}
      </ul>
    </section>
  ) : null;
}

function NamedSteps({
  id,
  names,
  renderForm,
  chart: { legalEntityId, funds },
  canDecide,
  ...steps
}: WriterProps & {
  id: string;
  names: NamesById;
  renderForm: (
    sending: Sending<AskedNamedEntry>,
    problem: ReactNode,
    onAsk: AskTerms,
  ) => ReactNode;
}) {
  const known = new Map([
    ...funds.map(({ fundId, name }) => [fundId, name] as const),
    ...names,
  ]);

  return (
    <CheckedSteps<AskedNamedEntry, NamedPreview, NamedToPost, EntryPosted>
      {...steps}
      changesAt={`${id}-date`}
      words={ENTRY_STEPS}
      check={(act) => checkNamedEntry({ legalEntityId, act })}
      bodyOf={(act, previewSha256) => ({ legalEntityId, act, previewSha256 })}
      rules={RULES}
      refusalsOf={({ refusals }, asked) =>
        refusals.map((refusal) => ({
          key: [
            refusal.reason,
            refusal.part,
            refusal.giftId,
            refusal.line,
            refusal.fundId,
          ].join("-"),
          words: namedRefusalWords(refusal, asked, known),
          entryId: refusal.entryId,
        }))
      }
      renderForm={(sending, problem) => (
        <AsksTerms legalEntityId={legalEntityId} canDecide={canDecide}>
          {(onAsk) => renderForm(sending, problem, onAsk)}
        </AsksTerms>
      )}
      renderChecked={({ asked, preview }) => (
        <>
          <CheckedEntry asked={asked} preview={preview} />
          <StandingAfter asked={asked} preview={preview} names={known} />
          {preview.named ? (
            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
              <NamedFacts named={preview.named} />
            </dl>
          ) : null}
        </>
      )}
    />
  );
}

function GiftPartsWriter({
  writing: { act, parts },
  ...writer
}: WriterProps & { writing: Extract<NamedWriting, { act: GiftAct }> }) {
  const id = useId();
  const dayName = useDayName();

  return (
    <NamedSteps
      {...writer}
      id={id}
      names={
        new Map(parts.map((part) => [partKey(part), partName(part, dayName)]))
      }
      renderForm={(sending, problem, onAsk) => (
        <GiftPartsForm
          id={id}
          act={act}
          parts={parts}
          chart={writer.chart}
          sending={sending}
          onAsk={onAsk}
          onCancel={writer.onCancel}
        >
          {problem}
        </GiftPartsForm>
      )}
    />
  );
}

function NothingWaits({
  gifts,
  onOpen,
  onCancel,
}: Pick<WriterProps, "onOpen" | "onCancel"> &
  Pick<ReturnType<typeof useHistoryGifts>, "gifts">) {
  const headingId = useId();

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-lg border border-border p-4"
    >
      <h3 id={headingId} className="text-sm font-medium">
        {ACT_WORDS.gift_from_history.title}
      </h3>
      <p className="text-sm text-muted-foreground">
        {gifts.length === 0
          ? "No gift from another system waits for an entry here."
          : "None of these gifts can be recorded yet."}
      </p>
      {gifts.length > 0 ? <WaitingGifts gifts={gifts} onOpen={onOpen} /> : null}
      <Button
        type="button"
        variant="outline"
        className="self-start"
        onClick={onCancel}
      >
        Back to all entries
      </Button>
    </section>
  );
}

function HistoryGiftsWriter({
  placeHelp,
  ...writer
}: WriterProps & { placeHelp: string }) {
  const id = useId();
  const dayName = useDayName();
  const { chart, onOpen, onCancel } = writer;
  const reading = useHistoryGifts({ legalEntityId: chart.legalEntityId });
  const { gifts, shown, more } = reading;

  const status = (
    <ReadingStatus
      titles={TITLES}
      shown={shown}
      failed={reading.failed}
      retry={reading.retry}
    />
  );

  if (!shown) {
    return (
      <>
        {status}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          onClick={onCancel}
        >
          Back to all entries
        </Button>
      </>
    );
  }

  if (!more && gifts.every((gift) => whyNotNow(gift) !== null)) {
    return <NothingWaits gifts={gifts} onOpen={onOpen} onCancel={onCancel} />;
  }

  const askMore = reading.moreFailed ? "Try again" : "Show more gifts";

  return (
    <>
      {status}
      <NamedSteps
        {...writer}
        id={id}
        names={
          new Map(gifts.map((gift) => [gift.giftId, giftName(gift, dayName)]))
        }
        renderForm={(sending, problem, onAsk) => (
          <HistoryGiftsForm
            id={id}
            chart={chart}
            placeHelp={placeHelp}
            gifts={gifts}
            feeFunds={reading.feeFunds}
            feeFundId={reading.feeFundId}
            renderMore={
              more ? (
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  {reading.moreFailed ? (
                    <p role="alert">More gifts couldn’t load.</p>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={reading.loadingMore}
                    focusableWhenDisabled
                    onClick={reading.loadMore}
                  >
                    {reading.loadingMore ? "Loading…" : askMore}
                  </Button>
                </div>
              ) : null
            }
            onOpen={onOpen}
            sending={sending}
            onAsk={onAsk}
            onCancel={onCancel}
          >
            {problem}
          </HistoryGiftsForm>
        )}
      />
    </>
  );
}

function GiftInKindWriter({
  placeHelp,
  ...writer
}: WriterProps & { placeHelp: string }) {
  const id = useId();

  return (
    <NamedSteps
      {...writer}
      id={id}
      names={new Map()}
      renderForm={(sending, problem, onAsk) => (
        <GiftInKindForm
          id={id}
          chart={writer.chart}
          placeHelp={placeHelp}
          sending={sending}
          onAsk={onAsk}
          onCancel={writer.onCancel}
        >
          {problem}
        </GiftInKindForm>
      )}
    />
  );
}

export function NamedWriter({
  writing,
  entries: { activityLocation },
  ...writer
}: WriterProps & { writing: NamedWriting; entries: AccountingEntries }) {
  const placeHelp = PLACE_HELP[activityLocation];

  switch (writing.act) {
    case "gift_in_kind": {
      return <GiftInKindWriter {...writer} placeHelp={placeHelp} />;
    }

    case "gift_from_history": {
      return <HistoryGiftsWriter {...writer} placeHelp={placeHelp} />;
    }

    case "condition_met":
    case "agent_money_passed_on": {
      return <GiftPartsWriter {...writer} writing={writing} />;
    }

    default: {
      return writing satisfies never;
    }
  }
}
