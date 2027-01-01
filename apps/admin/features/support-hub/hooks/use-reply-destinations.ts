"use client";

import {
  checkStartedSchema,
  mailboxConfirmedSchema,
  replyDestinationsSchema,
  routeAcceptedSchema,
  routeStartedSchema,
} from "@asym/api/email/reply-destination-answers";
import type {
  CheckStarted,
  ReplyDestinations,
  RouteAccepted,
  RouteStarted,
} from "@asym/api/email/reply-destination-answers";
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";

import { useRepeatableCommand } from "./use-repeatable-command";
import type { AnsweredCommand } from "./use-repeatable-command";
import { readAddressesAgain } from "./use-support-address";
import { readSupportLoad, useSupportReadOptions } from "./use-support-read";
import {
  SupportApiError,
  supportApiGet,
  supportApiWrite,
} from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";
import { isWaiting } from "../lib/route-test";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";
import type { RouteBody } from "@/features/mission-control/route-answer";

const DESTINATIONS = "/api/email/reply-destinations";

const MAILBOX_CHECKS = `${DESTINATIONS}/mailbox-checks`;
const ROUTE_CHECKS = `${DESTINATIONS}/route-checks`;

const WHILE_SENDING_MS = 10_000;
const WHILE_WAITING_MS = 15_000;

const destinationsRead = (setupId: string) => ({
  queryKey: supportHubQueryKeys.replyDestinations(setupId),
  queryFn: async ({ signal }: { signal: AbortSignal }) =>
    await supportApiGet(
      `${DESTINATIONS}?setupId=${encodeURIComponent(setupId)}`,
      replyDestinationsSchema,
      signal,
    ),
});

const isLeaving = (check: ReplyDestinations["check"]) =>
  check?.state === "open" &&
  (check.mail === "starting" || check.mail === "sending");

function refreshAfter({ check, route }: ReplyDestinations) {
  if (isLeaving(check)) {
    return WHILE_SENDING_MS;
  }

  return isWaiting(route) ? WHILE_WAITING_MS : false;
}

export function useReplyDestinations(setupId: string) {
  const read = destinationsRead(setupId);

  const query = useQuery({
    ...read,
    ...useSupportReadOptions(read.queryKey),
    refetchOnWindowFocus: "always",
    refetchInterval: ({ state: { data, error } }) =>
      data && !error ? refreshAfter(data) : false,
  });

  return {
    ...readSupportLoad(query),
    isForbidden:
      query.error instanceof SupportApiError && query.error.status === 403,
  };
}

async function sendOrFind<Answer>(
  send: () => Promise<Answer>,
  find: () => Promise<Answer | null>,
): Promise<Answer> {
  try {
    return await send();
  } catch (error) {
    const found = isUnknownOutcome(error) ? await find() : null;

    if (found === null) {
      throw error;
    }

    return found;
  }
}

async function readStored(queryClient: QueryClient, setupId: string) {
  try {
    return await queryClient.query({
      ...destinationsRead(setupId),
      staleTime: 0,
    });
  } catch {
    return null;
  }
}

const testCommands = (setupId: string) => ["support-address-test", setupId];

export const useIsTestBusy = (setupId: string) =>
  useIsMutating({ mutationKey: testCommands(setupId) }) > 0;

function useCheckCommand<Input extends RouteBody, Answer>(
  send: (
    input: Input,
    requestId: string,
    queryClient: QueryClient,
  ) => Promise<Answer>,
  mutationKey?: readonly string[],
): AnsweredCommand<Input, Answer> {
  const queryClient = useQueryClient();

  return useRepeatableCommand({
    mutationKey,
    send: async (input: Input, requestId) =>
      await send(input, requestId, queryClient),
    onDone: async () => await readAddressesAgain(queryClient),
    onFailed: () => {
      readAddressesAgain(queryClient).catch(globalThis.reportError);
    },
  });
}

type AskForCode = { label: string | null; mailbox: string };

export function useAskForCode(
  setupId: string,
): AnsweredCommand<AskForCode, CheckStarted> {
  return useCheckCommand(
    async (input: AskForCode, requestId, queryClient) =>
      await sendOrFind<CheckStarted>(
        async () =>
          await supportApiWrite(
            MAILBOX_CHECKS,
            "POST",
            { ...input, requestId },
            checkStartedSchema,
          ),
        async () => {
          const stored = await readStored(queryClient, setupId);

          return stored?.check?.id === requestId
            ? { outcome: "started", checkId: requestId }
            : null;
        },
      ),
  );
}

export type StartRouteTest = { generation: number; testMailboxId: string };

export function useStartRouteTest(
  setupId: string,
): AnsweredCommand<StartRouteTest, RouteStarted> {
  return useCheckCommand(
    async (input: StartRouteTest, requestId, queryClient) =>
      await sendOrFind<RouteStarted>(
        async () =>
          await supportApiWrite(
            ROUTE_CHECKS,
            "POST",
            { ...input, requestId, setupId },
            routeStartedSchema,
          ),
        async () => {
          const stored = await readStored(queryClient, setupId);

          return stored?.route?.id === requestId
            ? { outcome: "started", checkId: requestId }
            : null;
        },
      ),
    testCommands(setupId),
  );
}

export type AcceptRouteTest = { checkId: string; monitoredBy: string };

export function useAcceptRouteTest(
  setupId: string,
): AnsweredCommand<AcceptRouteTest, RouteAccepted> {
  return useCheckCommand(
    async ({ checkId, monitoredBy }: AcceptRouteTest, requestId, queryClient) =>
      await sendOrFind<RouteAccepted>(
        async () =>
          await supportApiWrite(
            `${ROUTE_CHECKS}/${encodeURIComponent(checkId)}/accept`,
            "POST",
            { monitoredBy, requestId },
            routeAcceptedSchema,
          ),
        async () => {
          const stored = await readStored(queryClient, setupId);

          return stored?.route?.id === checkId &&
            stored.route.state === "accepted"
            ? { outcome: "accepted" }
            : null;
        },
      ),
    testCommands(setupId),
  );
}

export function useConfirmMailbox(checkId: string, onConfirmed: () => void) {
  const queryClient = useQueryClient();

  return useMutation({
    gcTime: 0,
    mutationFn: async (code: string) =>
      await supportApiWrite(
        `${MAILBOX_CHECKS}/${encodeURIComponent(checkId)}/confirm`,
        "POST",
        { code },
        mailboxConfirmedSchema,
      ),
    onSuccess: async ({ outcome }) => {
      if (outcome === "confirmed") {
        onConfirmed();
      }

      if (outcome !== "wrong") {
        await readAddressesAgain(queryClient);
      }
    },
    onError: async (failure) => {
      if (isUnknownOutcome(failure)) {
        await readAddressesAgain(queryClient);
      }
    },
  });
}
