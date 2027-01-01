"use client";

import {
  recordedRequestAnswer,
  supportAutomationRulesAnswer,
  supportAutomationRuleWriteAnswer,
  supportBusinessHoursListAnswer,
  supportBusinessHoursWriteAnswer,
  supportCannedResponsesAnswer,
  supportCannedResponseWriteAnswer,
  supportConversationsAnswer,
  supportConversationWriteAnswer,
  supportCoverAnswer,
  supportInboxSettingsListAnswer,
  supportInboxSettingsWriteAnswer,
  supportLabelsAnswer,
  supportLabelWriteAnswer,
  supportMacroRunAnswer,
  supportMacrosAnswer,
  supportMacroWriteAnswer,
  supportMessagesAnswerFor,
  supportMessageWriteAnswer,
  supportReplyReceiptAnswer,
  supportNotificationPreferencesListAnswer,
  supportNotificationPreferencesWriteAnswer,
  supportReplyDeskAnswer,
  supportReplyDraftAnswer,
  supportSavedViewsAnswer,
  supportSavedViewWriteAnswer,
  supportSignaturesAnswer,
  supportSignatureWriteAnswer,
  supportSlaPoliciesAnswer,
  supportSlaPolicyWriteAnswer,
  supportTeamsAnswer,
  supportTeamWriteAnswer,
  supportTransferAnswer,
} from "@asym/api/admin/support-hub/answers";
import type {
  SupportCover,
  SupportReplyDesk,
  SupportReplyDestination,
} from "@asym/api/admin/support-hub/answers";
import type {
  createSupportInboxSchema,
  recordSupportRequestSchema,
  saveInboxCoverSchema,
  saveReplyDraftSchema,
  sendPreparedReplySchema,
  setSupportAgentSchema,
} from "@asym/api/admin/support-hub/schemas";
import { readRefusalKind } from "@asym/database/load-failure";
import {
  notifyManager,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  Query,
  QueryCache,
  QueryClient,
  QueryKey,
} from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";
import { z } from "zod";

import { useAssignableSupportAgents } from "./use-assignable-support-agents";
import { useSupportCannedResponses } from "./use-support-canned-responses";
import { markSupportConversationTransferred } from "./use-support-conversation";
import { useSupportConversations } from "./use-support-conversations";
import { useForgetSupportConversation } from "./use-support-failure-recovery";
import { useSupportMacros } from "./use-support-macros";
import {
  confirmedSupportTransfer,
  isSupportConflictError,
  isSupportNotFoundError,
  isSupportWriteHeld,
  supportApiGet,
  supportApiWrite,
  supportApiWriteNoContent,
  SupportWriteHeldError,
} from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";
import { selectNextRoundRobinAgent } from "../lib/round-robin";

import type {
  AddPrivateNoteInput,
  ApplyRoundRobinAssignmentInput,
  AssignConversationInput,
  DeleteAutomationRuleInput,
  DeleteBusinessHoursInput,
  DeleteCannedResponseInput,
  DeleteLabelInput,
  DeleteMacroInput,
  DeleteSavedViewInput,
  DeleteSignatureInput,
  DeleteSlaPolicyInput,
  DeleteTeamInput,
  RunMacroInput,
  SaveAutomationRuleInput,
  SaveBusinessHoursInput,
  SaveCannedResponseInput,
  SaveInboxSettingsInput,
  SaveLabelInput,
  SaveMacroInput,
  SaveNotificationPreferencesInput,
  SaveSavedViewInput,
  SaveSignatureInput,
  SaveSlaPolicyInput,
  SaveTeamInput,
  SendReplyInput,
  SetConversationPriorityInput,
  SetConversationStatusInput,
  SetDefaultSignatureInput,
  SetDefaultSlaPolicyInput,
  SnoozeConversationInput,
  ToggleConversationLabelInput,
  UnsnoozeConversationInput,
} from "../stores/support-store";
import type {
  SupportCannedResponse,
  SupportConversation,
  SupportMacro,
} from "@asym/database/hooks";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";
import type { RouteBody } from "@/features/mission-control/route-answer";
import {
  forgetUnconfirmedWrites,
  useRereadAfterUnknown,
} from "@/features/mission-control/use-reread-after-unknown";
import type { ReadResult } from "@/features/mission-control/use-reread-after-unknown";

interface RunMacroInputWithSlot extends RunMacroInput {
  onCannedResponseInsert?: (input: { text: string; html: string }) => void;
}

interface SupportRead {
  path: string;
  schema: z.ZodType;
  shownBy: QueryKey[];
  requireInbox?: boolean;
}

interface SupportTarget {
  thing: string;
  read: SupportRead;
}

