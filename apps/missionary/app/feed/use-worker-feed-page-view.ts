"use client";

import { refreshPendingFollowRequestCount } from "@asym/database/hooks";
import { isWorkerRecordNotSetUpError } from "@asym/database/worker-record-state";
import { useAskAgainWhile } from "@asym/lib/hooks/use-ask-again-while";
import {
  fetchDecodedJsonResult,
  fetchResult,
} from "@asym/lib/http/fetch-result";
import { isPostContentEmpty } from "@asym/ui/components/shadcn/rich-text-editor";
import { createDraftResource, useRetainedDraft } from "@asym/ui/hooks";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";

import {
  boundLedger,
  followerResponse,
  postsResponse,
  recordDraftMove,
  rememberGone,
  holdsSavedWords,
  answeredWithRow,
  normalizeVisibility,
  placeSavedPost,
  typedPost,
} from "./feed-model";
import {
  boundRevision,
  savedAnswer,
  isHeldSave,
  writeExistingPost,
} from "./post-write-queue";

import type {
  DraftMove,
  FollowerRequest,
  Hold,
  Ledger,
  Post,
  PostStatus,
  SavedWords,
  Visibility,
  WorkerFeedUiState,
} from "./feed-model";
import type { MediaItem } from "@asym/database/types";
import type {
  FetchFailure,
  FetchJsonResult,
} from "@asym/lib/http/fetch-result";
import type { SetStateAction } from "react";

/** Keep console output an Error instance regardless of the failure kind. */
function toError(failure: FetchFailure): Error {
  if (failure.kind !== "http" && failure.cause instanceof Error) {
    return failure.cause;
  }

  return new Error(failure.message);
}

const PUBLISHED_FEED_ERROR = "Couldn’t load published updates";

function fetchFollowerRequests() {
  return fetchDecodedJsonResult(
    "/api/follower-requests?status=pending",
    (body) => followerResponse.parse(body),
  );
}

const OWN_POSTS_PAGE_SIZE = 100;

async function fetchOwnPosts(
  status: PostStatus,
  wanted: () => boolean,
): Promise<FetchJsonResult<{ posts: Post[] }>> {
  const posts: Post[] = [];
  const seen = new Set<string>();
  let offset = 0;

  for (;;) {
    const result = await fetchDecodedJsonResult(
      `/api/posts?status=${status}&scope=own&limit=${OWN_POSTS_PAGE_SIZE}&offset=${offset}`,
      (body) => postsResponse.parse(body),
    );

    if (!result.ok) {
      return result;
    }

    const page = result.data.posts ?? [];
    offset += page.length;

    for (const post of page) {
      if (!seen.has(post.id)) {
        seen.add(post.id);
        posts.push(post);
      }
    }

    if (page.length < OWN_POSTS_PAGE_SIZE || !wanted()) {
      return { ...result, data: { posts } };
    }
  }
}

type ReadStatus = Post["status"];

type WorkerFeedPageViewModel = {
  canRead: boolean;
  canWrite: boolean;
  postType: Post["post_type"];
  postTitle: string;
  postContent: Post["content"];
  activeTab: PostStatus;
  isLoading: boolean;
  isSaving: boolean;
  editingPostId: string | null;
  lastSaved: Date | null;
  postPrivacy: Visibility;
  selectedMedia: MediaItem[];
  isUploading: boolean;
  isLoadingRequests: boolean;
  setPostType: (value: SetStateAction<Post["post_type"]>) => void;
  setPostTitle: (value: SetStateAction<string>) => void;
  setPostContent: (value: SetStateAction<Post["content"]>) => void;
  setActiveTab: (value: SetStateAction<PostStatus>) => void;
  setEditingPostId: (value: SetStateAction<string | null>) => void;
  setPostPrivacy: (value: SetStateAction<Visibility>) => void;
  setSelectedMedia: (value: SetStateAction<MediaItem[]>) => void;
  posts: Post[];
  drafts: Post[];
  pendingRequests: FollowerRequest[];
  feedError: string | null;
  /** True when drafts couldn't be loaded (not the same as having none). */
  draftsError: boolean;
  /** True until drafts have loaded, so the tab never claims there are none. */
  isLoadingDrafts: boolean;
  /** Writing in the composer that leaving the page would lose. */
  hasUnsavedWriting: boolean;
  /** True when follow requests couldn't be loaded. */
  requestsError: boolean;
  notSetUp: boolean;
  notSetUpTakesFocus: boolean;
  reloadPosts: () => Promise<void>;
  reloadDrafts: () => Promise<void>;
  reloadRequests: () => Promise<void>;
  /** Another post the missionary asked to edit while writing unsaved work. */
  pendingEdit: Post | null;
  requestEditPost: (post: Post) => void;
  confirmEditPost: () => void;
  cancelEditPost: () => void;
  handlePost: (status?: PostStatus) => Promise<void>;
  handleEditDraft: (draft: Post) => void;
  cancelEditing: () => void;
  /** The update waiting for delete confirmation, if any. */
  pendingDelete: Post | null;
  isDeleting: boolean;
  /** Why the last delete failed, shown in the still-open confirmation. */
  deleteError: string | null;
  requestDeletePost: (postId: string) => void;
  cancelDeletePost: () => void;
  confirmDeletePost: () => Promise<void>;
  withdrawPost: (postId: string) => Promise<void>;
  handleResolveRequest: (id: string, approved: boolean) => Promise<void>;
  saveHold: { message: string; refreshing: boolean; changed: boolean } | null;
  refreshHeldUpdate: () => Promise<void>;
};

const HOLD_NOTICE =
  "Your last save went through. Refresh this update before you edit it again.";

const CHANGED_NOTICE =
  "This update changed while you were editing. Reload it before saving again.";

const REFRESH_FAILED = "Couldn’t refresh this update. Try again.";

const GONE_NOTICE =
  "That update isn’t on your page anymore. What you wrote is still here; saving it makes a new update.";

const UNCONFIRMED_NOTICE =
  "Couldn’t reach the server, so this save may not have gone through. What you wrote is still here.";

const SAVE_FAILED = "Couldn’t save your update. Try again.";

const REFRESH_REQUIRED =
  "Refresh this update before you save it. What you wrote is still here.";

