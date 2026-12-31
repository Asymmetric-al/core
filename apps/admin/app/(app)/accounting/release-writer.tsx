"use client";

import { ENTRY_REFUSED } from "@asym/api/admin/accounting/entries-answer";
import type {
  EntryPosted,
  EntryRefusal,
} from "@asym/api/admin/accounting/entries-answer";
import type {
  AskedEvidence,
  AskedRelease,
  EvidenceLine,
  Restriction,
} from "@asym/api/admin/accounting/restrictions-answer";
import type { ShownFund } from "@asym/api/admin/accounting/chart-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { centsOf, inDollars, plainAmount } from "./amounts";
import { RadioQuestion, TickBox, focusSoon } from "./books-form";
import { ChangeForm } from "./change-form";
import {
  KIND_OPTIONS,
  PRIVACY_NOTE,
  dayProblem,
  oneLine,
  referenceProblem,
} from "./entries-words";
import { EvidencePicker } from "./evidence-picker";
import { useDayName } from "./moment";
import { PostingSteps } from "./posting-steps";
import { checkRelease, postRelease } from "./restrictions-api";
import { accountWords, dueWords, restsOnLines } from "./restrictions-words";
import { TextField } from "./text-field";

import type { ReleaseToPost } from "./restrictions-api";
import type { Attempts, Sending } from "./use-change";

interface DraftUse {
  key: string;
  entryId: string;
  ordinal: number;
  isAsset: boolean;
  title: string;
  amount: string;
  placedOn: string;
}

const WORDS = {
  checked: "Check this release",
  notChecked: "The release wasn’t checked",
  post: "Post release",
};

const RELEASE = {
  send: postRelease,
  titles: {
    refused: "The release wasn’t posted",
    lost: "The release isn’t confirmed",
    saved: "The release was posted",
  },
};

const KINDS = KIND_OPTIONS.flatMap(({ value, title }) =>
  value === "reconciling" ? [] : [{ value, title }],
);

const AMOUNT_NEEDED = "Enter an amount in dollars and cents.";

const usable = (amount: string) => {
  const cents = centsOf(amount);

  return cents === null || cents === 0 ? null : cents;
};

const fieldsOf = (id: string, { key }: DraftUse) => ({
  amount: `${id}-${key}-amount`,
  day: `${id}-${key}-day`,
});