const collectionReads = {
  labels: [supportLabelsAnswer, supportHubQueryKeys.labels],
  macros: [supportMacrosAnswer, supportHubQueryKeys.macros],
  "canned-responses": [
    supportCannedResponsesAnswer,
    supportHubQueryKeys.cannedResponses,
  ],
  "saved-views": [supportSavedViewsAnswer, supportHubQueryKeys.savedViews],
  "business-hours": [
    supportBusinessHoursListAnswer,
    supportHubQueryKeys.businessHours,
  ],
  "sla-policies": [supportSlaPoliciesAnswer, supportHubQueryKeys.slaPolicies],
  teams: [supportTeamsAnswer, supportHubQueryKeys.teams],
  signatures: [supportSignaturesAnswer, supportHubQueryKeys.signatures],
  "automation-rules": [
    supportAutomationRulesAnswer,
    supportHubQueryKeys.automationRules,
  ],
} as const;

type SupportCollection = keyof typeof collectionReads;

export const SUPPORT_WRITE_HELD =
  "An earlier change here may have been made. What is stored is being read again: check it before you try again.";

interface HeldRead {
  read: SupportRead;
  since: number;
}

const heldReads = new Map<string, HeldRead>();

export function forgetSupportWrites() {
  heldReads.clear();
  forgetUnconfirmedWrites();
}

type SupportHolds = ReturnType<
  typeof useRereadAfterUnknown<ReadonlySet<string>>
>;

const watchedClients = new WeakSet<QueryClient>();
const refusalStarted = new WeakMap<Query, number>();

function inboxView(cache: QueryCache) {
  return cache.find({
    queryKey: supportHubQueryKeys.conversations,
    exact: true,
  });
}

function shownViews(cache: QueryCache, { read, since }: HeldRead): Query[] {
  return read.shownBy.flatMap((queryKey) => {
    const query = cache.find({ queryKey, exact: true });

    if (
      read.requireInbox &&
      query &&
      query !== inboxView(cache) &&
      query.state.data === undefined &&
      readRefusalKind(query.state.error) &&
      (refusalStarted.get(query) ?? 0) > since
    ) {
      return [];
    }

    return query?.isActive() ? [query] : [];
  });
}

function dropClosedViews(cache: QueryCache, read: SupportRead) {
  for (const queryKey of read.shownBy) {
    const query = cache.find({ queryKey, exact: true });

    if (query && query.getObserversCount() === 0) {
      cache.remove(query);
    }
  }
}

function watchShownReads(
  queryClient: QueryClient,
  reads: Pick<SupportHolds, "readStarted" | "releaseByChoice">,
) {
  if (watchedClients.has(queryClient)) {
    return;
  }

  watchedClients.add(queryClient);
  const cache = queryClient.getQueryCache();
  const started = new WeakMap<Query, number>();
  const shown = new WeakMap<Query, number>();

  const readSince = (held: HeldRead) => {
    const views = shownViews(cache, held);

    return (
      views.length > 0 &&
      (!held.read.requireInbox || inboxView(cache)?.isActive()) &&
      views.every((view) => (shown.get(view) ?? 0) > held.since)
    );
  };

  const releaseRead = (concerns: (held: HeldRead) => boolean) => {
    const answered = [...heldReads].filter(
      ([, held]) => concerns(held) && readSince(held),
    );

    if (answered.length === 0) {
      return;
    }

    notifyManager.schedule(() => {
      for (const [thing, held] of answered) {
        if (heldReads.get(thing) !== held || !readSince(held)) {
          continue;
        }

        dropClosedViews(cache, held.read);
        heldReads.delete(thing);
        reads.releaseByChoice(thing);
      }
    });
  };

  cache.subscribe((event) => {
    if (heldReads.size === 0) {
      return;
    }

    const query = cache.get(event.query.queryHash);

    if (!query || query !== event.query) {
      return;
    }

    const concernsView = (held: HeldRead) =>
      held.read.shownBy.some(
        (queryKey) => cache.find({ queryKey, exact: true }) === query,
      );

    if (event.type === "observerRemoved") {
      releaseRead(concernsView);

      return;
    }

    if (event.type !== "updated") {
      return;
    }

    const { action } = event;

    if (action.type === "fetch") {
      started.set(query, reads.readStarted());

      return;
    }

    if (action.type === "error") {
      const ticket = started.get(query);
      started.delete(query);

      if (ticket !== undefined && readRefusalKind(query.state.error)) {
        refusalStarted.set(query, ticket);
        releaseRead(
          (held) => Boolean(held.read.requireInbox) && concernsView(held),
        );
      } else {
        refusalStarted.delete(query);
      }

      return;
    }

    if (action.type !== "success") {
      return;
    }

    refusalStarted.delete(query);

    if (action.manual) {
      return;
    }

    const ticket = started.get(query);
    started.delete(query);

    if (ticket === undefined) {
      return;
    }

    shown.set(query, ticket);
    releaseRead((held) =>
      shownViews(cache, held).some((view) => view === query),
    );
  });
}

function invalidateSupportHubCaches(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({
    queryKey: [...supportHubQueryKeys.root],
  });
}

