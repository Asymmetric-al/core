"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { Button } from "@asym/ui/components/shadcn/button";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import { Day, Moment } from "../../_lib/moment";
import { runDetached } from "../../_lib/route-guards";
import { FIELD_ACCOUNTS_QUERY_KEY, isNoAccess } from "../field-accounts-api";
import { correctOpening, useEarlierGifts } from "./opening-corrections-api";

import type { OpeningCorrection } from "@asym/api/field-accounts/opening-corrections/answer";
import type { Correction } from "./opening-corrections-api";
import type { OpeningScope } from "./opening-shadow-api";

const CAUSES = {
  policy_changed:
    "The current assessment rules don’t allow this correction. Review the assessment rules for this legal entity before recording the gift.",
  overlap:
    "A share may have been counted twice. Compare the gift with the amount already counted.",
  missing_link:
    "A share has no field account. Link the fund or worker to a support assignment with an account in this currency. An unlinked share doesn’t hold the close. Once linked, review and record the amount due before closing.",
  coverage_gap:
    "The gift records disagree. Contact support with the gift link before recording a correction.",
  giving_review:
    "Giving hasn’t confirmed every change. Ask the Giving team to check the source entries.",
};

const GAPS = {
  gift_not_posted:
    "Ask the Giving team to check an earlier gift that hasn’t been recorded yet.",
  payment_open: "Confirm the outcome of an earlier payment.",
  reimbursement_paid:
    "Check an earlier reimbursement against the opening records.",
};

const KIND = {
  gift: "Gift",
  gift_reversal: "Reversal",
  gift_moved: "Change of fund",
  gift_correction: "Correction",
  gift_reinstated: "Reinstatement",
};

function decimal(value: string): value is Intl.StringNumericLiteral {
  return /^-?\d+(?:\.\d+)?$/u.test(value);
}

