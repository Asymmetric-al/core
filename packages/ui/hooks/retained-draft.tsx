"use client";

import { registerClientSessionCleanup } from "@asym/auth/client-session";
import { useAuth } from "@asym/auth/use-auth";
import { useFixedDocumentScope } from "@asym/database/document-scope";
import {
  isSessionHeld,
  sessionHoldsBegun,
  watchSessionEnd,
} from "@asym/database/session-hold";
import { registerUnsavedWork } from "@asym/database/unsaved-work";
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";

import type { ReactNode } from "react";

export type RetainedDraftOwner = {
  userId: string;
  tenantId: string;
  contextId: string;
};

type DraftWrite<Value> = { value: Value; dirty: boolean };

type DraftEntry<Value> = DraftWrite<Value> & { revision: number };

type DraftUpdateOptions = { dirty?: boolean };

type DraftSaveOptions = { automatic?: boolean };

export type RetainedDraftSave<Value> = DraftEntry<Value> & {
  resource: string;
  automatic: boolean;
  isCurrent: () => boolean;
  canDispatch: () => boolean;
  metSessionEnd: () => boolean;
};

type DraftRevision = { dirty: boolean; revision: number };

export function createDraftResource<Value>(name: string) {
  const values = new WeakMap<DraftRevision, { value: Value }>();

  return {
    name,
    read: (revision: DraftRevision) => {
      const stored = values.get(revision);

      return stored ? { ...revision, value: stored.value } : null;
    },
    write: ({ value, ...revision }: DraftEntry<Value>) => {
      values.set(revision, { value });

      return revision;
    },
  };
}

type DraftResource<Value> = ReturnType<typeof createDraftResource<Value>>;

class DraftStore {
  private readonly entries = new Map<string, DraftRevision>();
  private readonly saves = new Set<RetainedDraftSave<unknown>>();
  private readonly generations = new Map<string, number>();
  private readonly unreadable = new Set<string>();
  private readonly unwritable = new Set<string>();
  private readonly automaticBlocked = new Set<string>();
  private readonly editedAfterHold = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private sequence = 0;
  private epoch = 0;
  private active: boolean;
  private readonly owned: boolean;
  private writable: boolean;

  constructor(owned: boolean, writable: boolean) {
    this.owned = owned;
    this.writable = writable;
    this.active = owned;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  };
  getVersion = () => this.version;
  isActive = () => this.active;
  canRead = (resource: string) => this.active && !this.unreadable.has(resource);
  canWrite = (resource: string) =>
    this.active &&
    this.writable &&
    !this.unreadable.has(resource) &&
    !this.unwritable.has(resource);
  canAutosave = (resource: string) =>
    this.canWrite(resource) && !this.automaticBlocked.has(resource);
  isDirty = (resource: string) => this.entries.get(resource)?.dirty ?? false;
  hasWork = () =>
    [...this.entries.values()].some((entry) => entry.dirty) ||
    this.saves.size > 0;
  private publish() {
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }

