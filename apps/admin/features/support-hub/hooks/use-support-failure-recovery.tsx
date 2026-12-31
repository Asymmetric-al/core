"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { QueryKey } from "@tanstack/react-query";
import * as React from "react";

import { forgetSupportConversation } from "../lib/forget-conversation";

export type SupportFailureKind =
  | "send-reply"
  | "save-draft"
  | "add-note"
  | "assign"
  | "set-status"
  | "toggle-label"
  | "snooze"
  | "run-macro";

export interface SupportFailureRecord {
  id: string;
  kind: SupportFailureKind;
  message: string;
  unknown?: boolean;
  conversationId: string | null;
  /** Re-runs the failed mutation; the banner's retry awaits it. */
  retry: () => Promise<void> | void;
  /** Set when the failure was reported. */
  occurredAt: string;
}

type FailureNotice = Omit<SupportFailureRecord, "retry">;

interface PendingAction {
  kind: SupportFailureKind;
  withdrawn: boolean;
  finish: () => void;
}

interface SupportFailureRecoveryContextValue {
  failure: SupportFailureRecord | null;
  report: (record: Omit<SupportFailureRecord, "id" | "occurredAt">) => void;
  clear: () => boolean;
  whenCleared: (listener: () => void) => () => void;
  begin: (
    conversationId: string,
    kind: SupportFailureKind,
  ) => Readonly<PendingAction> | null;
  pendingFor: (conversationId: string) => SupportFailureKind | undefined;
  withdraw: (conversationId: string) => void;
}

const SupportFailureRecoveryContext =
  React.createContext<SupportFailureRecoveryContextValue | null>(null);

interface ProviderProps {
  children: React.ReactNode;
}

function generateFailureId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }

  return `fail-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
}

/**
 * Owns the "last failed mutation" record, so a reporter (today only the
 * composer) and `<SupportFailureBanner />` share it without prop drilling.
 * Mounted inside `<SupportInbox />` alongside the palette and now providers.
 */
export function SupportFailureRecoveryProvider({ children }: ProviderProps) {
  const [failure, setFailure] = React.useState<FailureNotice | null>(null);
  const active = React.useRef<SupportFailureRecord | null>(null);
  const pending = React.useRef(new Map<string, PendingAction>());
  const onCleared = React.useRef<(() => void) | null>(null);

  const [actions, setActions] = React.useState<
    ReadonlyMap<string, PendingAction>
  >(() => new Map());

  const dismiss = React.useCallback((id: string) => {
    if (active.current?.id !== id) {
      return false;
    }

    active.current = null;
    setFailure(null);

    return true;
  }, []);

  const withdraw = React.useCallback(
    (conversationId: string) => {
      const action = pending.current.get(conversationId);

      if (action) {
        action.withdrawn = true;
      }

      if (active.current?.conversationId === conversationId) {
        dismiss(active.current.id);
      }
    },
    [dismiss],
  );

  const whenCleared = React.useCallback((listener: () => void) => {
    onCleared.current = listener;

    return () => {
      onCleared.current = null;
    };
  }, []);

  const value = React.useMemo<SupportFailureRecoveryContextValue>(
    () => ({
      failure: failure && {
        ...failure,
        retry: () =>
          active.current?.id === failure.id
            ? active.current.retry()
            : undefined,
      },
      report: ({ retry, ...record }) => {
        const next = {
          ...record,
          id: generateFailureId(),
          occurredAt: new Date().toISOString(),
        };

        active.current = { ...next, retry };
        setFailure(next);
      },
      clear: () => {
        if (!failure || !dismiss(failure.id)) {
          return false;
        }

        onCleared.current?.();

        return true;
      },
      whenCleared,
      pendingFor: (conversationId) => actions.get(conversationId)?.kind,
      begin: (conversationId, kind) => {
        if (pending.current.has(conversationId)) {
          return null;
        }

        const action: PendingAction = {
          kind,
          withdrawn: false,
          finish: () => {
            pending.current.delete(conversationId);
            setActions(new Map(pending.current));
          },
        };

        pending.current.set(conversationId, action);
        setActions(new Map(pending.current));

        return action;
      },
      withdraw,
    }),
    [actions, dismiss, failure, whenCleared, withdraw],
  );

  return (
    <SupportFailureRecoveryContext.Provider value={value}>
      {children}
    </SupportFailureRecoveryContext.Provider>
  );
}

export function useForgetSupportConversation() {
  const client = useQueryClient();
  const withdraw = React.use(SupportFailureRecoveryContext)?.withdraw;

  return (conversationId: string, answering?: QueryKey) => {
    withdraw?.(conversationId);
    forgetSupportConversation(client, conversationId, answering);
  };
}

export function useSupportFailureRecovery(): SupportFailureRecoveryContextValue {
  const value = React.use(SupportFailureRecoveryContext);

  if (!value) {
    throw new Error(
      "useSupportFailureRecovery must be used inside <SupportFailureRecoveryProvider />.",
    );
  }

  return value;
}