function amount(minor: string, currency: string, exponent: number) {
  const digits = minor.replace("-", "").padStart(exponent + 1, "0");

  const whole =
    exponent === 0
      ? digits
      : `${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;

  const value = minor.startsWith("-") ? `-${whole}` : whole;

  if (!decimal(value)) {
    throw new Error("Invalid gift amount");
  }

  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
    signDisplay: "always",
  }).format(value);
}

function Gift({
  item,
  currency,
  exponent,
  busy,
  record,
}: {
  item: OpeningCorrection;
  currency: string;
  exponent: number;
  busy: boolean;
  record: (digest: string) => void;
}) {
  const details = useId();
  const { capabilities } = useMC();

  const canOpen =
    capabilities.includes("admin.gifts.manage") &&
    capabilities.includes("contributions.view_detail");

  const { reviewedSha256 } = item;

  return (
    <li className="flex min-w-0 flex-col items-start gap-2 border-t py-3">
      <div id={details} className="max-w-full space-y-1 wrap-anywhere">
        <h3 className="font-medium">
          {canOpen ? (
            <Link
              href={`/contributions?gift=${encodeURIComponent(item.contributionId ?? item.giftId)}`}
              className="underline underline-offset-4"
            >
              Open the gift of <Day on={item.giftDay} />
            </Link>
          ) : (
            <>
              Gift of <Day on={item.giftDay} />
            </>
          )}
        </h3>
        {item.cause ? (
          <p>
            {CAUSES[item.cause]} No correction can be recorded for this gift
            yet.
          </p>
        ) : (
          <ul>
            {item.changes.map((line, index) => (
              <li key={`${line.kind}-${line.account}-${line.day}-${index}`}>
                {KIND[line.kind]} · <Day on={line.day} /> · {line.account}{" "}
                <strong className="tabular-nums">
                  {amount(line.amountMinor, currency, exponent)}
                </strong>
              </li>
            ))}
          </ul>
        )}
      </div>
      {reviewedSha256 ? (
        <Button
          variant="outline"
          aria-describedby={details}
          disabled={busy}
          onClick={() => record(reviewedSha256)}
        >
          Record correction
        </Button>
      ) : null}
    </li>
  );
}

function Review(scope: OpeningScope) {
  const heading = useId();
  const status = useRef<HTMLParagraphElement>(null);
  const [after, setAfter] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [retry, setRetry] = useState<Correction | null>(null);
  const [writing, setWriting] = useState(false);
  const [denied, setDenied] = useState(false);
  const client = useQueryClient();
  const { data, error, isFetching } = useEarlierGifts(scope, after);

  if (!data || denied || isNoAccess(error)) {
    return null;
  }

  const refresh = () =>
    client.invalidateQueries({ queryKey: FIELD_ACCOUNTS_QUERY_KEY });

  const save = async (command: Correction) => {
    if (writing) {
      return;
    }

    setWriting(true);
    setNotice("Recording correction…");
    status.current?.focus();

    try {
      await correctOpening(command);
      setRetry(null);
      await refresh();
      setNotice("Correction recorded. Earlier closes remain unchanged.");
    } catch (error_) {
      if (isUnknownOutcome(error_)) {
        setRetry(command);
        setNotice(
          "We couldn’t confirm the correction. Retrying the same request won’t count it twice.",
        );
      } else if (error_ instanceof Error && isNoAccess(error_)) {
        setDenied(true);
        await refresh();
      } else {
        setRetry(null);
        await refresh();
        setNotice(
          "The correction wasn’t recorded. Review the changes before trying again.",
        );
      }
    } finally {
      setWriting(false);
      status.current?.focus();
    }
  };

  const busy = writing || isFetching || retry !== null;

  return (
    <section
      aria-labelledby={heading}
      className="flex min-w-0 max-w-prose flex-col items-start gap-3 text-sm"
    >
      <h2 id={heading} className="text-base font-semibold">
        Earlier gifts
      </h2>
      <p>
        Check gifts from before <Day on={data.firstDay} /> ({data.timeZone}).
        Recording a correction changes the field accounts now. The original
        opening and earlier closes stay as they were. Record linked shares now,
        even if another share is waiting for a link. A share left out at the
        opening stays outside until a change of fund.
      </p>
      <p className="text-muted-foreground">
        Checked <Moment at={data.checkedAt} /> · {scope.currency.toUpperCase()}
      </p>
      <p tabIndex={-1} ref={status} role="status" className="empty:sr-only">
        {notice}
      </p>
      {retry ? (
        <Button disabled={writing} onClick={() => runDetached(save(retry))}>
          Try the same correction
        </Button>
      ) : null}
      {error ? (
        <p role="alert">
          Earlier gifts couldn’t be checked. Use Refresh to try again.
        </p>
      ) : (
        <>
          {data.gaps.map((gap) => (
            <p key={gap}>{GAPS[gap]} This needs separate review.</p>
          ))}
          {data.items.length ? (
            <ul className="w-full">
              {data.items.map((item) => (
                <Gift
                  key={item.giftId}
                  item={item}
                  currency={scope.currency}
                  exponent={data.exponent}
                  busy={busy}
                  record={(reviewedSha256) =>
                    runDetached(
                      save({
                        ...scope,
                        giftId: item.giftId,
                        reviewedSha256,
                        commandId: crypto.randomUUID(),
                      }),
                    )
                  }
                />
              ))}
            </ul>
          ) : (
            <p>No {after ? "more " : ""}earlier gifts need review.</p>
          )}
          {data.after ? (
            <Button
              variant="outline"
              focusableWhenDisabled
              disabled={busy}
              onClick={() => setAfter(data.after)}
            >
              Next gifts
            </Button>
          ) : null}
          {after ? (
            <Button
              variant="outline"
              focusableWhenDisabled
              disabled={busy}
              onClick={() => setAfter(null)}
            >
              Back to first gifts
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}

export function OpeningCorrections(scope: OpeningScope) {
  const { capabilities } = useMC();

  return capabilities.includes("field_accounts.correct_opening") ? (
    <Review key={`${scope.legalEntityId}:${scope.currency}`} {...scope} />
  ) : null;
}