  activate() {
    this.active = this.owned;
  }
  close = () => {
    this.active = false;
    this.epoch += 1;
    this.entries.clear();
    this.saves.clear();
    this.publish();
  };
  captureCleanup = () => {
    const epoch = this.epoch;

    return () => {
      if (epoch !== this.epoch) {
        return false;
      }

      this.close();

      return true;
    };
  };
  setWritable(writable: boolean) {
    if (writable === this.writable) {
      return;
    }

    if (!writable) {
      for (const resource of this.entries.keys()) {
        this.automaticBlocked.add(resource);
        this.generations.set(
          resource,
          (this.generations.get(resource) ?? 0) + 1,
        );
      }
    }

    this.writable = writable;
    this.publish();
  }
  read<Value>(draft: DraftResource<Value>) {
    const revision = this.entries.get(draft.name);

    return revision && this.canRead(draft.name) ? draft.read(revision) : null;
  }
  update<Value>(draft: DraftResource<Value>, write: DraftWrite<Value>): void {
    const resource = draft.name;

    if (!this.canWrite(resource)) {
      return;
    }

    this.entries.set(
      resource,
      draft.write({ ...write, revision: ++this.sequence }),
    );

    if (write.dirty && !isSessionHeld()) {
      this.automaticBlocked.delete(resource);
      this.editedAfterHold.set(resource, sessionHoldsBegun());
    }

    this.publish();
  }
  discard(resource: string) {
    if (!this.active) {
      return;
    }

    this.entries.delete(resource);
    this.generations.set(resource, (this.generations.get(resource) ?? 0) + 1);
    this.publish();
  }
  revoke(resource: string, read: boolean) {
    if (!this.active || isSessionHeld()) {
      return;
    }

    this.unwritable.add(resource);
    this.automaticBlocked.add(resource);

    if (read) {
      this.discard(resource);
      this.unreadable.add(resource);

      for (const save of this.saves) {
        if (save.resource === resource) {
          this.saves.delete(save);
        }
      }
    } else {
      this.generations.set(resource, (this.generations.get(resource) ?? 0) + 1);
    }

    this.publish();
  }
  beginSave<Value>(
    draft: DraftResource<Value>,
    options: DraftSaveOptions = {},
  ): RetainedDraftSave<Value> | null {
    const resource = draft.name;
    const entry = this.read(draft);

    if (
      !entry ||
      !this.canWrite(resource) ||
      (options.automatic && !this.canAutosave(resource))
    ) {
      return null;
    }

    if (
      !options.automatic &&
      [...this.saves].some(
        (save) =>
          save.resource === resource && !save.automatic && save.isCurrent(),
      )
    ) {
      return null;
    }

    this.automaticBlocked.delete(resource);

    const epoch = this.epoch;
    const generation = this.generations.get(resource);

    const save = {
      ...entry,
      resource,
      automatic: options.automatic ?? false,
      isCurrent: () =>
        this.active &&
        epoch === this.epoch &&
        generation === this.generations.get(resource) &&
        !this.unreadable.has(resource),
      canDispatch: () => save.isCurrent() && this.canWrite(resource),
      metSessionEnd: watchSessionEnd(),
    };

    this.saves.add(save);
    this.publish();

    return save;
  }
  finishSave<Value>(
    draft: DraftResource<Value>,
    save: RetainedDraftSave<Value>,
    saved: boolean,
    rebase?: (value: Value) => Value,
    options: { retain?: boolean } = {},
  ) {
    if (draft.name !== save.resource || !this.saves.delete(save)) {
      return false;
    }

    if (
      !saved &&
      save.metSessionEnd() &&
      this.editedAfterHold.get(save.resource) !== sessionHoldsBegun()
    ) {
      this.automaticBlocked.add(save.resource);
    }

    const current = this.read(draft);

    const matches =
      saved && save.isCurrent() && current?.revision === save.revision;

    if (matches && !options.retain) {
      this.entries.delete(save.resource);
    } else if (saved && save.isCurrent() && current) {
      this.entries.set(
        save.resource,
        draft.write({
          ...current,
          value: rebase ? rebase(current.value) : current.value,
          dirty: !matches,
        }),
      );
    }

    this.publish();

    return matches;
  }
  isSaving(resource: string) {
    return [...this.saves].some(
      (save) => save.resource === resource && save.isCurrent(),
    );
  }
}

const DraftContext = createContext<DraftStore | null>(null);

const SessionPendingContext = createContext(false);

const SessionReadFailedContext = createContext(false);

export function useRetainedDraftSessionPending() {
  return useContext(SessionPendingContext);
}

export function useRetainedDraftSessionReadFailed() {
  return useContext(SessionReadFailedContext);
}

function OwnedDraftProvider({
  children,
  store,
  writable,
}: {
  children: ReactNode;
  store: DraftStore;
  writable: boolean;
}) {
  useLayoutEffect(() => {
    store.setWritable(writable);
  }, [store, writable]);
  useLayoutEffect(() => {
    store.activate();

    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };

    let listening = false;

    const sync = () => {
      const needed = store.hasWork();

      if (needed === listening) {
        return;
      }

      listening = needed;

      if (needed) {
        window.addEventListener("beforeunload", warn);
      } else {
        window.removeEventListener("beforeunload", warn);
      }
    };

    const unsubscribe = store.subscribe(sync);
    const unregister = registerClientSessionCleanup(store.captureCleanup);
    const forgetWork = registerUnsavedWork(store.hasWork);
    sync();

    return () => {
      store.close();
      unsubscribe();
      unregister();
      forgetWork();
      window.removeEventListener("beforeunload", warn);
    };
  }, [store]);

  return <DraftContext value={store}>{children}</DraftContext>;
}

