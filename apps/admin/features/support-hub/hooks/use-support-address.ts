"use client";

import {
  forwardingConfirmationAnswer,
  supportAddressDeskAnswer,
  supportAddressDetailsAnswer,
  supportAddressReviewAnswer,
  supportAddressSetupAnswer,
} from "@asym/api/admin/support-hub/address-setup-answers";
import type {
  SupportAddressDetails,
  SupportAddressObstacle,
  SupportAddressReview,
  SupportAddressSetup,
} from "@asym/api/admin/support-hub/address-setup-answers";
import { receivingDomainAnswerSchema } from "@asym/api/email/receiving/answers";
import {
  notifyManager,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";

import { useRepeatableCommand } from "./use-repeatable-command";
import type { RepeatableCommand } from "./use-repeatable-command";
import { readSupportLoad, useSupportReadOptions } from "./use-support-read";
import type { SaveAddressSetup } from "../lib/address-draft";
import { readAddressRefusal } from "../lib/address-refusal";
import type { AddressRefusal } from "../lib/address-refusal";
import { isBehind } from "../lib/address-review";
import type { OpenReview } from "../lib/address-review";
import {
  isSupportNotFoundError,
  supportApiGet,
  supportApiWrite,
  supportInboxRefresh,
} from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";

import type { RouteBody } from "@/features/mission-control/route-answer";
import { runDetached } from "@/lib/detached";

const SETUPS = "/api/admin/support/address-setups";

const DOMAIN_CHECK = "/api/email/receiving/domains/check";

const CODE_REFRESH_MS = 15_000;

const setupPath = (
  setupId: string,
  step?:
    | "activate"
    | "cancel"
    | "confirmation"
    | "older-mail"
    | "register"
    | "review",
) => [SETUPS, encodeURIComponent(setupId), step].filter(Boolean).join("/");

export function useSupportAddressDesk() {
  return readSupportLoad(
    useQuery({
      queryKey: supportHubQueryKeys.addressSetups,
      queryFn: async ({ signal }) =>
        await supportApiGet(SETUPS, supportAddressDeskAnswer, signal),
      ...useSupportReadOptions(supportHubQueryKeys.addressSetups),
    }),
  );
}

export function useSupportAddressDetails(setupId: string) {
  const queryKey = supportHubQueryKeys.addressSetup(setupId);

  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) =>
      await supportApiGet(
        setupPath(setupId),
        supportAddressDetailsAnswer,
        signal,
      ),
    ...useSupportReadOptions(queryKey),
  });

  return {
    ...readSupportLoad(query),
    isMissing: isSupportNotFoundError(query.error),
  };
}

function followReview(queryClient: QueryClient, review: OpenReview) {
  const { id } = review.setup;
  const details = supportHubQueryKeys.addressSetup(id);
  const known = queryClient.getQueryData<SupportAddressDetails>(details);

  if (!known?.allowed || !isBehind(known, review)) {
    return;
  }

  for (const queryKey of [
    details,
    supportHubQueryKeys.addressSetups,
    supportHubQueryKeys.replyDestinations(id),
  ]) {
    if (queryClient.isFetching({ queryKey, exact: true }) === 0) {
      runDetached(queryClient.invalidateQueries({ queryKey, exact: true }));
    }
  }
}

export function useSupportAddressReview(setupId: string) {
  const queryKey = supportHubQueryKeys.addressReview(setupId);

  return readSupportLoad(
    useQuery({
      queryKey,
      queryFn: async ({ client, signal }) => {
        const review = await supportApiGet(
          setupPath(setupId, "review"),
          supportAddressReviewAnswer,
          signal,
        );

        if (review.allowed) {
          followReview(client, review);
        }

        return review;
      },
      ...useSupportReadOptions(queryKey),
      ...supportInboxRefresh,
    }),
  );
}

export function useForwardingConfirmation(setupId: string) {
  const queryKey = supportHubQueryKeys.addressConfirmation(setupId);

  return readSupportLoad(
    useQuery({
      queryKey,
      queryFn: async ({ signal }) =>
        await supportApiGet(
          setupPath(setupId, "confirmation"),
          forwardingConfirmationAnswer,
          signal,
        ),
      ...useSupportReadOptions(queryKey),
      ...supportInboxRefresh,
      gcTime: 0,
      refetchInterval: (query) =>
        supportInboxRefresh.refetchInterval(query) === false
          ? false
          : CODE_REFRESH_MS,
    }),
  );
}