function readSupportAgain(queryClient: QueryClient) {
  invalidateSupportHubCaches(queryClient).catch(globalThis.reportError);
}

function conversationPath(conversationId: string, action: string): string {
  return `/api/admin/support/conversations/${conversationId}/${action}`;
}

function savePath(collectionPath: string, id?: string): string {
  return id
    ? `/api/admin/support/${collectionPath}/${id}`
    : `/api/admin/support/${collectionPath}`;
}

function conversationTarget(conversationId: string): SupportTarget {
  return {
    thing: `conversation:${conversationId}`,
    read: {
      path: "/api/admin/support/conversations",
      schema: supportConversationsAnswer,
      shownBy: [
        supportHubQueryKeys.conversations,
        supportHubQueryKeys.conversation(conversationId),
      ],
    },
  };
}

function messagesTarget(conversationId: string): SupportTarget {
  return {
    thing: `messages:${conversationId}`,
    read: {
      path: conversationPath(conversationId, "messages"),
      schema: supportMessagesAnswerFor(conversationId),
      shownBy: [supportHubQueryKeys.messages(conversationId)],
    },
  };
}

function replyDeskTarget(conversationId: string): SupportTarget {
  return {
    thing: `reply-draft:${conversationId}`,
    read: {
      path: conversationPath(conversationId, "email-reply"),
      schema: supportReplyDeskAnswer,
      shownBy: [supportHubQueryKeys.replyDesk(conversationId)],
    },
  };
}

function collectionTarget(
  collection: SupportCollection,
  id: string | undefined,
): SupportTarget {
  const [schema, queryKey] = collectionReads[collection];

  return {
    thing: `${collection}:${id ?? "new"}`,
    read: { path: savePath(collection), schema, shownBy: [queryKey] },
  };
}

function sameRow(answered: string, sent: string | undefined): boolean {
  return sent === undefined || answered === sent;
}

async function refetchShown(
  queryClient: QueryClient,
  query: Query,
): Promise<boolean> {
  const filters = { queryKey: query.queryKey, exact: true };

  const loadingFirst =
    query.state.data === undefined && query.state.fetchStatus === "fetching";

  const started = Date.now();

  try {
    await queryClient.refetchQueries(filters, { throwOnError: true });

    if (loadingFirst) {
      await queryClient.refetchQueries(filters, { throwOnError: true });
    }
  } catch {
    return false;
  }

  return (
    query.state.status === "success" && query.state.dataUpdatedAt >= started
  );
}

async function readHeld(
  queryClient: QueryClient,
): Promise<ReadResult<ReadonlySet<string>>> {
  const cache = queryClient.getQueryCache();
  const refetches = new Map<Query, Promise<boolean>>();
  const directReads = new Map<string, Promise<boolean>>();

  const readOf = async (held: HeldRead): Promise<boolean> => {
    const { read } = held;
    const shown = shownViews(cache, held);

    const views = shown.map((query) => {
      const refetch = refetches.get(query) ?? refetchShown(queryClient, query);

      refetches.set(query, refetch);

      return refetch;
    });

    const inbox = read.requireInbox ? inboxView(cache) : undefined;

    if (shown.length === 0 || (read.requireInbox && !inbox?.isActive())) {
      const direct =
        directReads.get(read.path) ??
        supportApiGet(read.path, read.schema)
          .then(() => true)
          .catch(() => false);

      directReads.set(read.path, direct);

      await Promise.all(views);

      return await direct;
    }

    const results = await Promise.all(views);

    if (inbox) {
      return results[shown.indexOf(inbox)] ?? false;
    }

    return results.some(Boolean);
  };

  const reads = Array.from(
    heldReads,
    ([thing, held]) => [thing, held, readOf(held)] as const,
  );

  const answered = new Set<string>();

  for (const [thing, , read] of reads) {
    if (await read) {
      answered.add(thing);
    }
  }

  await new Promise<void>((resolve) => {
    notifyManager.schedule(resolve);
  });

  for (const [thing, held] of reads) {
    if (!answered.has(thing)) {
      continue;
    }

    const views = await Promise.all(
      shownViews(cache, held).map(
        (view) => refetches.get(view) ?? Promise.resolve(false),
      ),
    );

    if (views.every(Boolean)) {
      dropClosedViews(cache, held.read);
    } else {
      answered.delete(thing);
    }
  }

  readSupportAgain(queryClient);

  return { isSuccess: answered.size > 0, data: answered };
}

function releaseHeld(things: string[]) {
  for (const thing of things) {
    heldReads.delete(thing);
  }
}

