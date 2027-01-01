"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { AlertCircle, Info } from "lucide-react";
import { useId, useRef } from "react";
import type { ReactNode } from "react";

import { Day, Moment } from "../../_lib/moment";
import { runDetached } from "../../_lib/route-guards";
import { ReadProblem } from "../read-problem";
import { useShowMore } from "../show-more";
import {
  REASONS,
  REASON_ORDER,
  accountsInWords,
  besideGiving,
  countOf,
  differenceInWords,
  failureInWords,
  lateInWords,
  linesOf,
  money,
  totalsInWords,
} from "./comparison-words";

import type { LeftOut, Result, Shadow } from "./comparison-words";
import type { useOpeningShadow } from "./opening-shadow-api";

type Figure = readonly [term: string, value: ReactNode];

function Group({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-labelledby={id}
      className="flex w-full flex-col items-start gap-2 text-sm"
    >
      <h4 id={id} className="font-medium">
        {title}
      </h4>
      {children}
    </div>
  );
}

function Figures({ figures }: { figures: readonly Figure[] }) {
  return (
    <dl className="grid w-full gap-x-8 gap-y-3 sm:grid-cols-2">
      {figures.map(([term, value]) => (
        <div key={term} className="flex flex-col gap-0.5">
          <dt className="text-muted-foreground">{term}</dt>
          <dd className="tabular-nums wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Matches() {
  const titleId = useId();

  return (
    <Alert role="note" variant="info" aria-labelledby={titleId}>
      <Info aria-hidden="true" />
      <AlertTitle id={titleId}>The figures match</AlertTitle>
      <AlertDescription>
        <p>
          Asym worked through every posted gift since the first day with the
          rules that Field Accounts will use. Every field account agrees with
          Giving.
        </p>
        <p>This starts nothing. Starting Field Accounts is a separate step.</p>
      </AlertDescription>
    </Alert>
  );
}

function Differs({ result }: { result: Result }) {
  const titleId = useId();
  const { causes } = result;
  const giftsNeedWork = causes.includes("gift_failed");
  const hasFault = causes.some((cause) => cause !== "gift_failed");

  return (
    <Alert role="note" variant="destructive" aria-labelledby={titleId}>
      <AlertCircle aria-hidden="true" />
      <AlertTitle id={titleId}>The figures differ</AlertTitle>
      <AlertDescription>
        <ul aria-label="What differs" className="list-disc ps-4">
          {causes.map((cause) => (
            <li key={cause}>{differenceInWords(cause, result.gifts)}</li>
          ))}
        </ul>
        <p>
          Field Accounts can’t start on this result, and a difference can’t be
          accepted here.
        </p>
        {giftsNeedWork ? (
          <p>
            Staff who correct gifts can open the ones listed below in
            Contributions. If a gift looks right there, contact support. Then
            compare again.
          </p>
        ) : null}
        {hasFault ? (
          <p>
            {giftsNeedWork ? "The other differences point" : "This points"} to a
            fault in Asym, not in your records. Contact support and give them
            the result fingerprint under Versions.
          </p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function NotLive() {
  const titleId = useId();

  return (
    <Alert role="note" variant="warning" aria-labelledby={titleId}>
      <AlertCircle aria-hidden="true" />
      <AlertTitle id={titleId}>Not a live result</AlertTitle>
      <AlertDescription>
        This environment isn’t marked as live, so the result proves nothing for
        the real start.
      </AlertDescription>
    </Alert>
  );
}

function Reach({
  shadow,
  result,
  currency,
}: {
  shadow: Shadow;
  result: Result;
  currency: string;
}) {
  const id = useId();
  const { coverage, gifts, late, comparedAt } = result;
  const { throughDate, timeZone } = shadow.opening;

  return (
    <Group id={id} title="What was compared">
      <Figures
        figures={[
          [
            "First day",
            <>
              <Day on={throughDate} /> ({timeZone})
            </>,
          ],
          ["Compared at", <Moment key="at" at={comparedAt} />],
          [
            "Since the first day",
            `${countOf(gifts.compared, "posted gift", "posted gifts")} with ${linesOf(coverage.linesSince)}`,
          ],
          [
            "Before the first day",
            `${linesOf(coverage.linesBefore)}. They count for nothing here.`,
          ],
        ]}
      />
      <p className="max-w-prose">
        A gift that isn’t posted yet isn’t in this comparison.
      </p>
      {late.gifts > 0 ? (
        <p className="max-w-prose">{lateInWords(late, currency)}</p>
      ) : null}
    </Group>
  );
}

function Totals({
  control,
  currency,
}: {
  control: Result["control"];
  currency: string;
}) {
  const id = useId();

  const figures: readonly Figure[] = [
    [
      "All posted gifts since the first day",
      money(control.giftsMinor, currency),
    ],
    ["Counted for field accounts", money(control.countedMinor, currency)],
    ["Left out, each with a reason", money(control.leftOutMinor, currency)],
    ["Couldn’t be placed", money(control.failedMinor, currency)],
  ];

  return (
    <Group id={id} title={`Totals in ${currency.toUpperCase()}`}>
      <dl className="flex w-full max-w-md flex-col divide-y divide-border">
        {figures.map(([term, value]) => (
          <div
            key={term}
            className="flex flex-wrap justify-between gap-x-4 py-2"
          >
            <dt>{term}</dt>
            <dd className="tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <p>{totalsInWords(control, currency)}</p>
    </Group>
  );
}

function NotPlaced({ result, currency }: { result: Result; currency: string }) {
  const id = useId();
  const { failed, gifts } = result;

  return failed.length === 0 ? null : (
    <Group id={id} title="Gifts that couldn’t be placed">
      <p className="max-w-prose text-muted-foreground">
        Field Accounts would set these gifts apart too.
        {gifts.failed > failed.length
          ? ` These are the first ${failed.length} of ${gifts.failed.toLocaleString("en-US")}.`
          : null}
      </p>
      <ItemGroup aria-labelledby={id} className="w-full gap-2">
        {failed.map(
          ({ giftId, contributionId, code, giftDate, amountMinor }) => {
            const title = (
              <span>
                Gift of <Day on={giftDate} />
              </span>
            );

            return (
              <Item key={giftId} variant="outline" size="sm">
                <ItemContent>
                  <ItemTitle>
                    {contributionId ? (
                      <Link
                        href={`/contributions/${contributionId}`}
                        className="underline underline-offset-4"
                      >
                        {title}
                      </Link>
                    ) : (
                      title
                    )}
                    <span className="tabular-nums">
                      {money(amountMinor, currency)}
                    </span>
                  </ItemTitle>
                  <p>{failureInWords(code)}</p>
                  {contributionId ? null : (
                    <p className="text-muted-foreground wrap-anywhere">
                      It has no page in Contributions. Gift ID: {giftId}
                    </p>
                  )}
                </ItemContent>
              </Item>
            );
          },
        )}
      </ItemGroup>
    </Group>
  );
}

function Accounts({
  query,
  result,
  currency,
}: {
  query: ReturnType<typeof useOpeningShadow>;
  result: Result;
  currency: string;
}) {
  const id = useId();
  const items = useRef<HTMLDivElement>(null);

  const accounts = (query.data?.pages ?? []).flatMap(({ shadow }) =>
    shadow?.result?.resultSha256 === result.resultSha256
      ? shadow.result.accounts
      : [],
  );

  const showMore = useShowMore(items, accounts.length, async () => {
    const { data, isSuccess } = await query.fetchNextPage({
      cancelRefetch: false,
    });

    const newest = data?.pages.at(-1)?.shadow?.result;

    if (isSuccess && newest?.resultSha256 !== result.resultSha256) {
      await query.refetch();

      return false;
    }

    return isSuccess;
  });

  return (
    <Group id={id} title="Field accounts">
      <p>{accountsInWords(result)}</p>
      <ItemGroup ref={items} aria-labelledby={id} className="w-full gap-2">
        {accounts.map((account) => (
          <Item key={account.id} variant="outline" size="sm" tabIndex={-1}>
            <ItemContent>
              <ItemTitle>
                <span className="wrap-anywhere">{account.name}</span>
              </ItemTitle>
              <p className="tabular-nums">
                Opens at {money(account.openingMinor, currency)}. Gifts since
                the first day: {money(account.countedMinor, currency)}.
              </p>
              <p className="tabular-nums">{besideGiving(account, currency)}</p>
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
      {query.isFetchNextPageError ? (
        <ReadProblem
          title="The next ones couldn’t load"
          description="Check your connection, then show more again."
        />
      ) : null}
      {query.hasNextPage ? (
        <Button
          variant="outline"
          size="sm"
          disabled={query.isFetching}
          focusableWhenDisabled
          aria-describedby={id}
          onClick={() => runDetached(showMore())}
        >
          Show more
        </Button>
      ) : null}
    </Group>
  );
}

function LeftOutFor({
  leftOut,
  currency,
}: {
  leftOut: LeftOut;
  currency: string;
}) {
  const { reason, lines, amountMinor, fundCount, workerFundCount, funds } =
    leftOut;

  const more = fundCount - funds.length;

  return (
    <Item variant="outline" size="sm">
      <ItemContent>
        <ItemTitle>{REASONS[reason]}</ItemTitle>
        <p className="tabular-nums">
          {money(amountMinor, currency)}, {linesOf(lines)}
        </p>
        {reason === "worker_not_linked" ? (
          <p>
            Link them in{" "}
            <Link
              href="/field-accounts"
              className="underline underline-offset-4"
            >
              Field Accounts
            </Link>{" "}
            if these gifts should count.
          </p>
        ) : null}
        {funds.length > 0 ? (
          <ul className="list-disc ps-4 text-muted-foreground">
            {funds.map((fund) => (
              <li key={fund.id} className="tabular-nums wrap-anywhere">
                {fund.name}: {money(fund.amountMinor, currency)},{" "}
                {linesOf(fund.lines)}
              </li>
            ))}
          </ul>
        ) : null}
        {more > 0 ? (
          <p className="text-muted-foreground">
            And {countOf(more, "more fund.", "more funds.")}
          </p>
        ) : null}
        {workerFundCount > 0 ? (
          <p className="text-muted-foreground">
            {countOf(
              workerFundCount,
              "fund of a worker. Its name can be protected, so it isn’t shown here.",
              "funds of workers. Their names can be protected, so they aren’t shown here.",
            )}
          </p>
        ) : null}
      </ItemContent>
    </Item>
  );
}

function NotCounted({
  leftOut,
  currency,
}: {
  leftOut: Result["leftOut"];
  currency: string;
}) {
  const id = useId();

  return (
    <Group id={id} title="Left out, by reason">
      {leftOut.length === 0 ? (
        <p>Nothing was left out.</p>
      ) : (
        <ItemGroup aria-labelledby={id} className="w-full gap-2">
          {REASON_ORDER.flatMap((reason) =>
            leftOut
              .filter((one) => one.reason === reason)
              .map((one) => (
                <LeftOutFor key={reason} leftOut={one} currency={currency} />
              )),
          )}
        </ItemGroup>
      )}
    </Group>
  );
}

const isLive = ({ pins }: Result) => pins.environment === "production";

const fingerprint = (sha256: string) => (
  <span className="font-mono text-xs break-all">{sha256}</span>
);

function Versions({ shadow, result }: { shadow: Shadow; result: Result }) {
  const { links, rulesSha256 } = result.pins;

  return (
    <details className="w-full text-sm">
      <summary className="cursor-pointer font-medium">Versions</summary>
      <div className="pt-3">
        <Figures
          figures={[
            ["Prepared opening", `Version ${shadow.opening.version}`],
            ["Comparison", `Version ${shadow.version}`],
            ["Links of funds and workers", links.toLocaleString("en-US")],
            ["Environment", isLive(result) ? "Live" : "Not marked as live"],
            ["Counting rules", fingerprint(rulesSha256)],
            ["Result fingerprint", fingerprint(result.resultSha256)],
          ]}
        />
      </div>
    </details>
  );
}

export function ComparisonResult({
  query,
  shadow,
  result,
  currency,
}: {
  query: ReturnType<typeof useOpeningShadow>;
  shadow: Shadow;
  result: Result;
  currency: string;
}) {
  return (
    <div className="flex w-full max-w-3xl flex-col items-start gap-6">
      {result.outcome === "matches" ? <Matches /> : <Differs result={result} />}
      {isLive(result) ? null : <NotLive />}
      <Reach shadow={shadow} result={result} currency={currency} />
      <Totals control={result.control} currency={currency} />
      <NotPlaced result={result} currency={currency} />
      <Accounts query={query} result={result} currency={currency} />
      <NotCounted leftOut={result.leftOut} currency={currency} />
      <Versions shadow={shadow} result={result} />
    </div>
  );
}
