import { sameReceivingImpact } from "@asym/api/email/receiving/answers";
import type { ReceivingStatus } from "@asym/api/email/receiving/answers";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { AlertTriangle, Info } from "lucide-react";
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../../../../_lib/route-guards";

import { ReceivingAddress } from "./receiving-address";
import { ReceivingDialog } from "./receiving-dialog";
import { ReceivingDomains } from "./receiving-domains";
import { ReceivingKey } from "./receiving-key";
import { ReceivingProblem } from "./receiving-parts";
import {
  badgeOf,
  canSetUp,
  hasKey,
  isCheckDue,
  messages,
  noticesOf,
  questionOf,
  receivesForADomain,
  waitingCount,
  webhookUnconfirmed,
} from "./receiving-words";
import type {
  ReceivingAct,
  ReceivingAsk,
  ReceivingNotice,
} from "./receiving-words";
import type { Receiving } from "./use-receiving";

import { isNoAccess } from "@/features/mission-control/route-answer";
import { UnconfirmedWriteAlert } from "@/features/mission-control/unconfirmed-write-alert";

interface PartProps {
  status: ReceivingStatus;
  receiving: Receiving;
}

const READ_AGAIN = "Read receiving again";

const isCheck = (act: ReceivingAct) => act.kind === "check";

const isPause = (act: ReceivingAct) =>
  act.kind === "change" && (act.change === "pause" || act.change === "resume");

function When({ at }: { at: string }) {
  const { formatDateTime } = useLocaleFormat();

  return (
    <time dateTime={at}>
      {formatDateTime(at, { dateStyle: "medium", timeStyle: "short" })}
    </time>
  );
}

