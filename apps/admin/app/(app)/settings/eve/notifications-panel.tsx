"use client";

import { eveNotificationsAnswerSchema } from "@asym/api/eve/notifications/answer";
import { ownApiFetch } from "@asym/database/own-api";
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
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing } from "lucide-react";
import { useEffect, useState } from "react";

import { EveSectionEmpty, formatStatusLabel } from "./section-states";

import type { EveNotificationChannel } from "@asym/api/eve/notifications";
import type { EveNotificationsAnswer } from "@asym/api/eve/notifications/answer";

import {
  readRoute,
  unreadAnswer,
  writeRoute,
} from "@/features/mission-control/route-answer";
import {
  NOT_CONFIRMED,
  UnconfirmedWriteAlert,
} from "@/features/mission-control/unconfirmed-write-alert";
import { useRereadAfterUnknown } from "@/features/mission-control/use-reread-after-unknown";

type NotificationResponse = EveNotificationsAnswer;

const QUERY_KEY = ["admin", "eve", "notifications"] as const;
const NOTIFICATIONS_PATH = "/api/admin/eve/notifications";

function loadNotifications(): Promise<NotificationResponse> {
  return readRoute(
    () =>
      ownApiFetch(NOTIFICATIONS_PATH, {
        credentials: "same-origin",
        headers: { accept: "application/json" },
      }),
    eveNotificationsAnswerSchema,
    {
      refused: "Could not load Eve notifications.",
      unread: unreadAnswer("Eve notifications"),
    },
  );
}

type NotificationPatchBody =
  | {
      kind: "channel";
      channel: EveNotificationChannel;
      enabled?: boolean;
      paused?: boolean;
    }
  | {
      kind: "recipient";
      profileId: string;
      enabled: boolean;
      optedOut: boolean;
    };

function channelBadgeVariant(
  unconfirmed: boolean,
  enabled: boolean,
  paused: boolean,
): "outline" | "default" | "secondary" {
  if (unconfirmed) {
    return "outline";
  }

  return enabled && !paused ? "default" : "secondary";
}

function channelBadgeLabel(
  unconfirmed: boolean,
  enabled: boolean,
  paused: boolean,
): string {
  if (unconfirmed) {
    return NOT_CONFIRMED;
  }

  if (!enabled) {
    return "Disabled";
  }

  return paused ? "Paused" : "Enabled";
}

function recipientActionVerb(
  unconfirmed: boolean,
  enabled: boolean,
  optedOut: boolean,
): string {
  if (unconfirmed) {
    return NOT_CONFIRMED;
  }

  return enabled && !optedOut ? "Remove recipient" : "Enable recipient";
}

