"use client";

import { useMissionaryDonorRows } from "@asym/database/hooks";
import { invalidateSupabaseTableQuery } from "@asym/database/query-keys";
import { isWorkerRecordNotSetUpError } from "@asym/database/worker-record-state";
import { useAuth } from "@asym/lib/hooks";
import { useAskAgainWhile } from "@asym/lib/hooks/use-ask-again-while";
import { useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { toast } from "sonner";

import {
  insertDonorActivity,
  type DonorActivityType,
  updateDonorTags,
} from "./donor-mutation-client";
import { filterAndSortDonors, type SortOption } from "./donors-list-model";
import {
  applyDonorsStatFilter,
  createDefaultDonorsFilters,
  createDonorsPageSummary,
  createTagEditorDraft,
  formatDonorAddress,
  hasDonorsActiveFilters,
  removeTagSelection,
  toPartnerSafeDonor,
  toggleTagSelection,
  type DonorsPageSummary,
  type DonorsStatFilterType,
} from "./donors-page-model";
import {
  EMPTY_TAG_DRAFT,
  nextTagDraftOnDonorSelect,
  type DonorTagDraft,
} from "./tag-draft";

import type { Address, Donor } from "./donor-types";
import type { SessionProfile } from "@asym/auth/session-profile";

type DonorsPageViewModel = {
  profile: SessionProfile | null;
  status: {
    isLoading: boolean;
    error: string | null;
    notSetUp: boolean;
    refusedNotSetUp: () => void;
  };
  summary: DonorsPageSummary;
  tabs: {
    activeTab: string;
    setActiveTab: (value: string) => void;
  };
  donors: {
    all: Donor[];
    filtered: Donor[];
    selected: Donor | null;
    selectById: (id: string) => void;
    clearSelection: () => void;
    hasMore: boolean;
    isLoadingMore: boolean;
    loadMore: () => Promise<void>;
  };
  filters: {
    searchTerm: string;
    statusFilter: string;
    tagFilter: string[];
    pledgeFilter: string;
    hasActiveFilters: boolean;
    setSearchTerm: (value: string) => void;
    setStatusFilter: (value: string) => void;
    setPledgeFilter: (value: string) => void;
    toggleTag: (tagId: string) => void;
    removeTag: (tagId: string) => void;
    clearAll: () => void;
  };
  sorting: {
    sortBy: SortOption;
    sortAsc: boolean;
    setSortBy: (value: SortOption) => void;
    toggleSortAsc: () => void;
  };
  noteComposer: {
    isOpen: boolean;
    isSaving: boolean;
    noteInput: string;
    activityType: DonorActivityType;
    setNoteInput: (value: string) => void;
    setActivityType: (value: DonorActivityType) => void;
    open: (activityType?: DonorActivityType) => void;
    close: () => void;
    save: () => Promise<void>;
  };
  tagEditor: {
    isOpen: boolean;
    isSaving: boolean;
    selectedTags: string[];
    open: () => void;
    close: () => void;
    toggleTag: (tagId: string) => void;
    save: () => Promise<void>;
  };
  editDialog: {
    isOpen: boolean;
    open: () => void;
    close: () => void;
  };
  actions: {
    refreshDonors: () => Promise<void>;
    copyToClipboard: (text: string, label: string) => void;
    applyStatFilter: (filterType: DonorsStatFilterType) => void;
    formatAddress: (address: Address) => string[];
  };
};

type NoteSession = {
  donorId: string;
  open: boolean;
  text: string;
  activityType: DonorActivityType;
};

function noteSessionFor(
  previous: NoteSession | null,
  donorId: string,
): NoteSession {
  return previous?.donorId === donorId
    ? previous
    : { donorId, open: false, text: "", activityType: "note" };
}

function useDonorsPageView(): DonorsPageViewModel {
  const { profile, loading: authLoading } = useAuth();
  const queryClient = useQueryClient();
  // Gift Anonymity: missionary partner rows are server-redacted. Keep the
  // missionary donor query; do not switch this surface to a client-side live
  // collection of unredacted donor rows.
  const donorsQuery = useMissionaryDonorRows(profile?.id);
  const [selectedDonorId, setSelectedDonorId] = React.useState<string | null>(
    null,
  );
  const [searchTerm, setSearchTerm] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<string>("All");
  const [tagFilter, setTagFilter] = React.useState<string[]>([]);
  const [pledgeFilter, setPledgeFilter] = React.useState<string>("All");
  const [sortBy, setSortBy] = React.useState<SortOption>("last_gift");
  const [sortAsc, setSortAsc] = React.useState(false);
  const [activeTab, setActiveTab] = React.useState("overview");
  const [noteSession, setNoteSession] = React.useState<NoteSession | null>(
    null,
  );
  const [tagDialogFor, setTagDialogFor] = React.useState<string | null>(null);
  const [editDialogFor, setEditDialogFor] = React.useState<string | null>(null);
  const [tagDraft, setTagDraft] =
    React.useState<DonorTagDraft>(EMPTY_TAG_DRAFT);
  const [isSavingTags, setIsSavingTags] = React.useState(false);
  const [isSavingNote, setIsSavingNote] = React.useState(false);
  const [refusedAt, setRefusedAt] = React.useState<number | null>(null);
  const { refetch: refetchDonors } = donorsQuery;
  const refusedNotSetUp = React.useCallback(() => {
    setRefusedAt(Date.now());
    void refetchDonors();
  }, [refetchDonors]);
  const firstReadRefused = isWorkerRecordNotSetUpError(donorsQuery.error);
  if (
    firstReadRefused &&
    (refusedAt === null || refusedAt < donorsQuery.dataUpdatedAt)
  )
    setRefusedAt(donorsQuery.dataUpdatedAt);
  const notSetUp =
    (refusedAt !== null && donorsQuery.dataUpdatedAt <= refusedAt) ||
    firstReadRefused;
  useAskAgainWhile(notSetUp, () => refetchDonors({ cancelRefetch: false }));
  const donors = React.useMemo(
    () =>
      (donorsQuery.data ?? []).map((row) => toPartnerSafeDonor(row as Donor)),
    [donorsQuery.data],
  );
  const error =
    donorsQuery.error instanceof Error
      ? donorsQuery.error.message
      : donorsQuery.error
        ? String(donorsQuery.error)
        : null;
  const handleRefreshDonors = React.useCallback(async () => {
    await Promise.all([
      invalidateSupabaseTableQuery(queryClient, "donors"),
      invalidateSupabaseTableQuery(queryClient, "donor_activities"),
      invalidateSupabaseTableQuery(queryClient, "donor_pledges"),
    ]);
  }, [queryClient]);

  const loadMoreDonors = React.useCallback(async () => {
    try {
      await donorsQuery.loadMore();
    } catch {
      toast.error("Could not load more partners. Please try again.");
    }
  }, [donorsQuery]);

  const filteredDonors = React.useMemo(
    () =>
      filterAndSortDonors(donors, {
        searchTerm,
        statusFilter,
        tagFilter,
        pledgeFilter,
        sortBy,
        sortAsc,
      }),
    [
      donors,
      searchTerm,
      statusFilter,
      tagFilter,
      pledgeFilter,
      sortBy,
      sortAsc,
    ],
  );

  const selectedDonor = React.useMemo(
    () => donors.find((d) => d.id === selectedDonorId) || null,
    [donors, selectedDonorId],
  );

  const sessionDonorId =
    selectedDonor && !selectedDonor.is_anonymous ? selectedDonor.id : null;
  const isOpenFor = (donorId: string | null) =>
    donorId !== null && donorId === sessionDonorId;
  const [sessionsCheckedFor, setSessionsCheckedFor] = React.useState<
    string | null
  >(null);
  if (sessionsCheckedFor !== sessionDonorId) {
    setSessionsCheckedFor(sessionDonorId);
    if (noteSession && !isOpenFor(noteSession.donorId)) setNoteSession(null);
    if (tagDialogFor && !isOpenFor(tagDialogFor)) setTagDialogFor(null);
    if (editDialogFor && !isOpenFor(editDialogFor)) setEditDialogFor(null);
  }
  const activeNote =
    noteSession && isOpenFor(noteSession.donorId) ? noteSession : null;

  // Derive the new partner draft before rendering; preserve same-partner edits on refresh.
  const selectedTags =
    selectedDonor && tagDraft.donorId === selectedDonor.id
      ? tagDraft.tags
      : createTagEditorDraft(selectedDonor?.tags);

  const copyToClipboard = React.useCallback((text: string, label: string) => {
    navigator.clipboard.writeText(text);
    toast.success(`${label} copied to clipboard`);
  }, []);

  const selectDonorById = React.useCallback((id: string) => {
    setSelectedDonorId(id);
    setTagDraft((previous) => nextTagDraftOnDonorSelect(previous, id));
  }, []);

  const clearSelectedDonor = React.useCallback(() => {
    setSelectedDonorId(null);
    setTagDraft(EMPTY_TAG_DRAFT);
  }, []);

  const toggleFilterTag = React.useCallback((tagId: string) => {
    setTagFilter((prev) => toggleTagSelection(prev, tagId));
  }, []);

  const removeFilterTag = React.useCallback((tagId: string) => {
    setTagFilter((prev) => removeTagSelection(prev, tagId));
  }, []);

  const toggleSortAsc = React.useCallback(() => {
    setSortAsc((current) => !current);
  }, []);

  const openNoteComposer = React.useCallback(
    (nextActivityType?: DonorActivityType) => {
      if (!selectedDonor || selectedDonor.is_anonymous) return;
      const donorId = selectedDonor.id;
      setNoteSession((previous) => {
        const session = noteSessionFor(previous, donorId);
        return {
          ...session,
          open: true,
          activityType: nextActivityType ?? session.activityType,
        };
      });
    },
    [selectedDonor],
  );

  const closeNoteComposer = React.useCallback(() => {
    setNoteSession((previous) => previous && { ...previous, open: false });
  }, []);

  const setNoteInput = React.useCallback(
    (text: string) => {
      if (!selectedDonor || selectedDonor.is_anonymous) return;
      const donorId = selectedDonor.id;
      setNoteSession((previous) => ({
        ...noteSessionFor(previous, donorId),
        text,
      }));
    },
    [selectedDonor],
  );

  const setActivityType = React.useCallback(
    (activityType: DonorActivityType) => {
      if (!selectedDonor || selectedDonor.is_anonymous) return;
      const donorId = selectedDonor.id;
      setNoteSession((previous) => ({
        ...noteSessionFor(previous, donorId),
        activityType,
      }));
    },
    [selectedDonor],
  );

  const openTagEditor = React.useCallback(() => {
    if (!selectedDonor || selectedDonor.is_anonymous) return;
    const donorId = selectedDonor.id;
    setTagDraft((previous) =>
      previous.donorId === donorId
        ? previous
        : { donorId, tags: createTagEditorDraft(selectedDonor.tags) },
    );
    setTagDialogFor(donorId);
  }, [selectedDonor]);

  const closeTagEditor = React.useCallback(() => {
    setTagDraft(EMPTY_TAG_DRAFT);
    setTagDialogFor(null);
  }, []);

  const handleAddNote = React.useCallback(async () => {
    if (!activeNote || !activeNote.text.trim()) return;
    const { donorId, activityType, text } = activeNote;

    setIsSavingNote(true);
    try {
      const outcome = await insertDonorActivity({
        donorId,
        activityType,
        note: text.trim(),
      });
      if (outcome.ok) {
        toast.success("Activity logged successfully");
        setNoteSession((previous) =>
          previous?.donorId === donorId
            ? { ...previous, text: "", open: false }
            : previous,
        );
        void handleRefreshDonors();
      } else if (isWorkerRecordNotSetUpError(outcome)) {
        refusedNotSetUp();
      } else {
        toast.error("Failed to add activity");
        console.error(outcome.error);
      }
    } finally {
      setIsSavingNote(false);
    }
  }, [activeNote, handleRefreshDonors, refusedNotSetUp]);

  const handleSaveTags = React.useCallback(async () => {
    if (!selectedDonor || selectedDonor.is_anonymous) return;

    const donorId = selectedDonor.id;
    setIsSavingTags(true);
    try {
      const outcome = await updateDonorTags({
        donorId,
        tags: selectedTags,
      });
      if (outcome.ok) {
        toast.success("Tags updated successfully");
        setTagDialogFor((previous) => (previous === donorId ? null : previous));
        setTagDraft((previous) =>
          previous.donorId === donorId ? EMPTY_TAG_DRAFT : previous,
        );
        void handleRefreshDonors();
      } else if (isWorkerRecordNotSetUpError(outcome)) {
        refusedNotSetUp();
      } else {
        toast.error("Failed to update tags");
        console.error(outcome.error);
      }
    } finally {
      setIsSavingTags(false);
    }
  }, [selectedDonor, selectedTags, handleRefreshDonors, refusedNotSetUp]);

  const toggleTag = React.useCallback(
    (tagId: string) => {
      if (!selectedDonor) return;
      setTagDraft((previous) => ({
        donorId: selectedDonor.id,
        tags: toggleTagSelection(
          previous.donorId === selectedDonor.id
            ? previous.tags
            : selectedDonor.tags,
          tagId,
        ),
      }));
    },
    [selectedDonor],
  );

  const openEditDialog = React.useCallback(() => {
    if (!selectedDonor || selectedDonor.is_anonymous) return;
    setEditDialogFor(selectedDonor.id);
  }, [selectedDonor]);

  const closeEditDialog = React.useCallback(() => {
    setEditDialogFor(null);
  }, []);

  const applyStatFilter = React.useCallback(
    (filterType: DonorsStatFilterType) => {
      const nextFilterState = applyDonorsStatFilter(filterType);

      setSearchTerm(nextFilterState.searchTerm);
      setStatusFilter(nextFilterState.statusFilter);
      setTagFilter(nextFilterState.tagFilter);
      setPledgeFilter(nextFilterState.pledgeFilter);
      setSelectedDonorId(nextFilterState.selectedDonorId);
      setTagDraft(EMPTY_TAG_DRAFT);
    },
    [],
  );

  const clearAllFilters = React.useCallback(() => {
    const defaultFilters = createDefaultDonorsFilters();

    setStatusFilter(defaultFilters.statusFilter);
    setTagFilter(defaultFilters.tagFilter);
    setPledgeFilter(defaultFilters.pledgeFilter);
    setSearchTerm(defaultFilters.searchTerm);
  }, []);

  const isLoading = authLoading || donorsQuery.isLoading;

  const summary = React.useMemo(
    () => createDonorsPageSummary(donors),
    [donors],
  );

  const hasActiveFilters = hasDonorsActiveFilters({
    searchTerm,
    statusFilter,
    tagFilter,
    pledgeFilter,
  });

  return {
    profile,
    status: {
      isLoading,
      error,
      notSetUp,
      refusedNotSetUp,
    },
    summary,
    tabs: {
      activeTab,
      setActiveTab,
    },
    donors: {
      all: donors,
      filtered: filteredDonors,
      selected: selectedDonor,
      selectById: selectDonorById,
      clearSelection: clearSelectedDonor,
      hasMore: donorsQuery.hasMore,
      isLoadingMore: donorsQuery.isLoadingMore,
      loadMore: loadMoreDonors,
    },
    filters: {
      searchTerm,
      statusFilter,
      tagFilter,
      pledgeFilter,
      hasActiveFilters,
      setSearchTerm,
      setStatusFilter,
      setPledgeFilter,
      toggleTag: toggleFilterTag,
      removeTag: removeFilterTag,
      clearAll: clearAllFilters,
    },
    sorting: {
      sortBy,
      sortAsc,
      setSortBy,
      toggleSortAsc,
    },
    noteComposer: {
      isOpen: (activeNote?.open ?? false) && !notSetUp,
      isSaving: isSavingNote,
      noteInput: activeNote?.text ?? "",
      activityType: activeNote?.activityType ?? "note",
      setNoteInput,
      setActivityType,
      open: openNoteComposer,
      close: closeNoteComposer,
      save: handleAddNote,
    },
    tagEditor: {
      isOpen: isOpenFor(tagDialogFor) && !notSetUp,
      isSaving: isSavingTags,
      selectedTags,
      open: openTagEditor,
      close: closeTagEditor,
      toggleTag,
      save: handleSaveTags,
    },
    editDialog: {
      isOpen: isOpenFor(editDialogFor) && !notSetUp,
      open: openEditDialog,
      close: closeEditDialog,
    },
    actions: {
      refreshDonors: handleRefreshDonors,
      copyToClipboard,
      applyStatFilter,
      formatAddress: formatDonorAddress,
    },
  };
}

const DonorsPageViewContext = React.createContext<DonorsPageViewModel | null>(
  null,
);

export function DonorsPageViewProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const view = useDonorsPageView();
  return (
    <DonorsPageViewContext.Provider value={view}>
      {children}
    </DonorsPageViewContext.Provider>
  );
}

export function useDonorsPageViewFields() {
  const view = React.use(DonorsPageViewContext);
  if (!view) {
    throw new Error(
      "useDonorsPageViewFields must be used within DonorsPageViewProvider",
    );
  }
  return view;
}