function holdNotice(hold: Hold) {
  if (hold.changed) {
    return CHANGED_NOTICE;
  }

  return hold.refresh ? REFRESH_REQUIRED : HOLD_NOTICE;
}

function isConflict(error: FetchFailure) {
  return (
    error.kind === "http" &&
    error.status === 409 &&
    !isWorkerRecordNotSetUpError(error)
  );
}

const changedCreate = z.looseObject({ id: z.string().min(1) });

function changedCreateId(error: FetchFailure) {
  if (error.kind !== "http" || !isConflict(error)) {
    return null;
  }

  const parsed = changedCreate.safeParse(error.payload);

  return parsed.success ? parsed.data.id : null;
}

function isUnconfirmed(error: FetchFailure) {
  return (
    error.kind === "parse" ||
    (error.kind === "network" && !isHeldSave(error) && error.cause !== null)
  );
}

const feedLedger = createDraftResource<Ledger>("missionary-feed-ledger");

const emptyLedger: Ledger = { holds: {}, revisions: {}, gone: [] };

function without<Value>(record: Readonly<Record<string, Value>>, key: string) {
  return Object.fromEntries(
    Object.entries(record).filter(([name]) => name !== key),
  );
}

type ComposerDraft = Pick<
  WorkerFeedUiState,
  | "postType"
  | "postTitle"
  | "postContent"
  | "editingPostId"
  | "postPrivacy"
  | "selectedMedia"
>;

function isStateUpdater<T>(
  candidate: React.SetStateAction<T>,
): candidate is (prevValue: T) => T {
  return typeof candidate === "function";
}

const composerDraft = createDraftResource<ComposerDraft>(
  "missionary-feed-composer",
);

const emptyComposer: ComposerDraft = {
  postType: "Update",
  postTitle: "",
  postContent: "",
  editingPostId: null,
  postPrivacy: "public",
  selectedMedia: [],
};

function composerSnapshot(state: WorkerFeedUiState): ComposerDraft {
  return {
    postType: state.postType,
    postTitle: state.postTitle,
    postContent: state.postContent,
    editingPostId: state.editingPostId,
    postPrivacy: state.postPrivacy,
    selectedMedia: state.selectedMedia,
  };
}

const composerFields = new Set<keyof WorkerFeedUiState>([
  "postType",
  "postTitle",
  "postContent",
  "editingPostId",
  "postPrivacy",
  "selectedMedia",
]);

function refusedAsNotSetUp(error: FetchFailure) {
  return error.kind === "http" && isWorkerRecordNotSetUpError(error);
}