export async function readAddressesAgain(queryClient: QueryClient) {
  await queryClient.invalidateQueries({
    queryKey: supportHubQueryKeys.addressSetups,
  });

  await new Promise<void>((resolve) => {
    notifyManager.schedule(resolve);
  });
}

function keepSetup(queryClient: QueryClient, setup: SupportAddressSetup) {
  queryClient.setQueryData<SupportAddressDetails>(
    supportHubQueryKeys.addressSetup(setup.id),
    (details) => (details?.allowed ? { ...details, setup } : details),
  );
}

function keepUnmet(
  queryClient: QueryClient,
  setupId: string,
  unmet: SupportAddressObstacle[],
) {
  queryClient.setQueryData<SupportAddressReview>(
    supportHubQueryKeys.addressReview(setupId),
    (review) => (review?.allowed ? { ...review, unmet } : review),
  );
}

function useSetupCommand<Input extends { readonly [key: string]: RouteBody }>(
  path: string,
  onSaved?: (setup: SupportAddressSetup) => void,
  onRefused?: (refusal: AddressRefusal | null) => void,
  superseded?: (input: Input) => boolean,
): RepeatableCommand<Input> {
  const queryClient = useQueryClient();

  return useRepeatableCommand({
    superseded,
    send: async (input: Input, requestId) =>
      await supportApiWrite(
        path,
        "POST",
        { ...input, requestId },
        supportAddressSetupAnswer,
      ),
    onDone: async (setup) => {
      keepSetup(queryClient, setup);
      await readAddressesAgain(queryClient);
      onSaved?.(setup);
    },
    onFailed: (failure) => {
      const refusal = readAddressRefusal(failure);

      if (refusal?.current) {
        keepSetup(queryClient, refusal.current);
      }

      onRefused?.(refusal);
      readAddressesAgain(queryClient).catch(globalThis.reportError);
    },
  });
}

export const useSaveAddressSetup = (
  onSaved: (setup: SupportAddressSetup) => void,
) => useSetupCommand<SaveAddressSetup>(SETUPS, onSaved);

type SetupStep = { expectedRevision: number };

export const useCancelAddressSetup = (setupId: string) =>
  useSetupCommand<SetupStep>(setupPath(setupId, "cancel"));

type RegisterAddress = SetupStep & { takesFromInboxId: string | null };

export const useRegisterAddress = (setupId: string) =>
  useSetupCommand<RegisterAddress>(setupPath(setupId, "register"));

function useInboxCommand<Input extends SetupStep>(
  setupId: string,
  step: "activate" | "older-mail",
  reviewedRevision?: number,
) {
  const queryClient = useQueryClient();

  return useSetupCommand<Input>(
    setupPath(setupId, step),
    () =>
      runDetached(
        queryClient.invalidateQueries({ queryKey: supportHubQueryKeys.root }),
      ),
    (refusal) => {
      if (refusal?.unmet) {
        keepUnmet(queryClient, setupId, refusal.unmet);
      }
    },
    ({ expectedRevision }) =>
      reviewedRevision !== undefined && reviewedRevision > expectedRevision,
  );
}

export const useActivateAddress = (
  setupId: string,
  reviewedRevision?: number,
) => useInboxCommand<SetupStep>(setupId, "activate", reviewedRevision);

type LetInOlderMail = SetupStep & { count: number; until: string };

export const useLetInOlderMail = (setupId: string, reviewedRevision: number) =>
  useInboxCommand<LetInOlderMail>(setupId, "older-mail", reviewedRevision);

export function useDomainCheck() {
  const queryClient = useQueryClient();

  return useMutation({
    gcTime: 0,
    mutationFn: async (domain: string) =>
      await supportApiWrite(
        DOMAIN_CHECK,
        "POST",
        { domain },
        receivingDomainAnswerSchema,
      ),
    onSuccess: async () => await readAddressesAgain(queryClient),
  });
}
