"use client";

import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";
import type {
  MoneyOfFund,
  MoneyToDecide as Waiting,
  MoneyToSettle,
  OpenDispute,
  SettledMoney,
} from "@asym/api/admin/accounting/settle-money-answer";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Alert, AlertTitle } from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { useQuery } from "@tanstack/react-query";
import { CircleCheck } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../_lib/route-guards";
import { WaitsForCheck } from "./book-check";
import { focusSoon } from "./books-form";
import { Day, useDayName } from "./moment";
import { ReadingFailed } from "./reading-failed";
import { loadMoneyToSettle, moneyToSettleQueryKey } from "./settle-money-api";
import type { MoneyToPost } from "./settle-money-api";
import { MoneySteps } from "./settle-money-form";
import type { MoneyTask } from "./settle-money-form";
import {
  DECIDED_TITLE,
  OPEN_TITLE,
  WAITING_TITLE,
  aboveTheGiftInWords,
  canBeTakenBack,
  fundsInWords,
  heldBackInWords,
  moneyRefusalWords,
  moneySize,
  settledName,
  waitingInWords,
  waitingName,
  whyItHasToGo,
  whyItWaits,
} from "./settle-money-words";
import { unansweredPostings } from "./unanswered-postings";
import { useBookHold } from "./use-book-check";

interface Offered {
  waitsId: string | null;
  onOpen: (task: MoneyTask) => void;
}

const ENDED: Partial<Record<SettledMoney["state"], string>> = {
  taken_back: "Taken back",
  came_back: "Came back",
};

const LIST = "flex flex-col divide-y divide-border text-sm";

const ITEM =
  "flex flex-col items-start gap-3 py-3 sm:flex-row sm:justify-between";

const GiftLink = ({ contributionId }: { contributionId: string | null }) =>
  contributionId === null ? null : (
    <Link
      href={`/contributions/${contributionId}`}
      className="self-start underline underline-offset-4"
    >
      Open the gift in Contributions
    </Link>
  );

const RowButton = ({
  says,
  about,
  waitsId,
  onClick,
}: {
  says: string;
  about: string;
  waitsId: string | null;
  onClick: () => void;
}) => (
  <Button
    type="button"
    variant="outline"
    size="sm"
    disabled={waitsId !== null}
    focusableWhenDisabled
    aria-describedby={waitsId ?? undefined}
    onClick={onClick}
  >
    {says}
    <span className="sr-only">: {about}</span>
  </Button>
);

function NotAll({
  shown,
  count,
  which,
}: {
  shown: number;
  count: number;
  which: "first" | "newest";
}) {
  return count > shown ? (
    <p className="text-sm text-muted-foreground">
      These are the {which} {shown.toLocaleString("en-US")} of{" "}
      {count.toLocaleString("en-US")}.
    </p>
  ) : null;
}

function WaitingRow({
  money,
  offered,
}: {
  money: Waiting;
  offered: Offered | null;
}) {
  const dayName = useDayName();
  const { happenedOn, recordedOn, reason, inTheWay, confirm } = money;
  const name = `${waitingName(money)}: ${moneySize(money)}`;

  return (
    <li className={ITEM}>
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-medium wrap-anywhere">{name}</p>
        <p className="text-muted-foreground">
          It happened <Day on={happenedOn} />.
          {recordedOn === happenedOn ? null : (
            <>
              {" "}
              Asym recorded it <Day on={recordedOn} />.
            </>
          )}
        </p>
        <p className="wrap-anywhere">{whyItWaits(money, dayName)}</p>
        {reason === null ? null : (
          <p>
            {moneyRefusalWords(
              { reason, inTheWay, fundId: null, until: null },
              { dayName, nameOf: () => undefined },
            )}
          </p>
        )}
        <GiftLink {...money} />
      </div>
      {offered && reason === null ? (
        <RowButton
          says={confirm ? "Confirm" : "Decide"}
          about={`${name}, ${dayName(happenedOn)}`}
          waitsId={offered.waitsId}
          onClick={() =>
            offered.onOpen({ how: confirm ? "confirm" : "decide", money })
          }
        />
      ) : null}
    </li>
  );
}

