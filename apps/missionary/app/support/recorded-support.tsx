import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { Separator } from "@asym/ui/components/shadcn/separator";
import { useId } from "react";

import type {
  OwnSupportAccount,
  SupportActivity,
} from "@asym/api/field-accounts/own-answer";

type Published = Extract<OwnSupportAccount, { status: "published" }>;

const labels: Record<SupportActivity["kind"], string> = {
  gift: "Gift",
  gift_reversal: "Gift reversal",
  gift_reinstated: "Gift reinstated",
  gift_moved: "Gift moved",
  gift_correction: "Correction",
};

const details: Record<SupportActivity["kind"], string> = {
  gift: "Recorded. This is the original gift, before any later changes.",
  gift_reversal:
    "Reversed. The original gift stays on record. This line shows the amount reversed.",
  gift_reinstated: "Recorded. This amount was restored after a reversal.",
  gift_correction:
    "Corrected. This line shows the change to the original amount.",
  gift_moved:
    "Corrected. The sign shows whether this amount moved into or out of this account.",
};

function decimal(value: string): value is `${number}` {
  return /^-?\d+(?:\.\d+)?$/u.test(value);
}

function formatMinor(
  amountMinor: string,
  exponent: number,
  money: Intl.NumberFormat,
) {
  const sign = amountMinor.startsWith("-") ? "-" : "";
  const digits = amountMinor.slice(sign.length).padStart(exponent + 1, "0");

  const value =
    exponent === 0
      ? amountMinor
      : `${sign}${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;

  if (!decimal(value)) {
    throw new Error("Invalid recorded amount");
  }

  return money.format(value);
}

function namedEntries(activity: SupportActivity[]) {
  const seen = new Map<string, number>();

  return activity.map((entry) => {
    const token = JSON.stringify(entry);
    const position = seen.get(token) ?? 0;
    seen.set(token, position + 1);

    return { entry, key: `${token}/${position}` };
  });
}

export function RecordedSupport({
  account,
  observedAt,
}: {
  account: Published;
  observedAt: string;
}) {
  const { formatDateTime, formatDate, hydrated } = useLocaleFormat();
  const { balance, currency, activity, exponent } = account;
  const heading = useId();
  const locale = hydrated ? undefined : "en-US";

  const money = new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    currencyDisplay: "code",
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  });

  const amount = (minor: string) => formatMinor(minor, exponent, money);

  return (
    <div className="flex min-w-0 flex-col gap-4 pt-2">
      {balance ? (
        <div className="flex flex-col gap-1">
          <h3 className="font-medium">Support balance</h3>
          <p className="text-2xl font-semibold tabular-nums">
            <bdi>{amount(balance.amountMinor)}</bdi>
          </p>
          {balance.amountMinor.startsWith("-") ? (
            <p className="font-medium">Below zero</p>
          ) : null}
          <p dir="auto" className="text-muted-foreground">
            As of{" "}
            <time dateTime={observedAt}>
              {formatDateTime(observedAt, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </time>
          </p>
          <p dir="auto">
            Support your organization manages for your ministry. It isn’t a bank
            balance or pay.
          </p>
          {balance.pendingCount === "0" ? null : (
            <p dir="auto" className="font-medium">
              {balance.pendingCount === "1"
                ? "1 gift is"
                : `${new Intl.NumberFormat(locale).format(BigInt(balance.pendingCount))} gifts are`}{" "}
              still being checked, so this balance may change.
            </p>
          )}
        </div>
      ) : null}
      {balance === null ? (
        <p dir="auto">
          The support balance couldn’t be read. Check again later or ask your
          finance team.
        </p>
      ) : null}
      {balance === undefined ? null : <Separator />}
      <div className="min-w-0">
        <h3 id={heading} className="font-medium">
          Recent activity
        </h3>
        {activity.length === 0 ? (
          <p dir="auto" className="mt-1 text-muted-foreground">
            No activity recorded yet.
          </p>
        ) : (
          <ul aria-labelledby={heading} className="divide-y">
            {namedEntries(activity).map(({ key, entry }) => (
              <li
                key={key}
                className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-3 last:pb-0"
              >
                <div className="min-w-0">
                  <p className="font-medium">
                    {entry.kind === "gift_moved" &&
                    entry.amountMinor.startsWith("-")
                      ? "Moved to another purpose"
                      : labels[entry.kind]}
                  </p>
                  <p>
                    <bdi>{entry.supporter ?? "Private supporter"}</bdi>
                  </p>
                  <time
                    dir="auto"
                    dateTime={entry.occurredOn}
                    className="text-muted-foreground"
                  >
                    {formatDate(entry.occurredOn, {
                      dateStyle: "medium",
                      timeZone: "UTC",
                    })}
                  </time>
                </div>
                <bdi className="min-w-0 font-medium tabular-nums">
                  {amount(entry.amountMinor)}
                </bdi>
                <details className="w-full">
                  <summary
                    className="w-fit cursor-pointer rounded-sm py-1 font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    aria-label={`View details for ${labels[entry.kind]} on ${formatDate(entry.occurredOn, { dateStyle: "medium", timeZone: "UTC" })}`}
                  >
                    View details
                  </summary>
                  <p
                    dir="auto"
                    className="mt-1 max-w-prose text-muted-foreground"
                  >
                    {details[entry.kind]}
                  </p>
                </details>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
