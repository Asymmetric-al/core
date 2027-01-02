"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { inDollars } from "./amounts";
import { FieldLink, TickBox, focusSoon } from "./books-form";
import { ChangeForm } from "./change-form";
import { ChangedMeanwhile, useChangesSince } from "./changed-meanwhile";
import {
  CLOSE_WORDS,
  acceptLater,
  acceptNow,
  bankName,
  bankWords,
  boardWords,
  canBeAccepted,
  cardsText,
  exceptionProblem,
  intakeWords,
  isAboutBanks,
  itemWords,
  onlyBanksLeft,
  openBanks,
  placeFor,
  pointsLeft,
  reasonHint,
  stillOpen,
  yearEndWords,
} from "./close-words";
import { Day, useDayName, useMonthName } from "./moment";
import { ReadingFailed } from "./reading-failed";
import { SECTIONS } from "./section-ids";
import { payoutsHref } from "./settlements/payout-address";
import { TextField } from "./text-field";
import { useClose } from "./use-close";

import {
  CLOSE_NEEDS_SOMEONE_ELSE,
  EXCEPTION_NEEDS_AUTHORITY,
} from "@asym/api/admin/accounting/close-answer";
import type {
  AccountingClose,
  CloseCode,
  CloseFinding,
  CloseItem,
} from "@asym/api/admin/accounting/close-answer";
import type { CloseAsked } from "./accounting-api";
import type { Sending } from "./use-change";

const LINK =
  "inline-block py-0.5 align-top text-foreground underline underline-offset-4";

const mayAcceptNow = (close: AccountingClose) =>
  close.mayAcceptExceptions &&
  !close.needsSomeoneElse &&
  canBeAccepted(close) &&
  onlyBanksLeft(close);

function PlaceLink({ finding }: { finding: CloseFinding }) {
  const place = placeFor(finding);

  if (place?.section) {
    return <FieldLink id={SECTIONS[place.section]} message={place.label} />;
  }

  return place?.href ? (
    <Link href={place.href} className={LINK}>
      {place.label}
    </Link>
  ) : null;
}

function Item({
  code,
  item,
  legalEntityId,
}: {
  code: CloseCode;
  item: CloseItem;
  legalEntityId: string;
}) {
  const month = useMonthName();
  const { date, rest } = itemWords(code, item);
  const when = item.kind === "period" ? month(item.id) : null;

  const payoutLink =
    code === "payouts" &&
    item.kind === "payout" &&
    item.state === "by_hand_differs" &&
    item.id !== ""
      ? item.id
      : null;

  return (
    <li className="wrap-anywhere">
      {when ?? (date ? <Day on={date} /> : null)}
      {rest.map((part, place) => (
        <span key={part} className="tabular-nums">
          {place > 0 || date ? " · " : null}
          {part}
        </span>
      ))}
      {payoutLink === null ? null : (
        <>
          {" · "}
          <Link
            href={payoutsHref({ entity: legalEntityId, payout: payoutLink })}
            className={LINK}
          >
            See this payout
            <span className="sr-only">: {payoutLink}</span>
          </Link>
        </>
      )}
    </li>
  );
}

function Items({
  finding: { code, found, items },
  legalEntityId,
}: {
  finding: CloseFinding;
  legalEntityId: string;
}) {
  const shown = items.filter((item) => {
    const { date, rest } = itemWords(code, item);

    return date !== null || rest.length > 0;
  });

  const more = found - shown.length;

  return shown.length > 0 ? (
    <ul className="flex list-disc flex-col gap-0.5 pl-5 text-muted-foreground">
      {shown.map((item) => (
        <Item
          key={`${item.kind}-${item.id}-${item.ordinal}-${item.what}`}
          code={code}
          item={item}
          legalEntityId={legalEntityId}
        />
      ))}
      {more > 0 ? <li>And {more.toLocaleString("en-US")} more</li> : null}
    </ul>
  ) : null;
}

const bankChange = {
  added: "Added",
  gone: "Removed",
  unmatched: "Unmatched",
} as const;

