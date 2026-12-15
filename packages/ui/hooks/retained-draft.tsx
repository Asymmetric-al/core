"use client";

import { registerClientSessionCleanup } from "@asym/auth/client-session";
import { useAuth } from "@asym/auth/use-auth";
import { useFixedDocumentScope } from "@asym/database/document-scope";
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

type DraftEntry<Value> = { value: Value; revision: number; dirty: boolean };

type DraftUpdateOptions = { dirty?: boolean };

type DraftSaveOptions = { automatic?: boolean };

export type RetainedDraftSave<Value> = DraftEntry<Value> & {
  resource: string;
  automatic: boolean;
  isCurrent: () => boolean;
  canDispatch: () => boolean;
};

class DraftStore {
  private readonly entries = new Map<string, DraftEntry<unknown>>();
  private readonly saves = new Set<RetainedDraftSave<unknown>>();
  private readonly generations = new Map<string, number>();
  private readonly unreadable = new Set<string>();
  private readonly unwritable = new Set<string>();
  private readonly automaticBlocked = new Set<string>();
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
  read<Value>(resource: string) {
    if (!this.active || this.unreadable.has(resource)) {
      return null;
    }

    return (
      (this.entries.get(resource) as DraftEntry<Value> | undefined) ?? null
    );
  }
  update<Value>(
    resource: string,
    value: Value,
    options: DraftUpdateOptions = {},
  ): DraftEntry<Value> | null {
    if (!this.canWrite(resource)) {
      return null;
    }

    const dirty = options.dirty ?? true;

    const entry: DraftEntry<Value> = {
      value,
      revision: ++this.sequence,
      dirty,
    };

    this.entries.set(resource, entry);

    if (dirty) {
      this.automaticBlocked.delete(resource);
    }

    this.publish();

    return entry;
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
    if (!this.active) {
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
    resource: string,
    options: DraftSaveOptions = {},
  ): RetainedDraftSave<Value> | null {
    const entry = this.read<Value>(resource);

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
    };

    this.saves.add(save);
    this.publish();

    return save;
  }
  finishSave<Value>(
    save: RetainedDraftSave<Value>,
    saved: boolean,
    rebase?: (value: Value) => Value,
    options: { retain?: boolean } = {},
  ) {
    if (!this.saves.delete(save)) {
      return false;
    }

    const current = this.read<Value>(save.resource);

    const matches =
      saved && save.isCurrent() && current?.revision === save.revision;

    if (matches && options.retain) {
      this.entries.set(save.resource, {
        ...current,
        value: rebase ? rebase(current.value) : current.value,
        dirty: false,
      });
    } else if (matches) {
      this.entries.delete(save.resource);
    } else if (saved && save.isCurrent() && current) {
      this.entries.set(save.resource, {
        ...current,
        value: rebase ? rebase(current.value) : current.value,
        dirty: true,
      });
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
    sync();

    return () => {
      store.close();
      unsubscribe();
      unregister();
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
  const { user, profile, loading } = useAuth();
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
    <RetainedDraftProvider owner={owner}>{children}</RetainedDraftProvider>
  );
}

export function useRetainedDraft<Value>(resource: string) {
  const store = useContext(DraftContext);

  if (!store) {
    throw new Error("Retained drafts require a root RetainedDraftProvider");
  }

  useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);

  const update = useCallback(
    (value: Value, options?: DraftUpdateOptions) => {
      store.update(resource, value, options);
    },
    [store, resource],
  );

  const read = useCallback(
    () => store.read<Value>(resource)?.value ?? null,
    [store, resource],
  );

  const discard = useCallback(() => store.discard(resource), [store, resource]);

  const beginSave = useCallback(
    (options?: DraftSaveOptions) => store.beginSave<Value>(resource, options),
    [store, resource],
  );

  const finishSave = useCallback(
    (
      save: RetainedDraftSave<Value>,
      saved: boolean,
      rebase?: (value: Value) => Value,
      options?: { retain?: boolean },
    ) => store.finishSave(save, saved, rebase, options),
    [store],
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