export function useWorkerFeedPageView(): WorkerFeedPageViewModel {
  const {
    value: retained,
    dirty: hasUnsavedWriting,
    read: readDraft,
    update: retainDraft,
    discard: discardDraft,
    beginSave,
    finishSave,
    canRead,
    canWrite,
    canAutosave,
    isCurrent,
    isSaving: retainedSaving,
    revokeRead,
    revokeWrite,
    readDirty,
  } = useRetainedDraft(composerDraft);

  const {
    value: ledgerValue,
    read: readLedgerValue,
    update: updateLedger,
  } = useRetainedDraft(feedLedger);

  const readLedger = useCallback(
    () => readLedgerValue() ?? emptyLedger,
    [readLedgerValue],
  );

  const changeLedger = useCallback(
    (change: (ledger: Ledger) => Ledger) =>
      updateLedger(change(readLedger()), { dirty: false }),
    [readLedger, updateLedger],
  );

  const createKeyOf = useCallback(() => {
    const kept = readLedger().createKey;

    if (kept) {
      return kept;
    }

    const createKey = crypto.randomUUID();
    changeLedger((ledger) => ({ ...ledger, createKey }));

    return createKey;
  }, [changeLedger, readLedger]);

  const dropCreateKey = useCallback(() => {
    if (readLedger().createKey !== undefined) {
      changeLedger((ledger) => ({ ...ledger, createKey: undefined }));
    }
  }, [changeLedger, readLedger]);

  const [uiState, setUiState] = useState<WorkerFeedUiState>({
    postType: "Update",
    postTitle: "",
    postContent: "",
    activeTab: "published",
    isLoading: true,
    isSaving: false,
    editingPostId: null,
    lastSaved: null,
    postPrivacy: "public",
    selectedMedia: [],
    isUploading: false,
    isLoadingRequests: true,
    ...retained,
  });

  const uiStateRef = useRef(uiState);
  const manualSaving = useRef(false);

  const [refreshing, setRefreshing] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const refreshingRef = useRef(refreshing);

  const markRefreshing = useCallback((postId: string, on: boolean) => {
    const next = new Set(refreshingRef.current);

    if (on) {
      next.add(postId);
    } else {
      next.delete(postId);
    }

    refreshingRef.current = next;
    setRefreshing(next);
  }, []);

  const holdOf = useCallback(
    (postId: string | null) =>
      postId ? readLedger().holds[postId] : undefined,
    [readLedger],
  );

  const setHold = useCallback(
    (postId: string, hold: Hold | null) =>
      changeLedger((ledger) => ({
        ...ledger,
        holds: hold
          ? { ...ledger.holds, [postId]: hold }
          : without(ledger.holds, postId),
        revisions: hold ? without(ledger.revisions, postId) : ledger.revisions,
      })),
    [changeLedger],
  );

  const generationsRef = useRef(new Map<string, number>());

  const bumpGeneration = useCallback((postId: string) => {
    generationsRef.current.set(
      postId,
      (generationsRef.current.get(postId) ?? 0) + 1,
    );
  }, []);

  const generationOf = useCallback(
    (postId: string) => generationsRef.current.get(postId) ?? 0,
    [],
  );

  const confirmRevision = useCallback(
    (postId: string, revision: string | null) => {
      bumpGeneration(postId);
      changeLedger((ledger) => ({
        ...ledger,
        holds: without(ledger.holds, postId),
        revisions: { ...ledger.revisions, [postId]: revision },
      }));
    },
    [bumpGeneration, changeLedger],
  );

  const revisionOf = useCallback(
    (postId: string): string | null | undefined => {
      const { revisions } = readLedger();

      return Object.hasOwn(revisions, postId) ? revisions[postId] : undefined;
    },
    [readLedger],
  );

  const isGone = useCallback(
    (postId: string) => readLedger().gone.includes(postId),
    [readLedger],
  );

  const markComposerUnsaved = useCallback(
    (postId: string) => {
      const current = readDraft();

      if (current?.editingPostId === postId) {
        retainDraft(current, { dirty: true });
      }
    },
    [readDraft, retainDraft],
  );

  const {
    postType,
    postTitle,
    postContent,
    activeTab,
    isLoading,
    isSaving,
    editingPostId,
    lastSaved,
    postPrivacy,
    selectedMedia,
    isUploading,
    isLoadingRequests,
  } = { ...uiState, ...emptyComposer, ...retained };

  const setUiField = useCallback(
    <K extends keyof WorkerFeedUiState>(
      key: K,
      value: React.SetStateAction<WorkerFeedUiState[K]>,
    ) => {
      if (composerFields.has(key) && !canWrite) {
        return;
      }

      const previous = {
        ...uiStateRef.current,
        ...emptyComposer,
        ...readDraft(),
      };

      const next = {
        ...previous,
        [key]: isStateUpdater(value) ? value(previous[key]) : value,
      };

      uiStateRef.current = next;

      if (composerFields.has(key)) {
        const snapshot = composerSnapshot(next);

        const emptied =
          snapshot.postTitle.trim().length === 0 &&
          isPostContentEmpty(snapshot.postContent ?? "") &&
          snapshot.selectedMedia.length === 0;

        const dirty =
          manualSaving.current ||
          snapshot.editingPostId !== null ||
          !emptied ||
          snapshot.postType !== emptyComposer.postType ||
          snapshot.postPrivacy !== emptyComposer.postPrivacy;

        retainDraft(snapshot, { dirty });

        if (emptied) {
          dropCreateKey();
        }
      }

      setUiState(next);
    },
    [canWrite, dropCreateKey, readDraft, retainDraft],
  );

  const setPostType = useCallback(
    (value: React.SetStateAction<Post["post_type"]>) =>
      setUiField("postType", value),
    [setUiField],
  );

  const setPostTitle = useCallback(
    (value: React.SetStateAction<string>) => setUiField("postTitle", value),
    [setUiField],
  );

  const setPostContent = useCallback(
    (value: React.SetStateAction<Post["content"]>) =>
      setUiField("postContent", value),
    [setUiField],
  );

  const setActiveTab = useCallback(
    (value: React.SetStateAction<PostStatus>) => setUiField("activeTab", value),
    [setUiField],
  );

  const setIsLoading = useCallback(
    (value: React.SetStateAction<boolean>) => setUiField("isLoading", value),
    [setUiField],
  );

  const setIsSaving = useCallback(
    (value: React.SetStateAction<boolean>) => setUiField("isSaving", value),
    [setUiField],
  );

  const setEditingPostId = useCallback(
    (value: React.SetStateAction<string | null>) =>
      setUiField("editingPostId", value),
    [setUiField],
  );

  const setLastSaved = useCallback(
    (value: React.SetStateAction<Date | null>) =>
      setUiField("lastSaved", value),
    [setUiField],
  );

  const setPostPrivacy = useCallback(
    (value: React.SetStateAction<Visibility>) =>
      setUiField("postPrivacy", value),
    [setUiField],
  );

  const setSelectedMedia = useCallback(
    (value: React.SetStateAction<MediaItem[]>) =>
      setUiField("selectedMedia", value),
    [setUiField],
  );

  const setIsLoadingRequests = useCallback(
    (value: React.SetStateAction<boolean>) =>
      setUiField("isLoadingRequests", value),
    [setUiField],
  );

  const publishedRequestSequenceRef = useRef(0);
  const draftReadRef = useRef(0);
  const draftReadsUnderWayRef = useRef(0);
  const draftMovesRef = useRef<DraftMove[]>([]);
  const [posts, setPosts] = useState<Post[]>([]);
  const [drafts, setDrafts] = useState<Post[]>([]);

  const moveDraft = useCallback(
    (postId: string, apply: (list: Post[]) => Post[]) => {
      draftMovesRef.current = recordDraftMove(
        draftMovesRef.current,
        { postId, read: draftReadRef.current, apply },
        draftReadsUnderWayRef.current,
      );
      setDrafts(apply);
    },
    [],
  );

  const placeDraft = useCallback(
    (row: Post, belongs: boolean) =>
      moveDraft(row.id, (list) => placeSavedPost(list, row, belongs)),
    [moveDraft],
  );

  const removeDraft = useCallback(
    (postId: string) =>
      moveDraft(postId, (list) => list.filter((post) => post.id !== postId)),
    [moveDraft],
  );

  const beginDraftRead = useCallback(() => {
    draftReadsUnderWayRef.current += 1;

    return ++draftReadRef.current;
  }, []);

  const endDraftRead = useCallback(() => {
    draftReadsUnderWayRef.current = Math.max(
      0,
      draftReadsUnderWayRef.current - 1,
    );

    if (draftReadsUnderWayRef.current === 0) {
      draftMovesRef.current = [];
    }
  }, []);

  const receiveDrafts = useCallback((rows: Post[], read: number) => {
    let next = rows;

    for (const move of draftMovesRef.current) {
      if (move.read >= read) {
        next = move.apply(next);
      }
    }

    return next;
  }, []);

  const [feedError, setFeedErrorState] = useState<string | null>(null);
  const feedErrorRef = useRef<string | null>(null);

  const setFeedError = useCallback((error: string | null) => {
    feedErrorRef.current = error;
    setFeedErrorState(error);
  }, []);

  const followerRequestSequence = useRef(0);
  const decidedRequests = useRef(new Set<string>());
  const [draftsError, setDraftsError] = useState(false);
  const [isLoadingDrafts, setIsLoadingDrafts] = useState(true);
  const [requestsError, setRequestsError] = useState(false);
  const [notSetUp, setNotSetUp] = useState(false);
  const [notSetUpTakesFocus, setNotSetUpTakesFocus] = useState(false);
  const notSetUpRef = useRef(false);
  const refusalRef = useRef(0);

  const markNotSetUp = useCallback((takesFocus: boolean) => {
    notSetUpRef.current = true;
    refusalRef.current += 1;

    if (takesFocus) {
      setNotSetUpTakesFocus(true);
    }

    setNotSetUp(true);
  }, []);

  const askedAfterRefusal = useCallback(
    () => (notSetUpRef.current ? refusalRef.current : null),
    [],
  );

  const answeredAfterRefusal = useCallback((asked: number | null) => {
    if (asked === null || asked !== refusalRef.current) {
      return;
    }

    notSetUpRef.current = false;
    setNotSetUpTakesFocus(false);
    setNotSetUp(false);
  }, []);

  const refusedWrite = useCallback(() => markNotSetUp(true), [markNotSetUp]);
  const [pendingEdit, setPendingEdit] = useState<Post | null>(null);

  const [followerRequests, setFollowerRequests] = useState<FollowerRequest[]>(
    [],
  );

  const pendingRequests = useMemo(
    () => followerRequests.filter((f) => f.status === "pending"),
    [followerRequests],
  );

  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deletionInFlight = useRef(false);

  // Requests go through the never-throwing fetch helpers, so no try/finally
  // is needed (the React Compiler cannot lower those yet). Every state
  // update happens after an await. `isLoading` and `isLoadingRequests`
  // start as true for the initial effect, so nothing is set synchronously
  // there. `reloadPosts` may flip `isLoading` before the published refetch.
  // Initial loads stay declared inside the effect so react-hooks/set-state-in-effect
  // does not treat hook-level callbacks as synchronous setState.
  const loadPosts = useCallback(
    async (status: PostStatus, takesFocus = true): Promise<boolean> => {
      const requestSequence =
        status === "published"
          ? ++publishedRequestSequenceRef.current
          : beginDraftRead();

      if (status === "published" && feedErrorRef.current !== null) {
        setIsLoading(true);
        setFeedError(null);
      }

      const wanted = () =>
        isCurrent() &&
        requestSequence ===
          (status === "published"
            ? publishedRequestSequenceRef.current
            : draftReadRef.current);

      const result = await fetchOwnPosts(status, wanted);

      if (!wanted()) {
        if (status === "draft") {
          endDraftRead();
        }

        return false;
      }

      if (result.ok) {
        if (status === "published") {
          setPosts(result.data.posts);
          setFeedError(null);
        } else {
          setDrafts(receiveDrafts(result.data.posts, requestSequence));
          setDraftsError(false);
        }
      } else {
        if (
          result.error.kind === "http" &&
          (result.error.status === 401 || result.error.status === 403)
        ) {
          revokeRead();
        }

        console.error("Failed to fetch posts:", toError(result.error));

        if (status === "published") {
          setPosts([]);
          setFeedError(PUBLISHED_FEED_ERROR);
        } else {
          if (refusedAsNotSetUp(result.error)) {
            markNotSetUp(takesFocus);
          }

          setDrafts([]);
          setDraftsError(true);
        }

        if (!refusedAsNotSetUp(result.error)) {
          toast.error("Could not load feed", { id: "worker-feed-load-error" });
        }
      }

      if (status === "published") {
        setIsLoading(false);
      } else {
        setIsLoadingDrafts(false);
        endDraftRead();
      }

      return result.ok;
    },
    [
      beginDraftRead,
      endDraftRead,
      isCurrent,
      markNotSetUp,
      receiveDrafts,
      revokeRead,
      setIsLoading,
      setFeedError,
    ],
  );

  const reloadPosts = useCallback(async () => {
    setIsLoading(true);
    await loadPosts("published");
  }, [loadPosts, setIsLoading]);

  const reloadDrafts = useCallback(async () => {
    setIsLoadingDrafts(true);
    await loadPosts("draft");
  }, [loadPosts]);

  const findStored = useCallback(async (postId: string, status: ReadStatus) => {
    const read = (which: ReadStatus) =>
      fetchDecodedJsonResult(
        `/api/posts?status=${which}&scope=own&id=${encodeURIComponent(postId)}&limit=1`,
        (body) => postsResponse.parse(body),
      );

    const first = await read(status);

    if (!first.ok) {
      return first;
    }

    const row = first.data.posts?.find((item) => item.id === postId);

    if (row) {
      return { ok: true as const, row };
    }

    const second = await read(status === "published" ? "draft" : "published");

    if (!second.ok) {
      return second;
    }

    return {
      ok: true as const,
      row: second.data.posts?.find((item) => item.id === postId),
    };
  }, []);

  const forget = useCallback(
    (postId: string) => {
      bumpGeneration(postId);
      changeLedger((ledger) => ({
        ...ledger,
        holds: without(ledger.holds, postId),
        revisions: without(ledger.revisions, postId),
        gone: rememberGone(ledger.gone, postId),
      }));
    },
    [bumpGeneration, changeLedger],
  );

  const lose = useCallback(
    (postId: string, fresh: boolean) => {
      forget(postId);

      if (fresh) {
        setPosts((prev) => prev.filter((item) => item.id !== postId));
      }

      removeDraft(postId);
      const current = readDraft();

      if (current?.editingPostId !== postId) {
        return;
      }

      setLastSaved(null);
      retainDraft({ ...current, editingPostId: null }, { dirty: true });
      toast.info(GONE_NOTICE);
    },
    [forget, removeDraft, readDraft, retainDraft, setLastSaved],
  );

  const confirmSaved = useCallback(
    async (
      postId: string,
      saved: SavedWords,
      refresh = false,
      bound?: string,
    ): Promise<string | null | undefined> => {
      const sequence = publishedRequestSequenceRef.current;
      const fresh = () => sequence === publishedRequestSequenceRef.current;
      const generation = generationOf(postId);
      const stored = await findStored(postId, saved.status);

      if (
        !isCurrent() ||
        generationOf(postId) !== generation ||
        isGone(postId) ||
        (refresh && readDraft()?.editingPostId !== postId)
      ) {
        return undefined;
      }

      const earlier = holdOf(postId);

      if (!stored.ok && refusedAsNotSetUp(stored.error)) {
        refusedWrite();

        if (!bound) {
          setHold(postId, earlier ?? { words: saved, changed: false });
        }

        return undefined;
      }

      if (!stored.ok && refresh && earlier) {
        toast.error(REFRESH_FAILED);

        return undefined;
      }

      if (!stored.ok) {
        const published = saved.status === "published";

        const standIn = (prev: Post[]) =>
          typedPost(
            prev.find((item) => item.id === postId),
            postId,
            saved,
            bound,
          );

        if (fresh()) {
          setPosts((prev) => placeSavedPost(prev, standIn(prev), published));
        }

        moveDraft(postId, (list) =>
          placeSavedPost(list, standIn(list), !published),
        );

        if (!bound) {
          setHold(postId, { words: saved, changed: false });
        }

        return bound;
      }

      const row = stored.row;

      if (!row) {
        lose(postId, fresh());

        return undefined;
      }

      const published = row.status === "published";

      if (fresh()) {
        setPosts((prev) => placeSavedPost(prev, row, published));
      }

      placeDraft(row, !published);

      if (bound ? row.updated_at === bound : holdsSavedWords(row, saved)) {
        if (bound) {
          return bound;
        }

        const revision = row.updated_at ?? null;
        confirmRevision(postId, revision);

        return revision;
      }

      setHold(postId, { words: saved, changed: true });
      markComposerUnsaved(postId);

      return undefined;
    },
    [
      confirmRevision,
      findStored,
      generationOf,
      holdOf,
      isCurrent,
      isGone,
      lose,
      markComposerUnsaved,
      moveDraft,
      placeDraft,
      readDraft,
      refusedWrite,
      setHold,
    ],
  );

  const receiveFollowerRequests = useCallback(
    (
      sequence: number,
      result: Awaited<ReturnType<typeof fetchFollowerRequests>>,
      source: "initial" | "manual" | "recovery",
    ): boolean => {
      if (!isCurrent() || sequence !== followerRequestSequence.current) {
        return false;
      }

      setIsLoadingRequests(false);

      if (result.ok) {
        setFollowerRequests(
          (result.data.requests ?? []).filter(
            (item) => !decidedRequests.current.has(item.id),
          ),
        );
        setRequestsError(false);
      } else {
        console.error(
          "Failed to fetch follower requests:",
          toError(result.error),
        );

        if (refusedAsNotSetUp(result.error)) {
          markNotSetUp(source === "manual");
        } else if (source === "initial") {
          toast.error("Could not load follower requests", {
            id: "worker-feed-follower-requests-load-error",
          });
        }

        setFollowerRequests([]);
        setRequestsError(true);
      }

      return result.ok;
    },
    [isCurrent, markNotSetUp, setIsLoadingRequests],
  );

  const loadFollowerRequests = useCallback(
    async (source: "manual" | "recovery" = "manual") => {
      const sequence = ++followerRequestSequence.current;

      return receiveFollowerRequests(
        sequence,
        await fetchFollowerRequests(),
        source,
      );
    },
    [receiveFollowerRequests],
  );

  const reloadRequests = useCallback(async () => {
    setIsLoadingRequests(true);
    await loadFollowerRequests();
  }, [loadFollowerRequests, setIsLoadingRequests]);

  const askWhileNotSetUp = useCallback(async () => {
    const asked = askedAfterRefusal();
    const requests = loadFollowerRequests("recovery");
    const sequence = followerRequestSequence.current;

    const [requestsRead, draftsRead] = await Promise.all([
      requests,
      loadPosts("draft", false),
    ]);

    if (
      !requestsRead ||
      !draftsRead ||
      !isCurrent() ||
      sequence !== followerRequestSequence.current
    ) {
      return;
    }

    answeredAfterRefusal(asked);

    if (!notSetUpRef.current && feedErrorRef.current !== null) {
      await loadPosts("published", false);
    }
  }, [
    answeredAfterRefusal,
    askedAfterRefusal,
    isCurrent,
    loadFollowerRequests,
    loadPosts,
  ]);

  useAskAgainWhile(notSetUp, askWhileNotSetUp);

  useEffect(() => {
    if (!canRead) {
      return () => undefined;
    }

    let cancelled = false;

    const loadInitialPosts = async (status: PostStatus) => {
      const requestSequence =
        status === "published"
          ? ++publishedRequestSequenceRef.current
          : beginDraftRead();

      const wanted = () =>
        !cancelled &&
        isCurrent() &&
        requestSequence ===
          (status === "published"
            ? publishedRequestSequenceRef.current
            : draftReadRef.current);

      const result = await fetchOwnPosts(status, wanted);

      if (!wanted()) {
        if (status === "draft") {
          endDraftRead();
        }

        return;
      }

      if (result.ok) {
        if (status === "published") {
          setPosts(result.data.posts);
          setFeedError(null);
        } else {
          setDrafts(receiveDrafts(result.data.posts, requestSequence));
          setDraftsError(false);
        }
      } else {
        if (
          result.error.kind === "http" &&
          (result.error.status === 401 || result.error.status === 403)
        ) {
          revokeRead();
        }

        console.error("Failed to fetch posts:", toError(result.error));

        if (status === "published") {
          setPosts([]);
          setFeedError(PUBLISHED_FEED_ERROR);
        } else {
          if (refusedAsNotSetUp(result.error)) {
            markNotSetUp(false);
          }

          setDrafts([]);
          setDraftsError(true);
        }

        if (!refusedAsNotSetUp(result.error)) {
          toast.error("Could not load feed", { id: "worker-feed-load-error" });
        }
      }

      if (status === "published") {
        setIsLoading(false);
      } else {
        setIsLoadingDrafts(false);
        endDraftRead();
      }
    };

    const loadInitialFollowerRequests = async () => {
      const sequence = ++followerRequestSequence.current;
      const result = await fetchFollowerRequests();

      if (!cancelled) {
        receiveFollowerRequests(sequence, result, "initial");
      }
    };

    loadInitialPosts("published").catch(() => undefined);
    loadInitialPosts("draft").catch(() => undefined);
    loadInitialFollowerRequests().catch(() => undefined);

    return () => {
      cancelled = true;
      followerRequestSequence.current += 1;
      publishedRequestSequenceRef.current += 1;
      draftReadRef.current += 1;
    };
  }, [
    beginDraftRead,
    canRead,
    endDraftRead,
    isCurrent,
    markNotSetUp,
    receiveDrafts,
    revokeRead,
    setIsLoading,
    receiveFollowerRequests,
    setFeedError,
  ]);

  const resetComposer = useCallback(() => {
    const open = readDraft()?.editingPostId;

    if (open) {
      bumpGeneration(open);
    }

    discardDraft();
    changeLedger((ledger) => boundLedger(ledger, null));
    const next = { ...uiStateRef.current, ...emptyComposer, lastSaved: null };
    uiStateRef.current = next;
    setUiState(next);
  }, [bumpGeneration, changeLedger, discardDraft, readDraft]);

  const holdWords = useCallback(
    (postId: string, words: SavedWords, changed: boolean, refresh = false) => {
      if (isGone(postId)) {
        return;
      }

      const nextHold: Hold = { words, changed };

      if (refresh) {
        nextHold.refresh = refresh;
      }

      setHold(postId, holdOf(postId) ?? nextHold);

      if (changed) {
        setHold(postId, { words, changed: true });
        markComposerUnsaved(postId);
      }
    },
    [holdOf, isGone, markComposerUnsaved, setHold],
  );

  const prepareSave = useCallback(
    (automatic = false) => {
      if (!canWrite || !isCurrent()) {
        return null;
      }

      if (!readDraft()) {
        retainDraft(composerSnapshot(uiStateRef.current));
      }

      return beginSave({ automatic });
    },
    [beginSave, canWrite, isCurrent, readDraft, retainDraft],
  );

  const handlePost = useCallback(
    async (status: PostStatus = "published") => {
      if (
        manualSaving.current ||
        !canWrite ||
        isPostContentEmpty(postContent ?? "")
      ) {
        return;
      }

      const openId = readDraft()?.editingPostId ?? editingPostId;
      const hold = holdOf(openId);

      if (hold) {
        toast.error(holdNotice(hold));

        return;
      }

      const save = prepareSave();

      if (!save) {
        return;
      }

      const snapshot = save.value;

      manualSaving.current = true;
      setIsSaving(true);

      const updates = {
        title: snapshot.postTitle,
        content: snapshot.postContent,
        post_type: snapshot.postType,
        visibility: snapshot.postPrivacy,
        status,
        media: snapshot.selectedMedia,
      };

      const editingId = snapshot.editingPostId;

      if (editingId) {
        bumpGeneration(editingId);
      }

      const result = editingId
        ? await writeExistingPost(
            editingId,
            updates,
            revisionOf(editingId),
            () => save.canDispatch() && !notSetUpRef.current,
            () => holdOf(editingId) !== undefined,
          )
        : await fetchDecodedJsonResult(
            "/api/posts",
            (body) => savedAnswer.parse(body),
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Idempotency-Key": createKeyOf(),
              },
              body: JSON.stringify(updates),
            },
          );

      if (!save.isCurrent()) {
        finishSave(save, false);
        manualSaving.current = false;
        setIsSaving(false);

        return;
      }

      if (result.ok) {
        dropCreateKey();
        const post = result.data.post;
        const bound = boundRevision(result.data);

        const confirmed =
          bound !== null && answeredWithRow(post) && post.updated_at === bound;

        if (bound) {
          confirmRevision(post.id, bound);
        }

        if (!confirmed) {
          await confirmSaved(post.id, updates, false, bound ?? undefined);
        }

        if (isGone(post.id)) {
          finishSave(save, false);
          manualSaving.current = false;
          setIsSaving(false);

          return;
        }

        const savedHold = holdOf(post.id);
        const held = savedHold !== undefined;

        const matched = finishSave(
          save,
          true,
          (current) => ({ ...current, editingPostId: post.id }),
          held ? { retain: true } : undefined,
        );

        if (savedHold?.changed) {
          markComposerUnsaved(post.id);
        }

        const wasPublished = posts.some((item) => item.id === post.id);
        const published = (post.status ?? status) === "published";

        if (confirmed) {
          setPosts((prev) => placeSavedPost(prev, post, published));
          placeDraft(post, !published);
        }

        if (held || notSetUpRef.current || published) {
          setLastSaved(null);
        }

        if (!held && !notSetUpRef.current) {
          if (published && !confirmed) {
            toast.success("Update saved");
          } else if (published && post.review_state === "submitted") {
            toast.success(
              wasPublished
                ? "Changes sent for review"
                : "Update sent for review",
            );
          } else if (published) {
            toast.success(wasPublished ? "Changes saved" : "Update published");
          } else {
            setLastSaved(matched ? new Date() : null);
            toast.success("Draft saved");
          }
        }

        if (matched && !held) {
          resetComposer();
        }
      } else {
        finishSave(save, false);
        const heldId = snapshot.editingPostId;

        const words: SavedWords = {
          title: snapshot.postTitle,
          content: snapshot.postContent,
          post_type: snapshot.postType,
          visibility: snapshot.postPrivacy,
          status,
          media: snapshot.selectedMedia,
        };

        const current = readDraft();

        const changedId =
          current?.editingPostId === null &&
          readLedger().createKey !== undefined
            ? changedCreateId(result.error)
            : null;

        if (
          result.error.kind === "http" &&
          result.error.status === 401 &&
          !save.metSessionEnd()
        ) {
          revokeRead();
        }

        if (refusedAsNotSetUp(result.error)) {
          refusedWrite();
        } else if (isHeldSave(result.error)) {
          if (heldId && !isGone(heldId)) {
            const existingHold = holdOf(heldId);
            holdWords(heldId, words, false);
            toast.error(existingHold ? holdNotice(existingHold) : HOLD_NOTICE);
          }
        } else if (isConflict(result.error) && heldId) {
          holdWords(heldId, words, true);
          toast.error(CHANGED_NOTICE);
        } else if (current && changedId) {
          dropCreateKey();
          retainDraft({ ...current, editingPostId: changedId });
          holdWords(changedId, words, true);
          toast.error(CHANGED_NOTICE);
        } else if (
          result.error.kind === "http" &&
          result.error.status === 403
        ) {
          revokeWrite();
          toast.error(
            "Your updates are read-only, so this wasn’t saved. Your draft is kept.",
          );
        } else if (isUnconfirmed(result.error)) {
          toast.error(UNCONFIRMED_NOTICE);
        } else if (
          result.error.kind !== "network" ||
          (result.error.cause !== null &&
            result.error.cause !== undefined &&
            result.error.cause !== false &&
            result.error.cause !== "" &&
            result.error.cause !== 0)
        ) {
          toast.error(SAVE_FAILED);
        }
      }

      manualSaving.current = false;
      setIsSaving(false);
    },
    [
      bumpGeneration,
      canWrite,
      confirmRevision,
      confirmSaved,
      createKeyOf,
      dropCreateKey,
      editingPostId,
      finishSave,
      holdOf,
      holdWords,
      isGone,
      markComposerUnsaved,
      placeDraft,
      prepareSave,
      readDraft,
      readLedger,
      refusedWrite,
      resetComposer,
      retainDraft,
      revisionOf,
      revokeRead,
      revokeWrite,
      postContent,
      posts,
      setIsSaving,
      setLastSaved,
    ],
  );

  // Autosave writes status "draft", so it only runs while editing an existing
  // draft; otherwise it would create drafts unasked or unpublish a post.
  const isEditingDraft =
    editingPostId !== null &&
    drafts.some((draft) => draft.id === editingPostId);

  // Unlike handlePost, autosave leaves the composer as it is.
  const autosaveDraft = useCallback(async () => {
    if (
      !editingPostId ||
      manualSaving.current ||
      !canAutosave ||
      notSetUpRef.current ||
      holdOf(editingPostId) !== undefined
    ) {
      return;
    }

    const save = prepareSave(true);

    if (!save) {
      return;
    }

    const snapshot = save.value;

    const words: SavedWords = {
      title: snapshot.postTitle,
      content: snapshot.postContent,
      post_type: snapshot.postType,
      visibility: snapshot.postPrivacy,
      status: "draft",
      media: snapshot.selectedMedia,
    };

    bumpGeneration(editingPostId);

    const result = await writeExistingPost(
      editingPostId,
      { ...words, autosave: true },
      revisionOf(editingPostId),
      () => save.canDispatch() && !notSetUpRef.current,
      () => holdOf(editingPostId) !== undefined,
    );

    if (!save.isCurrent() || !result.ok) {
      finishSave(save, false);

      if (!result.ok && save.isCurrent() && isHeldSave(result.error)) {
        holdWords(editingPostId, words, false, true);
      }

      if (!result.ok && save.isCurrent() && result.error.kind === "http") {
        if (result.error.status === 401 && !save.metSessionEnd()) {
          revokeRead();
        }

        if (result.error.status === 403) {
          revokeWrite();
        }

        if (refusedAsNotSetUp(result.error)) {
          refusedWrite();
        } else if (isConflict(result.error)) {
          holdWords(editingPostId, words, true);
        }
      }

      return;
    }

    const post = result.data.post;

    if (isGone(post.id)) {
      finishSave(save, false);

      return;
    }

    const bound = boundRevision(result.data);

    const confirmed =
      bound !== null && answeredWithRow(post) && post.updated_at === bound;

    if (bound) {
      confirmRevision(post.id, bound);
    }

    if (!confirmed) {
      await confirmSaved(post.id, words, false, bound ?? undefined);
    }

    const hold = holdOf(post.id);
    const matched = finishSave(save, true, undefined, { retain: true });

    if (hold?.changed) {
      markComposerUnsaved(post.id);
    }

    if (confirmed) {
      placeDraft(post, true);
    }

    setLastSaved(hold || notSetUpRef.current || !matched ? null : new Date());
  }, [
    bumpGeneration,
    canAutosave,
    confirmRevision,
    confirmSaved,
    finishSave,
    holdOf,
    holdWords,
    isGone,
    markComposerUnsaved,
    placeDraft,
    prepareSave,
    refusedWrite,
    revisionOf,
    revokeRead,
    revokeWrite,
    editingPostId,
    setLastSaved,
  ]);

  const autosaveInputsRef = useRef({
    postTitle,
    postType,
    postPrivacy,
    selectedMedia,
  });

  useEffect(() => {
    autosaveInputsRef.current = {
      postTitle,
      postType,
      postPrivacy,
      selectedMedia,
    };

    if (
      isPostContentEmpty(postContent ?? "") ||
      isSaving ||
      retainedSaving ||
      notSetUp ||
      !isEditingDraft ||
      !canAutosave
    ) {
      return () => undefined;
    }

    const timer = setTimeout(() => {
      autosaveDraft().catch(() => undefined);
    }, 30_000);

    return () => clearTimeout(timer);
  }, [
    autosaveDraft,
    canAutosave,
    isEditingDraft,
    isSaving,
    notSetUp,
    postContent,
    retainedSaving,
    postTitle,
    postType,
    postPrivacy,
    selectedMedia,
  ]);

  const handleEditDraft = (draft: Post) => {
    if (!canWrite || !isCurrent()) {
      return;
    }

    const previous = readDraft()?.editingPostId;

    if (previous && previous !== draft.id) {
      bumpGeneration(previous);
    }

    discardDraft();
    changeLedger((ledger) => boundLedger(ledger, draft.id));
    bumpGeneration(draft.id);

    if (draft.updated_at !== undefined || holdOf(draft.id) === undefined) {
      confirmRevision(draft.id, draft.updated_at ?? null);
    }

    if (!draft.updated_at) {
      setHold(draft.id, {
        words: {
          title: draft.title ?? null,
          content: draft.content,
          post_type: draft.post_type,
          visibility: draft.visibility,
          status: draft.status,
          media: draft.media ?? [],
        },
        changed: false,
        refresh: true,
      });
    }

    const composer = {
      postTitle: draft.title ?? "",
      postContent: draft.content,
      postType: draft.post_type,
      postPrivacy: normalizeVisibility(draft.visibility),
      selectedMedia: draft.media ?? [],
      editingPostId: draft.id,
    };

    const next = { ...uiStateRef.current, ...composer, lastSaved: null };
    uiStateRef.current = next;
    setUiState(next);
    retainDraft(composer, { dirty: false });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  // Opening a post replaces the composer, so unsaved writing is
  // confirmed first.
  const requestEditPost = (post: Post) => {
    if (readDirty()) {
      setPendingEdit(post);

      return;
    }

    handleEditDraft(post);
  };

  const refreshHeldUpdate = async () => {
    const postId = readDraft()?.editingPostId ?? editingPostId;
    const hold = holdOf(postId);

    if (!postId || !hold || refreshingRef.current.has(postId)) {
      return;
    }

    markRefreshing(postId, true);

    if (!hold.changed) {
      const revision = await confirmSaved(postId, hold.words, true);
      markRefreshing(postId, false);

      if (revision !== undefined) {
        toast.success("Update refreshed");
      }

      return;
    }

    const sequence = publishedRequestSequenceRef.current;
    const generation = generationOf(postId);
    const stored = await findStored(postId, hold.words.status);
    markRefreshing(postId, false);

    if (
      !isCurrent() ||
      generationOf(postId) !== generation ||
      isGone(postId) ||
      readDraft()?.editingPostId !== postId
    ) {
      return;
    }

    if (!stored.ok) {
      if (refusedAsNotSetUp(stored.error)) {
        refusedWrite();
      } else {
        toast.error(REFRESH_FAILED);
      }

      return;
    }

    const row = stored.row;

    if (!row) {
      lose(postId, sequence === publishedRequestSequenceRef.current);

      return;
    }

    const published = row.status === "published";

    if (sequence === publishedRequestSequenceRef.current) {
      setPosts((prev) => placeSavedPost(prev, row, published));
    }

    placeDraft(row, !published);
    requestEditPost(row);
  };

  const confirmEditPost = () => {
    if (pendingEdit) {
      handleEditDraft(pendingEdit);
    }

    setPendingEdit(null);
  };

  const cancelEditPost = () => setPendingEdit(null);

  const cancelEditing = resetComposer;

  const pendingDelete =
    [...posts, ...drafts].find((post) => post.id === pendingDeleteId) ?? null;

  const requestDeletePost = (postId: string) => {
    setDeleteError(null);
    setPendingDeleteId(postId);
  };

  // A delete under way can't be abandoned; the confirmation stays until it settles.
  const cancelDeletePost = () => {
    if (deletionInFlight.current) {
      return;
    }

    setDeleteError(null);
    setPendingDeleteId(null);
  };

  const confirmDeletePost = async () => {
    const postId = pendingDeleteId;

    if (!postId || deletionInFlight.current) {
      return;
    }

    deletionInFlight.current = true;
    setIsDeleting(true);
    setDeleteError(null);

    const result = await fetchResult(`/api/posts/${postId}`, {
      method: "DELETE",
    });

    deletionInFlight.current = false;
    setIsDeleting(false);

    if (!result.ok) {
      if (refusedAsNotSetUp(result.error)) {
        setPendingDeleteId(null);
        refusedWrite();

        return;
      }

      setDeleteError("Couldn’t delete that update. Try again.");

      return;
    }

    setPendingDeleteId(null);
    forget(postId);
    setPosts((prev) => prev.filter((p) => p.id !== postId));
    removeDraft(postId);

    if (editingPostId === postId) {
      cancelEditing();
    }

    toast.success("Update deleted");
  };

  const withdrawing = useRef(new Set<string>());

  const withdrawPost = async (postId: string) => {
    if (withdrawing.current.has(postId)) {
      return;
    }

    withdrawing.current.add(postId);

    try {
      const result = await fetchResult(`/api/posts/${postId}/withdraw`, {
        method: "POST",
      });

      if (!result.ok) {
        if (refusedAsNotSetUp(result.error)) {
          refusedWrite();
        } else {
          toast.error("Couldn’t withdraw that update. Try again.");
        }

        return;
      }

      setPosts((prev) =>
        prev.map((post) =>
          post.id === postId
            ? { ...post, review_state: "withdrawn", review_reason: null }
            : post,
        ),
      );
      toast.success("Update withdrawn");
      await loadPosts("published");
    } finally {
      withdrawing.current.delete(postId);
    }
  };

  const handleResolveRequest = async (id: string, approved: boolean) => {
    decidedRequests.current.add(id);
    setFollowerRequests((prev) => prev.filter((f) => f.id !== id));

    const result = await fetchResult(`/api/follower-requests/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: approved ? "approved" : "rejected" }),
    });

    if (result.ok) {
      Promise.resolve(refreshPendingFollowRequestCount()).catch(
        () => undefined,
      );
      toast.success(approved ? "Request accepted" : "Request declined");

      return;
    }

    decidedRequests.current.delete(id);

    if (refusedAsNotSetUp(result.error)) {
      refusedWrite();

      return;
    }

    const sequence = ++followerRequestSequence.current;
    const reread = await fetchFollowerRequests();
    receiveFollowerRequests(sequence, reread, "recovery");

    const answered =
      isCurrent() &&
      reread.ok &&
      !(reread.data.requests ?? []).some((item) => item.id === id);

    if (answered) {
      Promise.resolve(refreshPendingFollowRequestCount()).catch(
        () => undefined,
      );
      toast.info("That request was already answered.");
    } else {
      toast.error("Couldn’t update that request. Try again.");
    }
  };

  const heldUpdate = editingPostId
    ? (ledgerValue ?? emptyLedger).holds[editingPostId]
    : undefined;

  return {
    canRead,
    canWrite,
    postType,
    postTitle,
    postContent,
    activeTab,
    isLoading,
    isSaving: isSaving || retainedSaving,
    editingPostId,
    lastSaved: heldUpdate || notSetUp ? null : lastSaved,
    postPrivacy,
    selectedMedia,
    isUploading,
    isLoadingRequests,
    setPostType,
    setPostTitle,
    setPostContent,
    setActiveTab,
    setEditingPostId,
    setPostPrivacy,
    setSelectedMedia,
    posts: canRead ? posts : [],
    drafts: canRead ? drafts : [],
    pendingRequests,
    feedError,
    draftsError,
    isLoadingDrafts,
    hasUnsavedWriting,
    requestsError,
    notSetUp,
    notSetUpTakesFocus,
    reloadPosts,
    reloadDrafts,
    reloadRequests,
    pendingEdit,
    requestEditPost,
    confirmEditPost,
    cancelEditPost,
    handlePost,
    handleEditDraft,
    cancelEditing,
    pendingDelete,
    isDeleting,
    deleteError,
    requestDeletePost,
    cancelDeletePost,
    confirmDeletePost,
    withdrawPost,
    handleResolveRequest,
    saveHold:
      canWrite && heldUpdate
        ? {
            message: holdNotice(heldUpdate),
            refreshing: refreshing.has(editingPostId ?? ""),
            changed: heldUpdate.changed,
          }
        : null,
    refreshHeldUpdate,
  };
}