function Banks({ close }: { close: AccountingClose }) {
  const dayName = useDayName();
  const monthName = useMonthName();
  const open = openBanks(close);
  const { yearEndExceptionCents: allowed, mayAcceptExceptions } = close;

  const wayOut = () => {
    if (!canBeAccepted(close)) {
      return null;
    }

    if (!mayAcceptExceptions) {
      return EXCEPTION_NEEDS_AUTHORITY;
    }

    return mayAcceptNow(close) ? acceptNow(open) : acceptLater(open);
  };

  return (
    <>
      <ul className="flex list-disc flex-col gap-0.5 pl-5 text-muted-foreground">
        {open.map((bank) => (
          <li key={bank.accountId} className="wrap-anywhere tabular-nums">
            {bankName(bank)}: {bankWords(bank, { dayName, monthName })}
            {bank.changes.length > 0 ? (
              <ul
                aria-label={`Bank rows for ${bankName(bank)}`}
                className="flex list-disc flex-col gap-0.5 pl-5"
              >
                {bank.changes.map((row) => (
                  <li key={`${row.observationId}-${row.change}`}>
                    {bankChange[row.change]}, {dayName(row.date)},{" "}
                    {inDollars(row.amountCents)}
                    {row.description ? `, ${row.description}` : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
      {close.closesYear ? <p>{yearEndWords(allowed, open)}</p> : null}
      {wayOut() ? <p>{wayOut()}</p> : null}
    </>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const titleId = useId();

  return (
    <div className="flex flex-col gap-2">
      <h4 id={titleId} className="text-sm font-medium">
        {title}
      </h4>
      <ul aria-labelledby={titleId} className="flex flex-col gap-3 text-sm">
        {children}
      </ul>
    </div>
  );
}

function Findings({ close }: { close: AccountingClose }) {
  const { findings, giftsInIntake } = close;
  const open = findings.filter(({ state }) => state === "open");
  const notBuilt = findings.filter(({ state }) => state === "not_built");
  const done = findings.filter(({ state }) => state === "clear");

  const short =
    findings.find(({ code }) => code === "designations")?.amountCents ?? 0;

  return (
    <>
      {open.length > 0 ? (
        <Group title="Still to do">
          {open.map((finding) => (
            <li key={finding.code} className="flex flex-col gap-1">
              <p className="wrap-anywhere">
                {CLOSE_WORDS[finding.code].open(finding.found, finding.items)}
                {finding.amountCents !== null &&
                finding.amountCents !== 0 &&
                !isAboutBanks(finding.code) ? (
                  <span className="tabular-nums">
                    {" "}
                    {inDollars(finding.amountCents)} in all.
                  </span>
                ) : null}
              </p>
              {isAboutBanks(finding.code) ? (
                <Banks close={close} />
              ) : (
                <Items finding={finding} legalEntityId={close.legalEntityId} />
              )}
              <p className="flex flex-wrap gap-x-4 gap-y-1">
                {finding.code === "payouts" &&
                finding.items.some(
                  ({ state }) => state === "by_hand_differs",
                ) ? (
                  <FieldLink id={SECTIONS.entries} message="Go to Entries" />
                ) : null}
                <PlaceLink finding={finding} />
              </p>
            </li>
          ))}
        </Group>
      ) : null}
      {notBuilt.length > 0 ? (
        <div className="flex flex-col gap-2">
          <Group title="What Asym can’t check yet">
            {notBuilt.map(({ code }) => (
              <li key={code}>{CLOSE_WORDS[code].waits}</li>
            ))}
          </Group>
          <p className="text-sm text-muted-foreground">
            No month can close for good until Asym can check this. Nothing for
            your team to do.
          </p>
        </div>
      ) : null}
      {done.length > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">
            Done ({done.length})
          </summary>
          <ul className="flex list-disc flex-col gap-1 pt-2 pl-5 text-muted-foreground">
            {done.map(({ code }) => (
              <li key={code}>{CLOSE_WORDS[code].done}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {short > 0 ? (
        <p className="text-sm text-muted-foreground">{boardWords(short)}</p>
      ) : null}
      {giftsInIntake > 0 ? (
        <p className="text-sm text-muted-foreground">
          {intakeWords(giftsInIntake)}
        </p>
      ) : null}
    </>
  );
}

type Reasons = Readonly<Record<string, string>>;

const CONFIRM = "Confirm this, or leave the month as it is.";

const AGAIN = "I checked this month’s list and my reasons again.";

function ConfirmForm({
  close,
  changed,
  sending,
  reasonKept,
  exceptionsKept: [whyOf, setWhyOf],
  onCancel,
  children,
}: {
  close: AccountingClose;
  changed: boolean;
  sending: Sending<CloseAsked>;
  reasonKept: readonly [string, (reason: string) => void];
  exceptionsKept: readonly [Reasons, (reasons: Reasons) => void];
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const month = useMonthName()(close.periodStart);
  const dayName = useDayName();
  const monthName = useMonthName();

  const [cards, setCards] = useState<readonly string[]>(() =>
    close.liabilities
      .filter(({ accountId }) => close.cardsLastMonth.includes(accountId))
      .map(({ accountId }) => accountId),
  );

  const accepted = openBanks(close).map((bank) => ({
    bank,
    fieldId: `${id}-${bank.accountId}`,
    why: whyOf[bank.accountId] ?? "",
  }));

  const [confirmed, setConfirmed] = useState<readonly string[]>([]);
  const [checkedAgain, setCheckedAgain] = useState(!changed);
  const againId = `${id}-again`;

  const statements = [
    ...close.statements,
    {
      code: "cards",
      text: cardsText(
        close.liabilities.filter(({ accountId }) => cards.includes(accountId)),
      ),
    },
  ];

  const statementId = (code: string) => `${id}-${code}`;

  const tick = (code: string, checked: boolean) =>
    setConfirmed(
      checked
        ? [...confirmed, code]
        : confirmed.filter((other) => other !== code),
    );

  const chooseCard = (accountId: string, chosen: boolean) => {
    setCards(
      chosen
        ? [...cards, accountId]
        : cards.filter((other) => other !== accountId),
    );
    tick("cards", false);
  };

  const box = (
    { code, text }: { code: string; text: string },
    problemOf: (field: string) => string | undefined,
  ) => (
    <TickBox
      key={code}
      id={statementId(code)}
      checked={confirmed.includes(code)}
      onChange={(checked) => tick(code, checked)}
      problem={problemOf(statementId(code))}
    >
      <span className="wrap-anywhere">{text}</span>
    </TickBox>
  );

  return (
    <ChangeForm
      id={id}
      title={`Confirm what Asym can’t see for ${month}`}
      description="Your name, these statements and the figures of the month are kept with the close."
      reasonLabel="What did you check?"
      submitLabel="Close for good"
      pendingLabel="Closing…"
      sending={sending}
      problems={[
        {
          id: againId,
          message: checkedAgain ? undefined : `Confirm: ${AGAIN}`,
        },
        ...accepted.map(({ bank, fieldId, why }) => ({
          id: fieldId,
          message: exceptionProblem(bank, why),
        })),
        ...statements.map(({ code, text }) => ({
          id: statementId(code),
          message: confirmed.includes(code) ? undefined : `Confirm: ${text}`,
        })),
      ]}
      reasonKept={reasonKept}
      changeOf={(reason): CloseAsked => ({
        legalEntityId: close.legalEntityId,
        periodStart: close.periodStart,
        expectedRevision: close.revision,
        viewSha256: close.viewSha256,
        confirmed: statements.flatMap(({ code }) =>
          confirmed.includes(code) ? [code] : [],
        ),
        cards: [...cards],
        cardsText: statements.at(-1)?.text ?? "",
        exceptions: accepted.map(({ bank, why }) => ({
          accountId: bank.accountId,
          reason: why.trim(),
        })),
        reason,
      })}
      onCancel={onCancel}
      renderFields={(problemOf) => {
        const said = (field: string) =>
          problemOf(field) === undefined ? undefined : CONFIRM;

        return (
          <>
            {changed ? (
              <TickBox
                id={againId}
                checked={checkedAgain}
                onChange={setCheckedAgain}
                problem={said(againId)}
              >
                {AGAIN}
              </TickBox>
            ) : null}
            {accepted.map(({ bank, fieldId, why }) => (
              <TextField
                key={fieldId}
                id={fieldId}
                label={`Why do you accept ${bankName(bank)} as it is?`}
                description={[
                  bankWords(bank, { dayName, monthName }),
                  reasonHint(bank),
                ]
                  .filter(Boolean)
                  .join(" ")}
                value={why}
                onChange={(reason) =>
                  setWhyOf({ ...whyOf, [bank.accountId]: reason })
                }
                problem={problemOf(fieldId)}
                multiline
              />
            ))}
            <fieldset className="flex flex-col gap-3">
              <legend className="sr-only">What you confirm</legend>
              {close.statements.map((statement) => box(statement, said))}
            </fieldset>
            <fieldset className="flex flex-col gap-3">
              <legend className="pb-3 text-sm font-medium">
                Organization cards
              </legend>
              {close.liabilities.length > 0 ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    Choose each account that holds what you owe on a card. Leave
                    them empty if you have no cards.
                  </p>
                  {close.liabilities.map(
                    ({ accountId, number, name, owedCents }) => (
                      <TickBox
                        key={accountId}
                        id={statementId(accountId)}
                        checked={cards.includes(accountId)}
                        onChange={(chosen) => chooseCard(accountId, chosen)}
                        problem={undefined}
                      >
                        <span className="wrap-anywhere">
                          {number} {name} ·{" "}
                          <span className="tabular-nums">
                            {inDollars(owedCents)}
                          </span>
                        </span>
                      </TickBox>
                    ),
                  )}
                  <p className="text-sm font-medium">What you confirm</p>
                </>
              ) : null}
              {statements.slice(-1).map((statement) => box(statement, said))}
            </fieldset>
          </>
        );
      }}
    >
      {children}
    </ChangeForm>
  );
}

function Needs({
  close,
  sending,
  onCancel,
  children,
}: {
  close: AccountingClose;
  sending: Sending<CloseAsked>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const reasonKept = useState("");
  const exceptionsKept = useState<Reasons>({});
  const left = close.findings.filter(stillOpen).length;
  const accepting = mayAcceptNow(close);
  const ready = (left === 0 && !close.needsSomeoneElse) || accepting;
  const [asked, setAsked] = useState(ready);

  if (ready && !asked) {
    setAsked(true);
  }

  const changes = useChangesSince(asked ? close.viewSha256 : null);

  return (
    <>
      {close.closesYear ? (
        <p className="text-sm text-muted-foreground">
          This is the last month of the fiscal year. Closing it for good closes
          the year. You don’t need a closing entry.
        </p>
      ) : null}
      {ready ? null : children}
      {left > 0 && !accepting ? (
        <p role="status" className="text-sm font-medium">
          {pointsLeft(left)}
        </p>
      ) : null}
      {close.needsSomeoneElse ? (
        <p className="text-sm font-medium">{CLOSE_NEEDS_SOMEONE_ELSE}</p>
      ) : null}
      <ChangedMeanwhile
        changes={sending.pending || sending.stored !== null ? 0 : changes}
        says={`This month’s list changed while you were working${
          ready
            ? ", so your confirmations are cleared. What you wrote is still here."
            : "."
        }`}
      />
      <Findings close={close} />
      {ready ? (
        <ConfirmForm
          key={close.viewSha256}
          close={close}
          changed={changes > 0}
          sending={sending}
          reasonKept={reasonKept}
          exceptionsKept={exceptionsKept}
          onCancel={onCancel}
        >
          {children}
        </ConfirmForm>
      ) : (
        <div>
          <Button type="button" variant="outline" onClick={onCancel}>
            Back to the months
          </Button>
        </div>
      )}
    </>
  );
}

export function CloseMonth({
  legalEntityId,
  periodStart,
  sending,
  onCancel,
  children,
}: {
  legalEntityId: string;
  periodStart: string;
  sending: Sending<CloseAsked>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const month = useMonthName()(periodStart);
  const { found, failed, retry } = useClose(legalEntityId, periodStart);
  const view = found?.viewSha256;

  useEffect(() => {
    heading.current?.focus();
  }, []);

  useEffect(() => {
    if (view !== undefined) {
      focusSoon(heading, { onlyIfLost: true });
    }
  }, [view]);

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-lg border border-border p-4"
    >
      <div className="flex flex-col gap-1">
        <h3
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="text-sm font-medium outline-none"
        >
          Close {month} for good
        </h3>
        <p className="text-sm text-muted-foreground">
          After this, nothing more goes into the month unless someone reopens
          it.
        </p>
      </div>
      {failed ? (
        <ReadingFailed
          title={
            found
              ? "This list may be old"
              : "What this month still needs couldn’t load"
          }
          old={found !== null}
          onRetry={retry}
        />
      ) : null}
      {found ? (
        <Needs close={found} sending={sending} onCancel={onCancel}>
          {children}
        </Needs>
      ) : (
        <>
          {failed ? null : (
            <div
              role="status"
              aria-label="Checking what this month still needs"
            >
              <Skeleton className="h-40 rounded-lg" />
            </div>
          )}
          {children}
          <div>
            <Button type="button" variant="outline" onClick={onCancel}>
              Back to the months
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