function useSupportWrite<Subject, Input extends Subject, Output>(
  target: (input: Subject) => SupportTarget,
  send: (input: Input) => Promise<Output>,
  onNotFound: (client: QueryClient, input: Input) => void = readSupportAgain,
  onSuccess: (
    client: QueryClient,
    input: Input,
  ) => void | Promise<void> = invalidateSupportHubCaches,
) {
  const queryClient = useQueryClient();

  const holds = useRereadAfterUnknown<ReadonlySet<string>>(
    supportHubQueryKeys.root,
    { refetch: () => readHeld(queryClient) },
    releaseHeld,
  );

  const watchReads = useEffectEvent((client: QueryClient) =>
    watchShownReads(client, holds),
  );

  useEffect(() => watchReads(queryClient), [queryClient]);

  const mutation = useMutation({
    mutationFn: (input: Input) =>
      heldReads.has(target(input).thing)
        ? Promise.reject(new SupportWriteHeldError(SUPPORT_WRITE_HELD))
        : send(input),
    onSuccess: (_answer, input) => onSuccess(queryClient, input),
    onError: (error, input) => {
      if (isSupportWriteHeld(error)) {
        holds.readAgain();

        return;
      }

      if (isSupportNotFoundError(error)) {
        onNotFound(queryClient, input);

        return;
      }

      if (isSupportConflictError(error)) {
        readSupportAgain(queryClient);
      }

      if (!isUnknownOutcome(error)) {
        return;
      }

      const { thing, read } = target(input);
      heldReads.set(thing, { read, since: holds.readStarted() });
      holds.afterWriteError(error, thing, (answered) =>
        Boolean(answered?.has(thing)),
      );
    },
  });

  return {
    ...mutation,
    heldFor: (input: Subject) => holds.held(target(input).thing),
    readAgain: holds.readAgain,
  };
}

async function writeConversation(
  conversationId: string,
  action: string,
  method: "PATCH" | "DELETE",
  body: RouteBody,
): Promise<SupportConversation> {
  const answer = await supportApiWrite(
    conversationPath(conversationId, action),
    method,
    body,
    supportConversationWriteAnswer.refine(
      ({ conversation }) => conversation.id === conversationId,
    ),
  );

  return answer.conversation;
}

async function writeMessage(
  conversationId: string,
  action: "notes" | "replies",
  body: RouteBody,
) {
  const answer = await supportApiWrite(
    conversationPath(conversationId, action),
    "POST",
    body,
    supportMessageWriteAnswer.refine(
      ({ message }) => message.conversationId === conversationId,
    ),
  );

  return answer.message;
}

function saveRow<Schema extends z.ZodType>(
  collection: SupportCollection,
  input: { id?: string },
  schema: Schema,
): Promise<z.output<Schema>> {
  return supportApiWrite(
    savePath(collection, input.id),
    input.id ? "PATCH" : "POST",
    input,
    schema,
  );
}

function useDeleteRow<Input extends { id: string }>(
  collection: SupportCollection,
) {
  return useSupportWrite(
    (input: Input) => collectionTarget(collection, input.id),
    async (input: Input) => {
      await supportApiWriteNoContent(savePath(collection, input.id), "DELETE");

      return input.id;
    },
  );
}

function useSetDefaultRow<Input extends { id: string }>(
  collection: "sla-policies" | "signatures",
) {
  return useSupportWrite(
    (input: Input) => collectionTarget(collection, input.id),
    async (input: Input) => {
      await supportApiWriteNoContent(
        `/api/admin/support/${collection}/${input.id}?default=true`,
        "PATCH",
      );

      return input.id;
    },
  );
}

function useMissingConversationHandler() {
  const forget = useForgetSupportConversation();

  return (
    client: QueryClient,
    { conversationId }: { conversationId: string },
  ) => {
    forget(conversationId);
    client
      .refetchQueries({
        queryKey: supportHubQueryKeys.conversation(conversationId),
        exact: true,
        type: "active",
      })
      .catch(globalThis.reportError);
  };
}

function useConversationWrite<Input extends { conversationId: string }, Output>(
  send: (input: Input) => Promise<Output>,
) {
  const onNotFound = useMissingConversationHandler();

  return useSupportWrite(
    (input: Input) => conversationTarget(input.conversationId),
    send,
    onNotFound,
  );
}

export function useAssignSupportConversation() {
  return useConversationWrite((input: AssignConversationInput) =>
    writeConversation(input.conversationId, "assign", "PATCH", {
      ...input,
      requestId: crypto.randomUUID(),
    }),
  );
}

interface MoveConversationInput {
  conversationId: string;
  sourceInboxId: string;
  destinationInboxId: string;
  reason: string;
  confirmResolved: boolean;
}