function SettledRow({
  money,
  offered,
}: {
  money: SettledMoney;
  offered: Offered | null;
}) {
  const dayName = useDayName();
  const { account, entryDate, reason, state } = money;
  const name = `${settledName(money)}: ${moneySize(money)}`;
  const ended = ENDED[state];
  const hasToGo = whyItHasToGo(state);

  return (
    <li className={ITEM}>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 font-medium wrap-anywhere">{name}</p>
          {ended ? <Badge variant="outline">{ended}</Badge> : null}
        </div>
        <p className="wrap-anywhere text-muted-foreground">
          In your books on <Day on={entryDate} />
          {account ? `, in ${account.number} ${account.name}` : null}. Why:{" "}
          {reason}
        </p>
        {hasToGo ? <p>{hasToGo}</p> : null}
        <GiftLink {...money} />
      </div>
      {offered && canBeTakenBack(state) ? (
        <RowButton
          says="Take it back"
          about={`${name}, ${dayName(entryDate)}`}
          waitsId={offered.waitsId}
          onClick={() => offered.onOpen({ how: "takeBack", money })}
        />
      ) : null}
    </li>
  );
}

function Decisions({
  found: { decide, settled },
  headingId,
  offered,
}: {
  found: MoneyToSettle;
  headingId: string;
  offered: Offered | null;
}) {
  const settledId = useId();
  const waiting = waitingInWords(decide);

  return (
    <>
      {waiting ? <p className="text-sm">{waiting}</p> : null}
      {decide.count > 0 ? (
        <ul aria-labelledby={headingId} className={LIST}>
          {decide.rows.map((money) => (
            <WaitingRow key={money.moneyId} money={money} offered={offered} />
          ))}
        </ul>
      ) : (
        <p className="text-sm">Nothing waits for a decision now.</p>
      )}
      <NotAll {...decide} shown={decide.rows.length} which="first" />
      {settled.count > 0 ? (
        <details className="text-sm" open={settled.toTakeBack > 0}>
          <summary className="cursor-pointer font-medium">
            <span id={settledId}>{DECIDED_TITLE}</span>:{" "}
            {settled.count.toLocaleString("en-US")}
            {settled.toTakeBack > 0
              ? `, ${settled.toTakeBack.toLocaleString("en-US")} to take back`
              : null}
          </summary>
          <ul aria-labelledby={settledId} className={LIST}>
            {settled.rows.map((money) => (
              <SettledRow key={money.entryId} money={money} offered={offered} />
            ))}
          </ul>
          <NotAll {...settled} shown={settled.rows.length} which="newest" />
        </details>
      ) : null}
    </>
  );
}

function togetherByFund(disputes: readonly OpenDispute[]) {
  const together = new Map<string, MoneyOfFund>();

  for (const { funds } of disputes) {
    for (const fund of funds) {
      const amount = together.get(fund.fundId)?.amount ?? 0;
      together.set(fund.fundId, { ...fund, amount: amount + fund.amount });
    }
  }

  return [...together.values()];
}

function OpenDisputes({ open: { count, rows } }: Pick<MoneyToSettle, "open">) {
  const headingId = useId();
  const isWhole = count === rows.length;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="font-medium">
          {OPEN_TITLE}
        </h3>
        <p className="text-sm text-muted-foreground">
          Your payment processor holds this money until each dispute ends. Until
          then there’s nothing to decide here.
        </p>
      </div>
      <ul aria-labelledby={headingId} className={LIST}>
        {rows.map(
          ({
            giftDisputeId,
            contributionId,
            openedOn,
            funds,
            aboveTheGift,
          }) => (
            <li key={giftDisputeId} className="flex flex-col gap-1 py-3">
              <p className="font-medium">
                Opened <Day on={openedOn} />
              </p>
              {funds.length > 0 ? (
                <p className="wrap-anywhere tabular-nums">
                  {fundsInWords(funds)}
                </p>
              ) : null}
              {aboveTheGift > 0 ? (
                <p className="text-muted-foreground">
                  {aboveTheGiftInWords(aboveTheGift)}
                </p>
              ) : null}
              <GiftLink contributionId={contributionId} />
            </li>
          ),
        )}
      </ul>
      {isWhole && count > 1 ? (
        <p className="text-sm wrap-anywhere tabular-nums">
          Together by fund: {fundsInWords(togetherByFund(rows))}
        </p>
      ) : null}
      <NotAll count={count} shown={rows.length} which="first" />
    </section>
  );
}

