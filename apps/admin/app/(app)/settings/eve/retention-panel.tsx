"use client";

import {
  eveRetentionAnswerSchema,
  eveRetentionClearAnswerSchema,
  eveRetentionExpiryAnswerSchema,
  eveRetentionIncompleteRunAnswerSchema,
  incompleteRunMessage,
} from "@asym/api/eve/retention/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveRestore, Clock3, DatabaseZap, ShieldCheck } from "lucide-react";

import { EveSectionEmpty, formatStatusLabel } from "./section-states";

import {
  isIncompleteWrite,
  readRoute,
  unreadAnswer,
  writeRoute,
} from "@/features/mission-control/route-answer";
import { UnconfirmedWriteAlert } from "@/features/mission-control/unconfirmed-write-alert";
import { useRereadAfterUnknown } from "@/features/mission-control/use-reread-after-unknown";

const UNFINISHED_RUN = "Retention run did not finish";

const QUERY_KEY = ["admin", "eve", "retention"] as const;
const RETENTION_ROUTE = "/api/admin/eve/retention";

function loadRetention() {
  return readRoute(
    () =>
      ownApiFetch(RETENTION_ROUTE, {
        credentials: "same-origin",
        headers: { accept: "application/json" },
      }),
    eveRetentionAnswerSchema,
    {
      refused: "Could not load Eve retention state.",
      unread: unreadAnswer("Eve retention"),
    },
  );
}

type RetentionAct =
  | { action: "run_expiry"; limit: number }
  | { action: "clear_hold"; holdId: string; reason: string };

async function mutateRetention(act: RetentionAct) {
  const send = () =>
    ownApiFetch(RETENTION_ROUTE, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify(act),
    });

  const words = { refused: "Could not apply the retention action." };

  if (act.action === "clear_hold") {
    await writeRoute(send, eveRetentionClearAnswerSchema, words);

    return;
  }

  await writeRoute(send, eveRetentionExpiryAnswerSchema, {
    ...words,
    incomplete: (payload) => {
      const run = eveRetentionIncompleteRunAnswerSchema.safeParse(payload);

      if (!run.success) {
        return null;
      }

      return `${incompleteRunMessage(run.data.result.failedSteps)} What is stored is being read again: check it before you run expiry again.`;
    },
  });
}

const TIMESTAMP_FORMAT: Intl.DateTimeFormatOptions = {
  dateStyle: "medium",
  timeStyle: "short",
};