export function useMoveSupportConversation() {
  const onNotFound = useMissingConversationHandler();

  return useSupportWrite(
    (input: MoveConversationInput) => conversationTarget(input.conversationId),
    (command: MoveConversationInput) =>
      supportApiWrite(
        "/api/admin/support-hub/conversations/move",
        "POST",
        {
          conversationId: command.conversationId,
          sourceInboxId: command.sourceInboxId,
          destinationInboxId: command.destinationInboxId,
          reason: command.reason,
          confirmResolved: command.confirmResolved,
        },
        z.object({
          status: z.literal("moved"),
          conversationId: z.literal(command.conversationId),
          sourceInboxId: z.literal(command.sourceInboxId),
          destinationInboxId: z.literal(command.destinationInboxId),
          assigneeCleared: z.boolean(),
        }),
      ),
    onNotFound,
    readSupportAgain,
  );
}

export function useSetSupportConversationStatus() {
  return useConversationWrite((input: SetConversationStatusInput) =>
    writeConversation(input.conversationId, "status", "PATCH", input),
  );
}

export function useSnoozeSupportConversation() {
  return useConversationWrite((input: SnoozeConversationInput) =>
    writeConversation(input.conversationId, "snooze", "PATCH", input),
  );
}

export function useUnsnoozeSupportConversation() {
  return useConversationWrite((input: UnsnoozeConversationInput) =>
    writeConversation(input.conversationId, "snooze", "DELETE", undefined),
  );
}

export function useSetSupportConversationPriority() {
  return useConversationWrite((input: SetConversationPriorityInput) =>
    writeConversation(input.conversationId, "priority", "PATCH", input),
  );
}

export function useToggleSupportLabel() {
  return useConversationWrite((input: ToggleConversationLabelInput) =>
    writeConversation(input.conversationId, "labels", "PATCH", input),
  );
}

export function useTransferSupportConversation() {
  const forget = useForgetSupportConversation();
  const onNotFound = useMissingConversationHandler();

  return useSupportWrite(
    ({ conversationId }: { conversationId: string }): SupportTarget => ({
      thing: `transfer:${conversationId}`,
      read: {
        ...conversationTarget(conversationId).read,
        requireInbox: true,
      },
    }),
    ({ conversationId }: { conversationId: string }) =>
      supportApiWrite(
        conversationPath(conversationId, "transfer"),
        "POST",
        {},
        supportTransferAnswer,
      ),
    onNotFound,
    (client, { conversationId }) => {
      const detail = client.getQueryCache().find({
        queryKey: supportHubQueryKeys.conversation(conversationId),
        exact: true,
      });

      if (detail) {
        markSupportConversationTransferred(detail);
      }

      const canShowNotice =
        detail?.state.data !== undefined &&
        !readRefusalKind(detail.state.error);

      forget(conversationId, canShowNotice ? undefined : detail?.queryKey);

      if (canShowNotice) {
        detail.setState({ status: "error", error: confirmedSupportTransfer });
      }
    },
  );
}

export function useAddSupportPrivateNote() {
  const onNotFound = useMissingConversationHandler();

  return useSupportWrite(
    (input: AddPrivateNoteInput) => messagesTarget(input.conversationId),
    (input: AddPrivateNoteInput) =>
      writeMessage(input.conversationId, "notes", input),
    onNotFound,
  );
}

export function useSendSupportReply() {
  const onNotFound = useMissingConversationHandler();

  return useSupportWrite(
    (input: SendReplyInput) => messagesTarget(input.conversationId),
    (input: SendReplyInput) =>
      writeMessage(input.conversationId, "replies", input),
    onNotFound,
  );
}

export interface SaveSupportReplyDraftInput {
  conversationId: string;
  draft: z.input<typeof saveReplyDraftSchema>;
}

function keepReplyDraft(
  queryClient: QueryClient,
  conversationId: string,
  draft: Extract<SupportReplyDesk, { enabled: true }>["draft"],
) {
  queryClient.setQueryData<SupportReplyDesk>(
    supportHubQueryKeys.replyDesk(conversationId),
    (desk) => (desk?.enabled ? { ...desk, draft } : desk),
  );
}

type AnsweredMessages = Pick<
  SupportReplyDestination,
  "messageId" | "messagesSeen"
>;

function countOwnReply(
  queryClient: QueryClient,
  conversationId: string,
  { messageId, messagesSeen }: AnsweredMessages,
) {
  queryClient.setQueryData<SupportReplyDesk>(
    supportHubQueryKeys.replyDesk(conversationId),
    (desk) =>
      desk?.enabled &&
      desk.target.messageId === messageId &&
      desk.target.messagesSeen <= messagesSeen
        ? {
            ...desk,
            target: { ...desk.target, messagesSeen: messagesSeen + 1 },
          }
        : desk,
  );
}

export function useSaveSupportReplyDraft() {
  const queryClient = useQueryClient();
  const onNotFound = useMissingConversationHandler();

  return useSupportWrite(
    (input: SaveSupportReplyDraftInput) =>
      replyDeskTarget(input.conversationId),
    async ({ conversationId, draft }: SaveSupportReplyDraftInput) => {
      const saved = await supportApiWrite(
        conversationPath(conversationId, "email-reply"),
        "PATCH",
        draft,
        supportReplyDraftAnswer.refine(
          (answer) => answer.draft.id === draft.draftId,
        ),
      );

      const { answersMessageId, body, messagesSeen, to, withSignature } = draft;

      keepReplyDraft(queryClient, conversationId, {
        ...saved.draft,
        answersMessageId,
        body,
        messagesSeen,
        to,
        withSignature,
      });

      return saved;
    },
    onNotFound,
  );
}