function UsedLine({
  id,
  use,
  problemOf,
  onChange,
  onRemove,
}: {
  id: string;
  use: DraftUse;
  problemOf: (id: string) => string | undefined;
  onChange: (use: DraftUse) => void;
  onRemove: () => void;
}) {
  const fields = fieldsOf(id, use);

  return (
    <li className="flex flex-col gap-3 py-4">
      <div className="flex min-h-8 items-start justify-between gap-4">
        <p
          id={`${id}-${use.key}`}
          className="text-sm font-medium wrap-anywhere"
        >
          {use.title}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Remove ${use.title}`}
          onClick={onRemove}
        >
          Remove
        </Button>
      </div>
      <div
        role="group"
        aria-labelledby={`${id}-${use.key}`}
        className="grid items-start gap-3 sm:grid-cols-2"
      >
        <TextField
          id={fields.amount}
          label="Amount to release"
          value={use.amount}
          onChange={(amount) => onChange({ ...use, amount })}
          problem={problemOf(fields.amount)}
          inputMode="decimal"
          required
        />
        {use.isAsset ? (
          <TextField
            id={fields.day}
            label="Placed in service on"
            value={use.placedOn}
            onChange={(placedOn) => onChange({ ...use, placedOn })}
            problem={problemOf(fields.day)}
            type="date"
            required
          />
        ) : null}
      </div>
    </li>
  );
}

function useDraft(restriction: Restriction) {
  const dayName = useDayName();

  const [uses, setUses] = useState<readonly DraftUse[]>(() =>
    restriction.due.flatMap((due) =>
      due.entryId === null || due.ordinal === null
        ? []
        : [
            {
              key: crypto.randomUUID(),
              entryId: due.entryId,
              ordinal: due.ordinal,
              isAsset: false,
              title: dueWords(due, dayName),
              amount: plainAmount(due.amountCents),
              placedOn: "",
            },
          ],
    ),
  );

  const [whole, setWhole] = useState(
    plainAmount(restriction.dueCents || restriction.heldCents),
  );

  const left =
    restriction.heldCents -
    uses.reduce((sum, use) => sum + (usable(use.amount) ?? 0), 0);

  return {
    uses,
    whole,
    setWhole,
    change: (next: DraftUse) =>
      setUses((now) => now.map((use) => (use.key === next.key ? next : use))),
    remove: (key: string) =>
      setUses((now) => now.filter((use) => use.key !== key)),
    add: (line: EvidenceLine) =>
      setUses((now) => [
        ...now,
        {
          key: crypto.randomUUID(),
          entryId: line.entryId,
          ordinal: line.ordinal,
          isAsset: line.kind === "asset",
          title: `${dayName(line.entryDate)} · ${accountWords(line)}`,
          amount: plainAmount(Math.min(line.remainingCents, Math.max(left, 0))),
          placedOn: "",
        },
      ]),
  };
}

function ReleaseForm({
  id,
  name,
  legalEntityId,
  restriction,
  funds,
  today,
  sending,
  refused,
  onCancel,
  children,
}: {
  id: string;
  name: string;
  legalEntityId: string;
  restriction: Restriction;
  funds: readonly ShownFund[];
  today: string;
  sending: Sending<AskedRelease>;
  refused: readonly EntryRefusal[];
  onCancel: () => void;
  children?: ReactNode;
}) {
  const usesId = useId();
  const dayName = useDayName();
  const { fundId, restrictionKey, endsBy, endsOn, heldCents } = restriction;
  const [date, setDate] = useState(today);
  const [reference, setReference] = useState("");
  const [kind, setKind] = useState(KINDS[0]?.value ?? "ordinary");
  const [otherOrder, setOtherOrder] = useState(false);
  const draft = useDraft(restriction);
  const { uses } = draft;
  const onLines = restsOnLines(endsBy);
  const pickerId = `${id}-evidence`;
  const wholeId = `${id}-whole`;

  const askedEvidence = (): AskedEvidence[] =>
    onLines
      ? uses.map(({ entryId, ordinal, isAsset, placedOn, amount }) => ({
          entryId,
          ordinal,
          placedOn: isAsset ? placedOn : null,
          amountCents: usable(amount) ?? 0,
        }))
      : [{ passedOn: endsOn ?? "", amountCents: usable(draft.whole) ?? 0 }];

  const evidenceProblems = onLines
    ? [
        {
          id: `${pickerId}-fund`,
          message:
            uses.length === 0
              ? "Add at least one expense that this release rests on."
              : undefined,
        },
        ...uses.flatMap((use) => [
          {
            id: fieldsOf(id, use).amount,
            message:
              usable(use.amount) === null
                ? `${use.title}: ${AMOUNT_NEEDED}`
                : undefined,
          },
          {
            id: fieldsOf(id, use).day,
            message:
              use.isAsset && !use.placedOn
                ? `${use.title}: ${ENTRY_REFUSED.service_day_missing}`
                : undefined,
          },
        ]),
      ]
    : [
        {
          id: wholeId,
          message: usable(draft.whole) === null ? AMOUNT_NEEDED : undefined,
        },
      ];

  return (
    <ChangeForm<AskedRelease>
      id={id}
      title={`Release from restriction: ${name}`}
      description={`The money stays in the same fund. It moves from “with donor restrictions” to “without donor restrictions”. ${PRIVACY_NOTE}`}
      reasonLabel="Why can this be released?"
      submitLabel="Check release"
      pendingLabel="Checking…"
      sending={sending}
      problems={[
        { id: `${id}-date`, message: dayProblem(date, today) },
        { id: `${id}-reference`, message: referenceProblem(reference) },
        ...evidenceProblems,
      ]}
      changeOf={(reason) => ({
        entryDate: date,
        entryKind: kind,
        reason: oneLine(reason),
        reference: oneLine(reference) || null,
        fundId,
        restrictionKey,
        otherOrder,
        evidence: askedEvidence(),
      })}
      onCancel={onCancel}
      renderFields={(problemOf) => (
        <>
          <p className="text-sm">
            It holds{" "}
            <span className="font-medium tabular-nums">
              {inDollars(heldCents)}
            </span>
            .
          </p>
          <div className="flex flex-wrap items-start gap-3">
            <div className="w-full sm:w-56">
              <TextField
                id={`${id}-date`}
                label="Date"
                value={date}
                onChange={setDate}
                problem={problemOf(`${id}-date`)}
                type="date"
                autoFocus
                required
              />
            </div>
            <div className="min-w-0 flex-1 basis-56">
              <TextField
                id={`${id}-reference`}
                label="Reference (optional)"
                value={reference}
                onChange={setReference}
                problem={problemOf(`${id}-reference`)}
              />
            </div>
          </div>
          <RadioQuestion
            id={`${id}-kind`}
            question="What kind of entry is it?"
            description="A soft-closed month only takes an adjusting entry, from someone with the right to adjust it."
            options={KINDS}
            value={kind}
            onChange={(value) => {
              const next = KINDS.find((one) => one.value === value);

              if (next) {
                setKind(next.value);
              }
            }}
            problem={undefined}
            required
          />
          {onLines ? (
            <section aria-labelledby={usesId} className="flex flex-col gap-2">
              <div className="flex flex-col gap-1">
                <h4 id={usesId} className="text-sm font-medium">
                  What it was spent on
                </h4>
                <p className="text-sm text-muted-foreground">
                  The same dollar of an expense can release a restriction only
                  once. If money for an expense came back, or its cost moved to
                  another fund, enter it as a correction of that expense.
                </p>
              </div>
              {uses.length > 0 ? (
                <ul
                  aria-labelledby={usesId}
                  className="flex flex-col divide-y divide-border"
                >
                  {uses.map((use) => (
                    <UsedLine
                      key={use.key}
                      id={id}
                      use={use}
                      problemOf={problemOf}
                      onChange={draft.change}
                      onRemove={() => {
                        draft.remove(use.key);
                        focusSoon({
                          get current() {
                            return document.querySelector<HTMLElement>(
                              `[id="${pickerId}-fund"]`,
                            );
                          },
                        });
                      }}
                    />
                  ))}
                </ul>
              ) : null}
              <EvidencePicker
                id={pickerId}
                legalEntityId={legalEntityId}
                restriction={restriction}
                funds={funds}
                chosen={uses}
                problem={problemOf(`${pickerId}-fund`)}
                onChoose={draft.add}
              />
            </section>
          ) : (
            <TextField
              id={wholeId}
              label="Amount to release"
              description={
                endsOn === null
                  ? undefined
                  : `Its last day, ${dayName(endsOn)}, has passed.`
              }
              value={draft.whole}
              onChange={draft.setWhole}
              problem={problemOf(wholeId)}
              inputMode="decimal"
              required
            />
          )}
          {refused.includes("other_restriction_ends_first") || otherOrder ? (
            <TickBox
              id={`${id}-order`}
              checked={otherOrder}
              onChange={setOtherOrder}
              problem={undefined}
            >
              Release this one, though another that fits ends sooner. My reason
              below says why.
            </TickBox>
          ) : null}
        </>
      )}
    >
      {children}
    </ChangeForm>
  );
}

export function ReleaseWriter({
  name,
  legalEntityId,
  restriction,
  funds,
  today,
  heading,
  unanswered,
  onPosted,
  onCancel,
}: {
  name: string;
  legalEntityId: string;
  restriction: Restriction;
  funds: readonly ShownFund[];
  today: string;
  heading: RefObject<HTMLHeadingElement | null>;
  unanswered: Attempts<ReleaseToPost>;
  onPosted: (posted: EntryPosted) => void;
  onCancel: () => void;
}) {
  const id = useId();

  return (
    <PostingSteps<AskedRelease, ReleaseToPost>
      id={id}
      words={WORDS}
      check={(release) => checkRelease({ legalEntityId, release })}
      bodyOf={(release, previewSha256) => ({
        legalEntityId,
        release,
        previewSha256,
      })}
      rules={RELEASE}
      heading={heading}
      unanswered={unanswered}
      onPosted={onPosted}
      renderForm={(sending, problem, refused) => (
        <ReleaseForm
          id={id}
          name={name}
          legalEntityId={legalEntityId}
          restriction={restriction}
          funds={funds}
          today={today}
          sending={sending}
          refused={refused}
          onCancel={onCancel}
        >
          {problem}
        </ReleaseForm>
      )}
      onCancel={onCancel}
    />
  );
}
