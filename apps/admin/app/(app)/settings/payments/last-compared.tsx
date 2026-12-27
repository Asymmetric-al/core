import type { PaymentLegalEntity } from "@asym/api/admin/payment-accounts/answer";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { AlertTriangle } from "lucide-react";
import type { ReactNode } from "react";

const STALE_AFTER_MS = 3 * 24 * 60 * 60 * 1000;

const comparedTimeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export function LastCompared({
  binding,
  readAt,
}: {
  binding: NonNullable<PaymentLegalEntity["currentBinding"]>;
  readAt: number;
}) {
  const comparedAt = binding.payments_compared_at;

  if (comparedAt === undefined || binding.status === "disconnected") {
    return null;
  }

  const compares = binding.comparable !== false;

  const stale =
    compares &&
    readAt - Date.parse(comparedAt ?? binding.created_at) > STALE_AFTER_MS;

  let value: ReactNode = "Not compared yet";

  if (!compares) {
    value =
      "Not compared automatically: this Stripe account has more than one connection.";
  } else if (comparedAt !== null) {
    value = (
      <time dateTime={comparedAt}>
        {comparedTimeFormat.format(new Date(comparedAt))}
      </time>
    );
  }

  return (
    <>
      <dl className="text-sm">
        <dt className="text-muted-foreground">Last compared with Stripe</dt>
        <dd>{value}</dd>
      </dl>
      {stale ? (
        <Alert variant="warning">
          <AlertTriangle aria-hidden="true" className="size-4" />
          <AlertDescription>
            Payments on this account haven’t been compared with Stripe recently.
            Missing or mismatched payments may not be flagged.
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}
