import type {
  PostedChangesView,
  PostedGiftHistoryItem,
} from "@asym/api/admin/contribution-operations/types";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { formatCents } from "@asym/missionary/components/money-units";
import { useId } from "react";

const NAME_NOT_AVAILABLE = "Name not available";

const changeTitles = new Map<string, string>([
  ["amount_correction", "Amount changed"],
  ["fund_correction", "Fund changed"],
  ["designation_correction", "Designation changed"],
  ["anonymity_correction", "Donor visibility changed"],
  ["imported_void", "Imported gift voided"],
  ["refund_reversal", "Refund"],
  ["refund_reinstatement", "Refund returned"],
  ["dispute_reversal", "Payment dispute"],
  ["dispute_reinstatement", "Payment dispute returned"],
]);

const providerKinds = new Set([
  "refund_reversal",
  "refund_reinstatement",
  "dispute_reversal",
  "dispute_reinstatement",
]);

interface AmountChange {
  before: number;
  after: number;
}

function amountChanges(
  history: readonly PostedGiftHistoryItem[],
  originalAmountCents: number,
): Map<string, AmountChange> {
  const changes = new Map<string, AmountChange>();
  let balance = originalAmountCents;

  for (const item of [...history].reverse()) {
    const before = balance;
    balance += item.deltaCents ?? 0;
    changes.set(item.id, { before, after: balance });
  }

  return changes;
}

function signedCents(cents: number, currency: string): string {
  const amount = formatCents(cents, currency);

  return cents > 0 ? `+${amount}` : amount;
}

function changeDetail(
  item: PostedGiftHistoryItem,
  amount: AmountChange | undefined,
  currency: string,
): string | null {
  if (item.kind === "fund_correction") {
    return `${item.fromFund ?? NAME_NOT_AVAILABLE} → ${item.toFund ?? NAME_NOT_AVAILABLE}`;
  }

  if (item.kind === "designation_correction") {
    return item.designation ?? NAME_NOT_AVAILABLE;
  }

  if (item.kind === "anonymity_correction") {
    return item.anonymous ? "Anonymous" : "Named";
  }

  if (item.deltaCents === null || item.deltaCents === undefined) {
    return null;
  }

  return amount
    ? `${formatCents(amount.before, currency)} → ${formatCents(amount.after, currency)}`
    : signedCents(item.deltaCents, currency);
}

function ChangeHistoryItem({
  item,
  amount,
  currency,
  showAllocation,
}: {
  item: PostedGiftHistoryItem;
  amount: AmountChange | undefined;
  currency: string;
  showAllocation: boolean;
}) {
  const { formatDateTime } = useLocaleFormat();
  const detail = changeDetail(item, amount, currency);
  const lineNumber = showAllocation ? (item.lineNumber ?? null) : null;

  return (
    <li className="flex flex-col gap-2 rounded-md border p-3">
      <p className="font-medium">
        {changeTitles.get(item.kind) ?? "Other change"}
        {detail && <> · {detail}</>}
      </p>
      {lineNumber !== null && <p>Allocation {lineNumber}</p>}
      {item.reason && <p>{item.reason}</p>}
      <p className="text-muted-foreground">
        <time dateTime={item.at}>{formatDateTime(item.at)}</time>
        {" · "}
        {providerKinds.has(item.kind)
          ? "From the payment provider"
          : (item.author ?? NAME_NOT_AVAILABLE)}
      </p>
    </li>
  );
}

export function PostedGiftChangeHistory({ gift }: { gift: PostedChangesView }) {
  const heading = useId();
  const { history, historyTruncated, originalAmountCents } = gift;

  if (!history && !gift.corrected) {
    return null;
  }

  const hasRunningTotal =
    !historyTruncated &&
    originalAmountCents !== null &&
    originalAmountCents !== undefined;

  const amounts =
    history && hasRunningTotal
      ? amountChanges(history, originalAmountCents)
      : undefined;

  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3">
      <h4 id={heading} className="font-medium">
        Change history
      </h4>
      {!history && (
        <p>This gift was changed after posting. Finance can see the details.</p>
      )}
      {history?.length === 0 && <p>No changes since posting.</p>}
      {history && history.length > 0 && (
        <ul className="flex flex-col gap-3">
          {history.map((item) => (
            <ChangeHistoryItem
              key={item.id}
              item={item}
              amount={amounts?.get(item.id)}
              currency={gift.currency}
              showAllocation={gift.lines.length > 1}
            />
          ))}
        </ul>
      )}
      {history && historyTruncated && (
        <p className="text-muted-foreground">
          Showing the newest {history.length} changes.
        </p>
      )}
    </section>
  );
}