function patchNotifications(
  body: NotificationPatchBody,
): Promise<NotificationResponse> {
  return writeRoute(
    () =>
      ownApiFetch(NOTIFICATIONS_PATH, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    eveNotificationsAnswerSchema,
    { refused: "Update failed." },
  );
}

function updateChannel(input: {
  channel: EveNotificationChannel;
  enabled?: boolean;
  paused?: boolean;
}): Promise<NotificationResponse> {
  return patchNotifications({ kind: "channel", ...input });
}

function updateRecipient(input: {
  profileId: string;
  enabled: boolean;
  optedOut: boolean;
}): Promise<NotificationResponse> {
  return patchNotifications({ kind: "recipient", ...input });
}

type NotificationRecord = NotificationResponse["recentNotifications"][number];

const AWAITING_DELIVERY = new Set<NotificationRecord["status"]>([
  "pending",
  "retryable_failed",
]);

function windowEnded(record: NotificationRecord, now: number): boolean {
  return (
    AWAITING_DELIVERY.has(record.status) &&
    Date.parse(record.deliveryExpiresAt) <= now
  );
}

function useHistoryClock(
  records: NotificationRecord[] | undefined,
  readAt: number,
): number {
  const [checkedAt, setCheckedAt] = useState(0);
  const now = Math.max(readAt, checkedAt);

  useEffect(() => {
    const nextEnd = Math.min(
      ...(records ?? [])
        .filter(({ status }) => AWAITING_DELIVERY.has(status))
        .map(({ deliveryExpiresAt }) => Date.parse(deliveryExpiresAt))
        .filter((end) => end > now),
    );

    const timer = Number.isFinite(nextEnd)
      ? window.setTimeout(
          () => setCheckedAt(Date.now()),
          Math.min(nextEnd - Date.now(), 2_147_483_647),
        )
      : undefined;

    return () => window.clearTimeout(timer);
  }, [records, now]);

  return now;
}

export function EveNotificationsPanel() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: loadNotifications,
    staleTime: 15_000,
    refetchInterval: 30_000,
    retry: false,
  });

  const reread = useRereadAfterUnknown(QUERY_KEY, query);

  const now = useHistoryClock(
    query.data?.recentNotifications,
    query.dataUpdatedAt,
  );

  const mutation = useMutation({
    mutationFn: (
      input:
        | ({ kind: "channel" } & Parameters<typeof updateChannel>[0])
        | ({ kind: "recipient" } & Parameters<typeof updateRecipient>[0]),
    ) =>
      input.kind === "channel" ? updateChannel(input) : updateRecipient(input),
    onSuccess(data) {
      queryClient.setQueryData(QUERY_KEY, data);
    },
    onError: (error, input) =>
      reread.afterWriteError(
        error,
        input.kind === "channel"
          ? `channel:${input.channel}`
          : `recipient:${input.profileId}`,
      ),
  });

  const busy = mutation.isPending || reread.unavailable;
  const refused = reread.settledError(mutation.error);

  return (
    <Card id="eve-notifications">
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          <span className="flex items-center gap-2">
            <BellRing aria-hidden="true" className="size-5" />
            Operator notifications
          </span>
        </CardTitle>
        <CardDescription>
          Durable email and Discord alerts with platform-owner recipients,
          redacted payloads, stable dedupe, and independent pause controls.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <UnconfirmedWriteAlert
          title="Notification change not confirmed"
          write={reread.write}
          readFailed={reread.readFailed}
          readLabel="Reload notification settings"
          onReadAgain={reread.readAgain}
        />
        {query.error || refused ? (
          <Alert variant="destructive">
            <AlertDescription>
              {query.error?.message ?? refused?.message}
            </AlertDescription>
          </Alert>
        ) : null}
        {query.isLoading ? (
          <div role="status" className="grid gap-3 md:grid-cols-2">
            <span className="sr-only">Loading notification controls…</span>
            <Skeleton className="h-32" />
            <Skeleton className="h-32" />
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {(query.data?.channels ?? []).map((channel) => {
              const channelLabel = formatStatusLabel(channel.channel);
              const headingId = `eve-notification-channel-${channel.channel}`;
              const unconfirmed = reread.held(`channel:${channel.channel}`);

              return (
                <section
                  key={channel.channel}
                  aria-labelledby={headingId}
                  className="rounded-lg border p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 id={headingId} className="font-medium capitalize">
                        {channel.channel}
                      </h3>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {channel.channel === "email"
                          ? "Eligible platform owners only"
                          : "Urgent alerts via a server-only webhook"}
                      </p>
                    </div>
                    <Badge
                      variant={channelBadgeVariant(
                        unconfirmed,
                        channel.enabled,
                        channel.paused,
                      )}
                    >
                      {channelBadgeLabel(
                        unconfirmed,
                        channel.enabled,
                        channel.paused,
                      )}
                    </Badge>
                  </div>
                  {unconfirmed ? null : (
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`${channel.enabled ? "Disable" : "Enable"}: ${channelLabel}`}
                        focusableWhenDisabled={
                          busy &&
                          mutation.variables?.kind === "channel" &&
                          mutation.variables.channel === channel.channel &&
                          mutation.variables.enabled !== undefined
                        }
                        disabled={busy}
                        onClick={() =>
                          mutation.mutate({
                            kind: "channel",
                            channel: channel.channel,
                            enabled: !channel.enabled,
                          })
                        }
                      >
                        {channel.enabled ? "Disable" : "Enable"}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`${channel.paused ? "Resume" : "Pause"}: ${channelLabel}`}
                        focusableWhenDisabled={
                          busy &&
                          mutation.variables?.kind === "channel" &&
                          mutation.variables.channel === channel.channel &&
                          mutation.variables.paused !== undefined
                        }
                        disabled={busy || !channel.enabled}
                        onClick={() =>
                          mutation.mutate({
                            kind: "channel",
                            channel: channel.channel,
                            paused: !channel.paused,
                          })
                        }
                      >
                        {channel.paused ? "Resume" : "Pause"}
                      </Button>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          All channels ship disabled and paused. Enabling a channel still does
          not bypass Eve release, policy, budget, severity, or emergency gates.
        </p>
        <section aria-labelledby="eve-notification-recipients">
          <h3 id="eve-notification-recipients" className="text-sm font-medium">
            Platform-owner email recipients
          </h3>
          <ul className="mt-3 divide-y rounded-lg border px-4">
            {(query.data?.recipients ?? []).map((recipient) => {
              const unconfirmed = reread.held(
                `recipient:${recipient.profileId}`,
              );

              const verb = recipientActionVerb(
                unconfirmed,
                recipient.enabled,
                recipient.optedOut,
              );

              return (
                <li
                  key={recipient.profileId}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div>
                    <p className="text-sm font-medium">
                      {recipient.displayName ?? recipient.email}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {recipient.email}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`${verb}: ${recipient.email}`}
                    focusableWhenDisabled={
                      busy &&
                      mutation.variables?.kind === "recipient" &&
                      mutation.variables.profileId === recipient.profileId
                    }
                    disabled={busy}
                    onClick={() =>
                      mutation.mutate({
                        kind: "recipient",
                        profileId: recipient.profileId,
                        enabled: !recipient.enabled,
                        optedOut: recipient.enabled,
                      })
                    }
                  >
                    {verb}
                  </Button>
                </li>
              );
            })}
            {query.isSuccess && query.data.recipients.length === 0 ? (
              <li className="py-4 text-sm text-muted-foreground">
                <EveSectionEmpty
                  title="No eligible platform-owner profile has an email address."
                  description="Eligible recipients appear here when an email address is available."
                />
              </li>
            ) : null}
          </ul>
        </section>
        <section aria-labelledby="eve-notification-history">
          <h3 id="eve-notification-history" className="text-sm font-medium">
            Recent delivery records
          </h3>
          <ul className="mt-3 divide-y rounded-lg border px-4">
            {(query.data?.recentNotifications ?? []).map((record) => (
              <li
                key={record.id}
                className="flex justify-between gap-3 py-3 text-sm"
              >
                <span>
                  {record.envelope.eventType} · {record.channel}
                </span>
                {windowEnded(record, now) ? (
                  <span className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">
                      stored as {formatStatusLabel(record.status)}
                    </span>
                    <Badge variant="secondary">Expired before delivery</Badge>
                  </span>
                ) : (
                  <Badge variant="outline">
                    {formatStatusLabel(record.status)}
                  </Badge>
                )}
              </li>
            ))}
            {query.isSuccess && query.data.recentNotifications.length === 0 ? (
              <li className="py-4 text-sm text-muted-foreground">
                <EveSectionEmpty
                  title="No notification delivery has been attempted."
                  description="Delivery attempts will appear here."
                />
              </li>
            ) : null}
          </ul>
        </section>
      </CardContent>
    </Card>
  );
}
