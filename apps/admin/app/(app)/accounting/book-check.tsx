"use client";

import type {
  BookCheck,
  BookResult,
  CurrentBookResult,
} from "@asym/api/admin/accounting/book-check-answer";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import { Progress } from "@asym/ui/components/shadcn/progress";
import { AlertCircle, DatabaseBackup } from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { Findings } from "./book-check-findings";
import { CheckResult, EarlierChecks, MissingBefore } from "./book-check-result";
import {
  FOUND_WRONG,
  LOOKED,
  NOTICE,
  REENTER,
  WAITS,
  WHO_CAN,
  enterOnce,
  entriesInWords,
  wereMissing,
} from "./book-check-words";
import { TickBox, focusSoon } from "./books-form";
import { ChangeForm } from "./change-form";
import { ReadingFailed } from "./reading-failed";
import { SECTIONS } from "./section-ids";
import {
  useBookCheck,
  useBookHold,
  useCheckConfirmation,
  useCheckRun,
} from "./use-book-check";

import type { BookCheckAsked } from "./book-check-api";
import type { Sending } from "./use-change";

export function WaitsForCheck({
  id,
  says = WAITS,
}: {
  id: string;
  says?: string;
}) {
  return useBookHold() ? (
    <p id={id} className="text-sm text-muted-foreground">
      {says}
    </p>
  ) : null;
}