export interface SendPreparedSupportReplyInput {
  conversationId: string;
  answers: AnsweredMessages;
  request: z.input<typeof sendPreparedReplySchema>;
}

export function useSendPreparedSupportReply() {
  const queryClient = useQueryClient();
  const onNotFound = useMissingConversationHandler();

  return useSupportWrite(
    (input: SendPreparedSupportReplyInput) =>
      messagesTarget(input.conversationId),
    async ({
      answers,
      conversationId,
      request,
    }: SendPreparedSupportReplyInput) => {
      const { message } = await supportApiWrite(
        conversationPath(conversationId, "email-reply"),
        "POST",
        request,
        supportReplyReceiptAnswer.refine(
          (answer) => answer.message.conversationId === conversationId,
        ),
      );

      keepReplyDraft(queryClient, conversationId, null);
      countOwnReply(queryClient, conversationId, answers);

      return message;
    },
    onNotFound,
  );
}

export function useSaveSupportMacro() {
  return useSupportWrite(
    (input: SaveMacroInput) => collectionTarget("macros", input.id),
    async (input: SaveMacroInput) =>
      (
        await saveRow(
          "macros",
          input,
          supportMacroWriteAnswer.refine(({ macro }) =>
            sameRow(macro.id, input.id),
          ),
        )
      ).macro,
  );
}

export function useSaveSupportCannedResponse() {
  return useSupportWrite(
    (input: SaveCannedResponseInput) =>
      collectionTarget("canned-responses", input.id),
    async (input: SaveCannedResponseInput) =>
      (
        await saveRow(
          "canned-responses",
          input,
          supportCannedResponseWriteAnswer.refine(({ cannedResponse }) =>
            sameRow(cannedResponse.id, input.id),
          ),
        )
      ).cannedResponse,
  );
}

export function useSaveSupportSavedView() {
  return useSupportWrite(
    (input: SaveSavedViewInput) => collectionTarget("saved-views", input.id),
    async (input: SaveSavedViewInput) =>
      (
        await saveRow(
          "saved-views",
          input,
          supportSavedViewWriteAnswer.refine(({ savedView }) =>
            sameRow(savedView.id, input.id),
          ),
        )
      ).savedView,
  );
}

export function useSaveSupportLabel() {
  return useSupportWrite(
    (input: SaveLabelInput) => collectionTarget("labels", input.id),
    async (input: SaveLabelInput) =>
      (
        await saveRow(
          "labels",
          input,
          supportLabelWriteAnswer.refine(({ label }) =>
            sameRow(label.id, input.id),
          ),
        )
      ).label,
  );
}

export function useDeleteSupportLabel() {
  return useDeleteRow<DeleteLabelInput>("labels");
}

export function useDeleteSupportSavedView() {
  return useDeleteRow<DeleteSavedViewInput>("saved-views");
}

export function useDeleteSupportMacro() {
  return useDeleteRow<DeleteMacroInput>("macros");
}

export function useDeleteSupportCannedResponse() {
  return useDeleteRow<DeleteCannedResponseInput>("canned-responses");
}

function insertCannedResponses(input: {
  macro: SupportMacro;
  cannedResponses: SupportCannedResponse[];
  onCannedResponseInsert?: (body: { text: string; html: string }) => void;
}): void {
  const cannedActions = input.macro.actions.filter(
    (action) => action.kind === "send_canned_response",
  );

  if (cannedActions.length === 0) {
    return;
  }

  if (!input.onCannedResponseInsert) {
    throw new Error("Open the reply composer to insert canned responses.");
  }

  const cannedResponsesById = new Map(
    input.cannedResponses.map((row) => [row.id, row] as const),
  );

  for (const action of cannedActions) {
    const cannedResponse = cannedResponsesById.get(action.cannedResponseId);

    if (!cannedResponse) {
      continue;
    }

    input.onCannedResponseInsert({
      text: cannedResponse.bodyText,
      html: cannedResponse.bodyHtml ?? cannedResponse.bodyText,
    });
  }
}

function useFindSupportConversation() {
  const client = useQueryClient();
  const conversations = useSupportConversations();

  return (conversationId: string): SupportConversation => {
    const conversation =
      conversations.data.find((row) => row.id === conversationId) ??
      client.getQueryData<SupportConversation>(
        supportHubQueryKeys.conversation(conversationId),
      );

    if (!conversation) {
      throw new Error(`Unknown support conversation: ${conversationId}`);
    }

    return conversation;
  };
}