const heldBackOf = ({ heldBack }: MoneyToSettle) =>
  heldBack.filter(({ amount }) => amount > 0);

const isEmpty = (found: MoneyToSettle) =>
  found.decide.count + found.open.count + found.settled.count === 0 &&
  heldBackOf(found).length === 0;

function WhoDecides({
  found,
  waitsId,
}: {
  found: MoneyToSettle;
  waitsId: string;
}) {
  const { canSettle, decide, settled } = found;

  if (decide.count + settled.count === 0) {
    return null;
  }

  return canSettle ? (
    <WaitsForCheck id={waitsId} />
  ) : (
    <p className="text-sm text-muted-foreground">
      Finance staff and administrators of this organization decide this.
    </p>
  );
}

function MoneyReview({
  chart,
  found,
  isError,
  onRetry,
}: {
  chart: AccountingChart;
  found: MoneyToSettle | null;
  isError: boolean;
  onRetry: () => void;
}) {
  const headingId = useId();
  const waitsId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [unanswered] = useState(unansweredPostings<MoneyToPost>);
  const [task, setTask] = useState<MoneyTask | null>(null);
  const [posted, setPosted] = useState<string | null>(null);
  const isHeld = useBookHold() !== null;

  const open = (next: MoneyTask) => {
    setPosted(null);
    setTask(next);
  };

  const close = (says: string | null) => {
    setPosted(says);
    setTask(null);
    focusSoon(heading);
  };

  const offered: Offered | null = found?.canSettle
    ? { waitsId: isHeld ? waitsId : null, onOpen: open }
    : null;

  const heldBack = found ? heldBackOf(found) : [];

  const lists: ReactNode =
    found && !task ? (
      <Decisions found={found} headingId={headingId} offered={offered} />
    ) : null;

  return (
    <>
      <section aria-labelledby={headingId} className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h3
            id={headingId}
            ref={heading}
            tabIndex={-1}
            className="font-medium outline-none"
          >
            {WAITING_TITLE}
          </h3>
          <p className="text-sm text-muted-foreground">
            Your payment processor took or added this money, and Asym can’t tell
            what it was. Your team says it, and your books keep the reason.
          </p>
          {found ? <WhoDecides found={found} waitsId={waitsId} /> : null}
        </div>
        {isError ? (
          <ReadingFailed
            title={
              found
                ? "This list may be old"
                : "The money that waits for a decision couldn’t load"
            }
            old={found !== null}
            onRetry={onRetry}
          />
        ) : null}
        {posted ? (
          <Alert role="status">
            <CircleCheck aria-hidden="true" />
            <AlertTitle>{posted}</AlertTitle>
          </Alert>
        ) : null}
        {task ? (
          <MoneySteps
            key={task.money.moneyId}
            task={task}
            chart={chart}
            heading={heading}
            unanswered={unanswered}
            onPosted={close}
            onCancel={() => close(null)}
          />
        ) : null}
        {lists}
      </section>
      {found && found.open.count > 0 ? (
        <OpenDisputes open={found.open} />
      ) : null}
      {heldBack.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          {heldBackInWords(heldBack)}
        </p>
      ) : null}
    </>
  );
}

export function MoneyToDecide({
  chart,
  canManage,
}: {
  chart: AccountingChart;
  canManage: boolean;
}) {
  const { legalEntityId } = chart;

  const { data, isError, refetch } = useQuery({
    queryKey: moneyToSettleQueryKey(legalEntityId),
    queryFn: ({ signal }) => loadMoneyToSettle(legalEntityId, signal),
    retry: false,
  });

  const found = data?.state === "found" ? data.found : null;

  if (!isError && (found === null || isEmpty(found))) {
    return null;
  }

  const review = found && !canManage ? { ...found, canSettle: false } : found;

  return (
    <MoneyReview
      key={`${legalEntityId}-${review?.canSettle ? "decide" : "read"}`}
      chart={chart}
      found={review}
      isError={isError}
      onRetry={() => runDetached(refetch())}
    />
  );
}