function Confirm({
  check,
  result,
  sending,
  onCancel,
  children,
}: {
  check: BookCheck;
  result: CurrentBookResult;
  sending: Sending<BookCheckAsked>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const [looked, setLooked] = useState(false);
  const [settled, setSettled] = useState(false);
  const missing = result.findingsTotal > 0;
  const hasMonths = result.months.length > 0;
  const lookedId = `${id}-looked`;
  const settledId = `${id}-settled`;

  return (
    <ChangeForm
      id={id}
      title="Confirm this check?"
      description="After this, posting works again. Your confirmation is kept with what you see here."
      reasonLabel={
        missing
          ? "What will you do about what is missing?"
          : "What did you check?"
      }
      reasonDescription="Your team and your accountant will see this. Don’t name a donor or a missionary here."
      submitLabel="Confirm the check"
      sending={sending}
      problems={[
        {
          id: lookedId,
          message:
            hasMonths && !looked
              ? "Confirm that you looked at the months."
              : undefined,
        },
        {
          id: settledId,
          message:
            missing && !settled
              ? "Confirm what your team will do about what is missing."
              : undefined,
        },
      ]}
      changeOf={(reason): BookCheckAsked => ({
        legalEntityId: check.legalEntityId,
        expectedSequence: check.progress?.sequence ?? 0,
        resultSha256: result.resultSha256,
        lookedAtMonths: hasMonths && looked,
        settled: missing && settled,
        reason,
      })}
      onCancel={onCancel}
      renderFields={(problemOf) => (
        <>
          {hasMonths ? (
            <TickBox
              id={lookedId}
              checked={looked}
              onChange={setLooked}
              problem={problemOf(lookedId)}
            >
              {LOOKED}
            </TickBox>
          ) : null}
          {missing ? (
            <TickBox
              id={settledId}
              checked={settled}
              onChange={setSettled}
              problem={problemOf(settledId)}
            >
              {REENTER}
            </TickBox>
          ) : null}
        </>
      )}
    >
      {children}
    </ChangeForm>
  );
}

function Failed({ check }: { check: BookCheck }) {
  const [last] = check.earlier;

  return check.hold === "restore_check_failed" &&
    !check.result?.canPass &&
    last ? (
    <div className="flex flex-col gap-3">
      <Alert variant="destructive" role="note">
        <AlertCircle aria-hidden="true" />
        <AlertTitle>The last check found something wrong</AlertTitle>
        <AlertDescription>
          Something about these books or their protection isn’t right. Nobody
          can accept that here. Send the list below to the operator of Asym, who
          has to restore the books again or find the cause. Then check the books
          again.
        </AlertDescription>
      </Alert>
      <Findings
        title="Send this list to the operator of Asym"
        findings={last.findings}
        total={last.findingsTotal}
      />
    </div>
  ) : null;
}

function startLabel({ hold, progress, result }: BookCheck) {
  if (result) {
    return "Finish the check";
  }

  if (progress && progress.checked > 0) {
    return "Continue the check";
  }

  return hold === "restore_check_failed"
    ? "Check the books again"
    : "Check the books";
}

interface Counted {
  checked: number;
  entries: number;
}

const countedOf = (
  { progress }: BookCheck,
  { running, checked }: ReturnType<typeof useCheckRun>,
): Counted | null =>
  running && progress
    ? { checked: checked ?? progress.checked, entries: progress.entries }
    : null;

function endInWords({ hold, result }: BookCheck, found: BookResult | null) {
  if (found === null) {
    return "";
  }

  if (!result?.canPass) {
    return hold === "restore_check_failed"
      ? "The check found something wrong."
      : "";
  }

  if (result.findingsTotal > 0) {
    return "Every entry is checked. Something is missing: see the list below.";
  }

  return result.months.length > 0
    ? "Every entry is checked. Look at the months below."
    : "Every entry is checked.";
}

function CheckStatus({
  counted,
  end,
}: {
  counted: Counted | null;
  end: string;
}) {
  return (
    <div className={counted ? "flex flex-col gap-2 text-sm" : "contents"}>
      <p role="status" className={counted ? "tabular-nums" : "sr-only"}>
        {counted
          ? `${counted.checked.toLocaleString("en-US")} of ${entriesInWords(counted.entries)} checked`
          : end}
      </p>
      {counted ? (
        <>
          <Progress
            aria-label="Entries checked"
            value={
              counted.entries === 0
                ? 100
                : Math.min(100, (counted.checked / counted.entries) * 100)
            }
          />
          <p className="text-muted-foreground">
            Keep this page open. If you leave, you can continue later.
          </p>
        </>
      ) : null}
    </div>
  );
}

function Checking({
  check,
  heading,
}: {
  check: BookCheck;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const run = useCheckRun();
  const [asking, setAsking] = useState(false);
  const [answered, setAnswered] = useState<number | null>(null);

  const change = useCheckConfirmation(check, heading, (answer) => {
    if (answer) {
      setAsking(false);
      setAnswered(answer.sequence);
    }
  });

  const { hold, mayCheck, progress, result } = check;
  const isStored = change.sending.stored !== null;
  const settle = useEffectEvent(() => change.sending.onStored(true));

  useEffect(() => {
    if (hold === null && isStored) {
      settle();
    }
  }, [hold, isStored]);

  const told = (
    <>
      <CheckStatus
        counted={countedOf(check, run)}
        end={endInWords(check, run.found)}
      />
      {change.saved}
    </>
  );

  if (hold === null) {
    return (
      <>
        {told}
        {change.problem}
      </>
    );
  }

  if (!mayCheck) {
    return <p className="text-sm text-muted-foreground">{WHO_CAN}</p>;
  }

  const unseen = answered !== null && progress?.sequence === answered - 1;
  const ready = result?.canPass && !run.running && !unseen ? result : null;

  const cancel = () => {
    setAsking(false);
    change.reset();
    heading.current?.focus();
  };

  return (
    <>
      {told}
      {run.problem === null || run.running ? null : (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>The check stopped</AlertTitle>
          <AlertDescription>{run.problem}</AlertDescription>
        </Alert>
      )}
      {result && !run.running ? <CheckResult result={result} current /> : null}
      {ready && asking ? (
        <Confirm
          key={ready.resultSha256}
          check={check}
          result={ready}
          sending={change.sending}
          onCancel={cancel}
        >
          {change.problem}
        </Confirm>
      ) : (
        change.problem
      )}
      {ready && !asking ? (
        <Button
          className="self-start"
          onClick={() => {
            change.reset();
            setAsking(true);
          }}
        >
          Confirm this check
        </Button>
      ) : null}
      {ready || unseen ? null : (
        <Button
          className="self-start"
          disabled={run.running}
          focusableWhenDisabled
          onClick={() =>
            run.start(() => {
              focusSoon(heading, { onlyIfLost: true });
            })
          }
        >
          {run.running ? "Checking…" : startLabel(check)}
        </Button>
      )}
    </>
  );
}

function Notice({
  held,
  says = held ? NOTICE : "These books were checked and confirmed.",
  children,
}: {
  held: boolean;
  says?: string;
  children?: ReactNode;
}) {
  return (
    <Alert variant={held ? "warning" : "default"} role="note">
      <DatabaseBackup aria-hidden="true" />
      <AlertTitle>
        {held ? "Nothing can be posted yet" : "Posting works again"}
      </AlertTitle>
      <AlertDescription>
        <p>{says}</p>
        {children}
      </AlertDescription>
    </Alert>
  );
}

function WasMissing({ check }: { check: BookCheck }) {
  const [last] = check.earlier;

  if (check.hold !== null || last?.ended !== "passed") {
    return null;
  }

  const { findings, findingsTotal, settledBefore } = last;

  return findingsTotal + settledBefore > 0 ? (
    <div className="flex flex-col gap-1 text-sm">
      {findingsTotal > 0 ? (
        <>
          <Findings
            title={wereMissing(findingsTotal)}
            findings={findings}
            total={findingsTotal}
          />
          <p>{enterOnce(findingsTotal)}</p>
        </>
      ) : null}
      <MissingBefore count={settledBefore} />
    </div>
  ) : null;
}

const UNREAD = "Whether these books need a check couldn’t be read";

export function BookCheckSection() {
  const headingId = SECTIONS.bookCheck;
  const heading = useRef<HTMLHeadingElement>(null);
  const { check, failed, retry } = useBookCheck();
  const [holds, setHolds] = useState({ now: false, count: 0 });

  if (check && check.state !== "native") {
    return null;
  }

  const held = Boolean(check?.hold);

  if (held !== holds.now) {
    setHolds({ now: held, count: holds.count + (held ? 1 : 0) });
  }

  const shown = held || holds.count > 0;

  const problem = failed ? (
    <ReadingFailed
      title={shown ? "This check may be old" : UNREAD}
      old={check !== null}
      onRetry={retry}
    />
  ) : null;

  if (!check || !shown) {
    return problem;
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <h2
        id={headingId}
        ref={heading}
        tabIndex={-1}
        className="text-lg font-semibold tracking-tight outline-none"
      >
        {held ? "Check these books" : "These books are checked"}
      </h2>
      {problem}
      <Notice held={held} />
      <WasMissing check={check} />
      <Failed check={check} />
      <Checking key={holds.count} check={check} heading={heading} />
      {held ? <EarlierChecks checks={check.earlier} /> : null}
    </section>
  );
}

export function EarlierBookChecks() {
  const { check } = useBookCheck();

  return check && check.hold === null ? (
    <EarlierChecks checks={check.earlier} />
  ) : null;
}

export function ReportsHeldNotice() {
  const hold = useBookHold();
  const { check, failed, retry } = useBookCheck();

  if (failed && !check) {
    return <ReadingFailed title={UNREAD} onRetry={retry} />;
  }

  return hold ? (
    <Notice
      held
      says={hold === "restore_check_failed" ? FOUND_WRONG : undefined}
    >
      <ButtonLink
        variant="outline"
        size="sm"
        render={<Link href="/accounting" />}
      >
        Go to the check
      </ButtonLink>
    </Notice>
  ) : null;
}