export function useRunSupportMacro() {
  const findConversation = useFindSupportConversation();
  const macros = useSupportMacros();
  const cannedResponses = useSupportCannedResponses();

  return useSupportWrite(
    (input: RunMacroInputWithSlot) => conversationTarget(input.conversationId),
    async (input: RunMacroInputWithSlot) => {
      findConversation(input.conversationId);

      const macro = macros.data.find((row) => row.id === input.macroId);

      if (!macro) {
        throw new Error(`Unknown support macro: ${input.macroId}`);
      }

      insertCannedResponses({
        macro,
        cannedResponses: cannedResponses.data,
        onCannedResponseInsert: input.onCannedResponseInsert,
      });

      const answer = await supportApiWrite(
        conversationPath(input.conversationId, "run-macro"),
        "POST",
        { conversationId: input.conversationId, macroId: input.macroId },
        supportMacroRunAnswer.refine(
          ({ result }) =>
            result.conversationId === input.conversationId &&
            result.macroId === input.macroId,
        ),
      );

      return answer.result;
    },
  );
}

export function useApplyRoundRobinAssignment() {
  const conversations = useSupportConversations();
  const findConversation = useFindSupportConversation();
  const agents = useAssignableSupportAgents();

  return useConversationWrite(
    async (input: ApplyRoundRobinAssignmentInput): Promise<string | null> => {
      const conversation = findConversation(input.conversationId);

      const exclude = new Set(input.excludeAgentIds);

      for (const holder of [
        conversation.assignee?.id,
        input.expectedAssigneeAgentId,
      ]) {
        if (holder) {
          exclude.add(holder);
        }
      }

      const next = selectNextRoundRobinAgent({
        conversations: conversations.data,
        agents,
        inboxId: conversation.inboxId,
        excludeAgentIds: [...exclude],
      });

      if (!next) {
        return null;
      }

      await writeConversation(conversation.id, "assign", "PATCH", {
        requestId: crypto.randomUUID(),
        conversationId: conversation.id,
        assigneeAgentId: next.id,
        expectedAssigneeAgentId: input.expectedAssigneeAgentId,
        reason: "round_robin",
      });

      return next.id;
    },
  );
}

export function useSaveSupportInboxSettings() {
  return useSupportWrite(
    (input: SaveInboxSettingsInput) => ({
      thing: `inbox-settings:${input.inboxId}`,
      read: {
        path: "/api/admin/support/inbox-settings?list=true",
        schema: supportInboxSettingsListAnswer,
        shownBy: [supportHubQueryKeys.inboxSettings],
      },
    }),
    async (input: SaveInboxSettingsInput) =>
      (
        await supportApiWrite(
          "/api/admin/support/inbox-settings",
          "PATCH",
          input,
          supportInboxSettingsWriteAnswer.refine(
            ({ settings }) => settings.inboxId === input.inboxId,
          ),
        )
      ).settings,
  );
}

const coverRead: SupportRead = {
  path: "/api/admin/support/inboxes/cover",
  schema: supportCoverAnswer,
  shownBy: [supportHubQueryKeys.inboxCover],
};

async function writeCover(
  queryClient: QueryClient,
  path: string,
  body: RouteBody,
  method: "PATCH" | "POST" = "PATCH",
): Promise<SupportCover> {
  const cover = await supportApiWrite(path, method, body, supportCoverAnswer);
  queryClient.setQueryData(supportHubQueryKeys.inboxCover, cover);

  return cover;
}

type SaveInboxCoverInput = Omit<
  z.output<typeof saveInboxCoverSchema>,
  "requestId"
> & {
  inboxId: string;
};

export function useSaveSupportInboxCover() {
  const queryClient = useQueryClient();

  return useSupportWrite(
    ({ inboxId }: Pick<SaveInboxCoverInput, "inboxId">) => ({
      thing: `inbox-cover:${inboxId}`,
      read: coverRead,
    }),
    ({ inboxId, ...people }: SaveInboxCoverInput) =>
      writeCover(queryClient, `/api/admin/support/inboxes/${inboxId}/cover`, {
        ...people,
        requestId: crypto.randomUUID(),
      }),
  );
}

type AddInboxInput = Omit<
  z.output<typeof createSupportInboxSchema>,
  "requestId"
>;

const NEW_INBOX = {};

export function useAddSupportInbox() {
  const queryClient = useQueryClient();

  const add = useSupportWrite(
    (_input: typeof NEW_INBOX) => ({ thing: "inbox:new", read: coverRead }),
    (input: AddInboxInput) =>
      writeCover(
        queryClient,
        "/api/admin/support/inboxes",
        { ...input, requestId: crypto.randomUUID() },
        "POST",
      ),
  );

  return { ...add, isHeld: add.heldFor(NEW_INBOX) };
}