function ReadProblem({
  error,
  receiving,
}: {
  error: Error;
  receiving: Receiving;
}) {
  const isRefused = isNoAccess(error);

  return (
    <Alert variant="destructive">
      <AlertTriangle aria-hidden="true" className="size-4" />
      <AlertDescription>
        <p>
          {isRefused
            ? "Only administrators can see how mail comes in."
            : error.message}
        </p>
        {receiving.lastResult ? <p>{receiving.lastResult}</p> : null}
        {isRefused ? null : (
          <Button
            variant="outline"
            size="sm"
            onClick={() => runDetached(receiving.readAgain())}
          >
            {READ_AGAIN}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

function Notices({ notices }: { notices: ReceivingNotice[] }) {
  return notices.map(({ tone, title, text }) => (
    <Alert key={title} role={undefined} variant={tone}>
      {tone === "warning" ? (
        <AlertTriangle aria-hidden="true" className="size-4" />
      ) : (
        <Info aria-hidden="true" className="size-4" />
      )}
      <AlertDescription>
        <p className="font-medium wrap-anywhere">{title}</p>
        <p className="wrap-anywhere">{text}</p>
      </AlertDescription>
    </Alert>
  ));
}

function lastCheckOf({ account, address, domains }: ReceivingStatus) {
  let latest: string | null = null;

  for (const part of [account, address, domains]) {
    if (
      part &&
      (latest === null || Date.parse(part.checkedAt) > Date.parse(latest))
    ) {
      latest = part.checkedAt;
    }
  }

  return latest;
}

function CheckAgain({ status, receiving }: PartProps) {
  if (!canSetUp(status) || !hasKey(status)) {
    return null;
  }

  const isActing = receiving.isActing(isCheck);
  const lastCheck = lastCheckOf(status);
  const label = lastCheck === null ? "Check now" : "Check again";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          variant={isCheckDue(status) ? "default" : "outline"}
          focusableWhenDisabled
          disabled={receiving.isBusy}
          aria-busy={isActing}
          onClick={() =>
            receiving.run({ kind: "check", revision: status.revision })
          }
        >
          {isActing ? "Checking…" : label}
        </Button>
        {lastCheck === null ? null : (
          <p className="text-sm text-muted-foreground">
            Last check attempt <When at={lastCheck} />
          </p>
        )}
      </div>
      {webhookUnconfirmed(status) && status.address ? (
        <p className="text-sm text-muted-foreground">
          Last confirmed webhook result <When at={status.address.checkedAt} />.{" "}
          {status.address.outcome === "ready"
            ? "The webhook was ready."
            : "The webhook wasn’t ready."}
        </p>
      ) : null}
      <ReceivingProblem text={receiving.problemOf(isCheck)} />
    </div>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground">{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Facts({ status }: { status: ReceivingStatus }) {
  const {
    address,
    heldMessages,
    lastMessageAt,
    lastRefusedAt,
    lookupSince,
    waitingMessages,
  } = status;

  const isRefusing =
    lastRefusedAt !== null &&
    Date.parse(lastRefusedAt) > Date.parse(address?.checkedAt ?? "1970-01-01");

  const facts = [
    lastMessageAt === null && !receivesForADomain(status) ? null : (
      <Fact key="last" name="Last message">
        {lastMessageAt === null ? "None yet" : <When at={lastMessageAt} />}
      </Fact>
    ),
    waitingMessages === 0 ? null : (
      <Fact key="waiting" name="Waiting to be read">
        {waitingCount(waitingMessages)}
      </Fact>
    ),
    lookupSince === null ? null : (
      <Fact key="lookup" name="Missed mail awaiting lookup since">
        <When at={lookupSince} />
      </Fact>
    ),
    heldMessages === 0 ? null : (
      <Fact key="held" name="On hold">
        <p>{messages(heldMessages)}</p>
        <p className="text-muted-foreground">
          Addressed only to another organization in Asym.
        </p>
      </Fact>
    ),
    isRefusing ? (
      <Fact key="refused" name="Last refused call">
        <p>
          <When at={lastRefusedAt} />
        </p>
        <p className="text-muted-foreground">
          Its signature didn’t match. If you changed the signing secret at
          Resend, check again.
        </p>
      </Fact>
    ) : null,
  ].filter((fact) => fact !== null);

  return facts.length === 0 ? null : (
    <dl className="grid gap-3 text-sm sm:grid-cols-2">{facts}</dl>
  );
}

function Controls({
  status,
  receiving,
  onAsk,
}: PartProps & { onAsk: (ask: ReceivingAsk) => void }) {
  const { revision } = status;
  const isPaused = status.state === "paused";
  const isKeySaved = hasKey(status);

  if (!isPaused && !isKeySaved) {
    return null;
  }

  return (
    <div className="space-y-2 border-t pt-4">
      <div className="flex flex-wrap gap-2">
        {isKeySaved && (!isPaused || canSetUp(status)) ? (
          <Button
            variant="outline"
            size="sm"
            focusableWhenDisabled
            disabled={receiving.isBusy}
            onClick={() =>
              receiving.run({
                kind: "change",
                revision,
                change: isPaused ? "resume" : "pause",
              })
            }
          >
            {isPaused ? "Resume" : "Pause"}
          </Button>
        ) : null}
        {isKeySaved ? (
          <Button
            variant="outline"
            size="sm"
            disabled={receiving.isBusy}
            onClick={() => onAsk({ change: "stop_secrets" })}
          >
            Stop key now
          </Button>
        ) : null}
        <Button
          variant="outline"
          size="sm"
          disabled={receiving.isBusy}
          onClick={() => onAsk({ change: "remove" })}
        >
          Remove receiving
        </Button>
      </div>
      <ReceivingProblem text={receiving.problemOf(isPause)} />
    </div>
  );
}

function Loading() {
  return (
    <div>
      <span className="sr-only">Loading receiving mail…</span>
      <Skeleton className="h-24 rounded-lg" />
    </div>
  );
}

export function ReceivingSection({ receiving }: { receiving: Receiving }) {
  const { status, error, unconfirmed } = receiving;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const hasEnded = useRef(false);

  const [ask, setAsk] = useState<{
    action: ReceivingAsk;
    reviewed: ReceivingStatus;
  } | null>(null);

  const [isAsking, setAsking] = useState(false);
  const badge = status && badgeOf(status);
  const focusHeading = () => headingRef.current?.focus();

  if (ask && !status) {
    setAsk(null);
    setAsking(false);
  }

  const askFor = (asked: ReceivingAsk) => {
    if (!status) {
      return;
    }

    receiving.forget();
    hasEnded.current = false;
    setAsk({ action: asked, reviewed: status });
    setAsking(true);
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="text-lg">
            <h2 ref={headingRef} tabIndex={-1}>
              Receiving mail
            </h2>
          </CardTitle>
          {badge ? <Badge variant={badge.variant}>{badge.text}</Badge> : null}
        </div>
        <CardDescription>
          Let replies and new mail come in through your own Resend account.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <UnconfirmedWriteAlert
          title="This change isn’t confirmed"
          readLabel={READ_AGAIN}
          {...unconfirmed}
        />
        {error && !unconfirmed.write ? (
          <ReadProblem error={error} receiving={receiving} />
        ) : null}
        <div role="status" className="space-y-3 empty:sr-only">
          {status ? <Notices notices={noticesOf(status)} /> : null}
          {status || error ? null : <Loading />}
        </div>
        {status ? (
          <>
            <CheckAgain status={status} receiving={receiving} />
            <ReceivingKey
              status={status}
              receiving={receiving}
              onLeave={focusHeading}
            />
            {canSetUp(status) && status.signedAddress !== null ? (
              <>
                {webhookUnconfirmed(status) ? null : (
                  <ReceivingAddress
                    signedAddress={status.signedAddress}
                    address={status.address}
                  />
                )}
                <ReceivingDomains
                  status={status}
                  receiving={receiving}
                  onMove={(domain) => askFor({ change: "move_domain", domain })}
                />
              </>
            ) : null}
            <Facts status={status} />
            <Controls status={status} receiving={receiving} onAsk={askFor} />
            {ask ? (
              <ReceivingDialog
                question={questionOf(ask.action, status, ask.reviewed)}
                stale={
                  !sameReceivingImpact(ask.reviewed, status) ||
                  ask.reviewed.keyHint !== status.keyHint ||
                  ask.reviewed.waitingKeyHint !== status.waitingKeyHint ||
                  ask.reviewed.isOn !== status.isOn
                }
                isOpen={isAsking}
                receiving={receiving}
                onEnd={() => {
                  hasEnded.current = true;
                  setAsking(false);
                }}
                onCancel={() => {
                  receiving.forget();
                  setAsking(false);
                }}
                finalFocus={() =>
                  hasEnded.current ? headingRef.current : true
                }
              />
            ) : null}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