export function EveRetentionPanel() {
  const queryClient = useQueryClient();
  const { formatDateTime } = useLocaleFormat();

  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: loadRetention,
    staleTime: 15_000,
    retry: false,
  });

  const reread = useRereadAfterUnknown(QUERY_KEY, query);

  const mutation = useMutation({
    mutationFn: mutateRetention,
    async onSuccess() {
      await queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onError: (error) => reread.afterWriteError(error),
  });

  const actsUnavailable = mutation.isPending || reread.unavailable;
  const settled = reread.settledError(mutation.error);

  return (
    <Card id="eve-retention">
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          <span className="flex items-center gap-2">
            <ArchiveRestore aria-hidden="true" className="size-5" />
            Retention and replay artifacts
          </span>
        </CardTitle>
        <CardDescription>
          Search saved, redacted details while private files stay in private
          storage. Holds delay deletion only; they grant no permissions or
          autonomy.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {query.isError ? (
          <Alert variant="destructive">
            <AlertDescription>{query.error.message}</AlertDescription>
          </Alert>
        ) : null}
        <UnconfirmedWriteAlert
          title={
            reread.write?.incomplete
              ? UNFINISHED_RUN
              : "Retention action not confirmed"
          }
          write={reread.write}
          readFailed={reread.readFailed}
          readLabel="Reload retention status"
          onReadAgain={reread.readAgain}
        />
        {settled ? (
          <Alert variant="destructive">
            <AlertTitle>
              {isIncompleteWrite(settled)
                ? UNFINISHED_RUN
                : "Retention action not applied"}
            </AlertTitle>
            <AlertDescription>{settled.message}</AlertDescription>
          </Alert>
        ) : null}

        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
          {(query.data?.categories ?? []).map((category) => (
            <div key={category.category} className="rounded-lg border p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium">
                  {formatStatusLabel(category.category)}
                </p>
                <Badge
                  variant={category.metadataOnly ? "secondary" : "outline"}
                >
                  {category.retentionDays} days
                </Badge>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {category.description}
              </p>
              {category.metadataOnly ? (
                <p className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
                  <ShieldCheck aria-hidden="true" className="size-3.5" />
                  Metadata only
                </p>
              ) : null}
            </div>
          ))}
        </div>

        <section aria-labelledby="retention-artifacts-heading">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3
                id="retention-artifacts-heading"
                className="text-sm font-medium"
              >
                Replay metadata
              </h3>
              <p className="text-xs text-muted-foreground">
                Only artifacts owned by your tenant and profile are shown.
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              focusableWhenDisabled={
                mutation.isPending &&
                mutation.variables?.action === "run_expiry"
              }
              disabled={actsUnavailable}
              onClick={() =>
                mutation.mutate({ action: "run_expiry", limit: 100 })
              }
            >
              <DatabaseZap
                aria-hidden="true"
                className="size-4"
                data-icon="inline-start"
              />
              Run expiry
            </Button>
          </div>
          <ul className="mt-3 divide-y rounded-lg border px-4">
            {(query.data?.artifacts ?? []).map((artifact) => (
              <li
                key={artifact.id}
                className="flex flex-wrap justify-between gap-3 py-3"
              >
                <div>
                  <p className="text-sm font-medium">
                    {formatStatusLabel(artifact.artifactKind)}
                  </p>
                  <p className="max-w-2xl text-xs text-muted-foreground">
                    {artifact.redactedSummary}
                  </p>
                </div>
                <div className="text-right">
                  <Badge variant="outline">
                    {formatStatusLabel(artifact.status)}
                  </Badge>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Expires{" "}
                    {formatDateTime(artifact.expiresAt, TIMESTAMP_FORMAT)}
                  </p>
                </div>
              </li>
            ))}
            {query.isSuccess && query.data.artifacts.length === 0 ? (
              <li className="py-4 text-sm text-muted-foreground">
                <EveSectionEmpty
                  title="No replay artifacts."
                  description="Saved replay details will appear here."
                />
              </li>
            ) : null}
          </ul>
        </section>

        <section aria-labelledby="retention-holds-heading">
          <h3 id="retention-holds-heading" className="text-sm font-medium">
            Incident and legal holds
          </h3>
          <ul className="mt-3 divide-y rounded-lg border px-4">
            {(query.data?.holds ?? []).map((hold) => (
              <li
                key={hold.id}
                className="flex flex-wrap justify-between gap-3 py-3"
              >
                <div>
                  <p className="text-sm font-medium">
                    {formatStatusLabel(hold.holdType)} ·{" "}
                    {formatStatusLabel(hold.scopeType)}
                  </p>
                  <p className="text-xs text-muted-foreground">{hold.reason}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge
                    variant={hold.status === "active" ? "secondary" : "outline"}
                  >
                    {formatStatusLabel(hold.status)}
                  </Badge>
                  {hold.status === "active" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={`Clear hold: ${formatStatusLabel(hold.holdType)} · ${formatStatusLabel(hold.scopeType)}`}
                      focusableWhenDisabled={
                        mutation.isPending &&
                        mutation.variables?.action === "clear_hold" &&
                        mutation.variables.holdId === hold.id
                      }
                      disabled={actsUnavailable}
                      onClick={() =>
                        mutation.mutate({
                          action: "clear_hold",
                          holdId: hold.id,
                          reason: "Investigation completed in Eve Governance.",
                        })
                      }
                    >
                      Clear
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
            {query.isSuccess && query.data.holds.length === 0 ? (
              <li className="py-4 text-sm text-muted-foreground">
                <EveSectionEmpty
                  title="No retention holds."
                  description="Active incident and legal holds will appear here."
                />
              </li>
            ) : null}
          </ul>
        </section>

        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Clock3 aria-hidden="true" className="size-4" />
          Expiry first removes private files, then updates their saved details.
        </p>
      </CardContent>
    </Card>
  );
}