export function useRecordSupportRequest(onRecorded: () => void) {
  const queryClient = useQueryClient();

  return useMutation({
    gcTime: 0,
    mutationFn: (input: z.output<typeof recordSupportRequestSchema>) =>
      supportApiWrite(
        "/api/admin/support/requests",
        "POST",
        input,
        recordedRequestAnswer,
      ),
    onSuccess: async () => {
      await invalidateSupportHubCaches(queryClient);
      onRecorded();
    },
    onError: (error) => {
      if (isSupportConflictError(error)) {
        readSupportAgain(queryClient);
      }
    },
  });
}

type SetSupportAgentInput = Omit<
  z.output<typeof setSupportAgentSchema>,
  "requestId"
>;

export function useSetSupportAgent() {
  const queryClient = useQueryClient();

  return useSupportWrite(
    ({ userId }: Pick<SetSupportAgentInput, "userId">) => ({
      thing: `support-agent:${userId}`,
      read: coverRead,
    }),
    (input: SetSupportAgentInput) =>
      writeCover(queryClient, "/api/admin/support/agents", {
        ...input,
        requestId: crypto.randomUUID(),
      }),
  );
}

export function useSaveSupportBusinessHours() {
  return useSupportWrite(
    (input: SaveBusinessHoursInput) =>
      collectionTarget("business-hours", input.id),
    async (input: SaveBusinessHoursInput) =>
      (
        await saveRow(
          "business-hours",
          input,
          supportBusinessHoursWriteAnswer.refine(({ businessHours }) =>
            sameRow(businessHours.id, input.id),
          ),
        )
      ).businessHours.id,
  );
}

export function useDeleteSupportBusinessHours() {
  return useDeleteRow<DeleteBusinessHoursInput>("business-hours");
}

export function useSaveSupportSlaPolicy() {
  return useSupportWrite(
    (input: SaveSlaPolicyInput) => collectionTarget("sla-policies", input.id),
    async (input: SaveSlaPolicyInput) =>
      (
        await saveRow(
          "sla-policies",
          input,
          supportSlaPolicyWriteAnswer.refine(({ slaPolicy }) =>
            sameRow(slaPolicy.id, input.id),
          ),
        )
      ).slaPolicy,
  );
}

export function useDeleteSupportSlaPolicy() {
  return useDeleteRow<DeleteSlaPolicyInput>("sla-policies");
}

export function useSetDefaultSupportSlaPolicy() {
  return useSetDefaultRow<SetDefaultSlaPolicyInput>("sla-policies");
}

export function useSaveSupportTeam() {
  return useSupportWrite(
    (input: SaveTeamInput) => collectionTarget("teams", input.id),
    async (input: SaveTeamInput) =>
      (
        await saveRow(
          "teams",
          input,
          supportTeamWriteAnswer.refine(({ team }) =>
            sameRow(team.id, input.id),
          ),
        )
      ).team,
  );
}

export function useDeleteSupportTeam() {
  return useDeleteRow<DeleteTeamInput>("teams");
}

export function useSaveSupportSignature() {
  return useSupportWrite(
    (input: SaveSignatureInput) => collectionTarget("signatures", input.id),
    async (input: SaveSignatureInput) =>
      (
        await saveRow(
          "signatures",
          input,
          supportSignatureWriteAnswer.refine(({ signature }) =>
            sameRow(signature.id, input.id),
          ),
        )
      ).signature,
  );
}

export function useDeleteSupportSignature() {
  return useDeleteRow<DeleteSignatureInput>("signatures");
}

export function useSetDefaultSupportSignature() {
  return useSetDefaultRow<SetDefaultSignatureInput>("signatures");
}

export function useSaveSupportAutomationRule() {
  return useSupportWrite(
    (input: SaveAutomationRuleInput) =>
      collectionTarget("automation-rules", input.id),
    async (input: SaveAutomationRuleInput) =>
      (
        await saveRow(
          "automation-rules",
          input,
          supportAutomationRuleWriteAnswer.refine(({ automationRule }) =>
            sameRow(automationRule.id, input.id),
          ),
        )
      ).automationRule,
  );
}

export function useDeleteSupportAutomationRule() {
  return useDeleteRow<DeleteAutomationRuleInput>("automation-rules");
}

export function useSaveSupportNotificationPreferences() {
  return useSupportWrite(
    (input: SaveNotificationPreferencesInput) => ({
      thing: `notification-preferences:${input.agentId}`,
      read: {
        path: "/api/admin/support/notification-preferences",
        schema: supportNotificationPreferencesListAnswer,
        shownBy: [supportHubQueryKeys.notificationPreferences],
      },
    }),
    async (input: SaveNotificationPreferencesInput) =>
      (
        await supportApiWrite(
          "/api/admin/support/notification-preferences",
          "PATCH",
          input,
          supportNotificationPreferencesWriteAnswer.refine(
            ({ preferences }) => preferences.agentId === input.agentId,
          ),
        )
      ).preferences,
  );
}