export function RetainedDraftProvider({
  children,
  owner,
  writable = true,
}: {
  children: ReactNode;
  owner: RetainedDraftOwner | null;
  writable?: boolean;
}) {
  const ownerKey = owner
    ? JSON.stringify([owner.userId, owner.tenantId, owner.contextId])
    : null;

  const [scope, setScope] = useState(() => ({
    ownerKey,
    store: new DraftStore(ownerKey !== null, writable),
    subtreeKey: 0,
  }));

  if (scope.ownerKey !== ownerKey) {
    const firstOwner = scope.ownerKey === null && scope.subtreeKey === 0;
    setScope({
      ownerKey,
      store: new DraftStore(ownerKey !== null, writable),
      subtreeKey: firstOwner ? scope.subtreeKey : scope.subtreeKey + 1,
    });
  }

  return (
    <OwnedDraftProvider
      key={scope.subtreeKey}
      store={scope.store}
      writable={writable}
    >
      {children}
    </OwnedDraftProvider>
  );
}

/**
 * The page's tenant for drafts is the document scope
 * (`useFixedDocumentScope`), which every signed-in surface fixes: the tenant
 * in the page address in Mission Control and the missionary workspace, and
 * the portal's one donor row in the donor portal (`PortalDocument`; AL-2675).
 * The profile's tenant column is no authority and does not scope drafts.
 * Without a fixed scope, drafts are not owned.
 */
export function SessionRetainedDraftProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { user, profile, loading, readFailed } = useAuth();
  const documentScope = useFixedDocumentScope();

  const page = documentScope
    ? { userId: documentScope.userId, tenantId: documentScope.tenantId }
    : null;

  // Identity scopes memory; route/API policies own access. The page's tenant,
  // published for this same user, scopes it to one organization (AL-2675).
  const owner =
    !loading && user && profile && page?.userId === user.id
      ? { userId: user.id, tenantId: page.tenantId, contextId: profile.id }
      : null;

  return (
    <SessionPendingContext value={loading}>
      <SessionReadFailedContext value={readFailed}>
        <RetainedDraftProvider owner={owner}>{children}</RetainedDraftProvider>
      </SessionReadFailedContext>
    </SessionPendingContext>
  );
}

export function useRetainedDraft<Value>(draft: DraftResource<Value>) {
  const resource = draft.name;
  const store = useContext(DraftContext);

  if (!store) {
    throw new Error("Retained drafts require a root RetainedDraftProvider");
  }

  useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);

  const update = useCallback(
    (value: Value, options: DraftUpdateOptions = {}) =>
      store.update(draft, { value, dirty: options.dirty ?? true }),
    [store, draft],
  );

  const read = useCallback(
    () => store.read(draft)?.value ?? null,
    [store, draft],
  );

  const discard = useCallback(() => store.discard(resource), [store, resource]);

  const beginSave = useCallback(
    (options?: DraftSaveOptions) => store.beginSave(draft, options),
    [store, draft],
  );

  const finishSave = useCallback(
    (
      save: RetainedDraftSave<Value>,
      saved: boolean,
      rebase?: (value: Value) => Value,
      options?: { retain?: boolean },
    ) => store.finishSave(draft, save, saved, rebase, options),
    [store, draft],
  );

  const revokeWrite = useCallback(
    () => store.revoke(resource, false),
    [store, resource],
  );

  const revokeRead = useCallback(
    () => store.revoke(resource, true),
    [store, resource],
  );

  const isCurrent = useCallback(
    () => store.canRead(resource),
    [store, resource],
  );

  const readDirty = useCallback(
    () => store.isDirty(resource),
    [store, resource],
  );

  return {
    value: read(),
    read,
    update,
    discard,
    beginSave,
    finishSave,
    revokeWrite,
    revokeRead,
    dirty: store.isDirty(resource),
    readDirty,
    /** A session owns the drafts. Revoking a resource leaves this true. */
    active: store.isActive(),
    canRead: store.canRead(resource),
    canWrite: store.canWrite(resource),
    canAutosave: store.canAutosave(resource),
    isCurrent,
    isSaving: store.isSaving(resource),
  };
}
