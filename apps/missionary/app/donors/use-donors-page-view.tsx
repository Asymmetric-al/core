"use client";

import { useMissionaryDonorRows } from "@asym/database/hooks";
import { invalidateSupabaseTableQuery } from "@asym/database/query-keys";
import { isWorkerRecordNotSetUpError } from "@asym/database/worker-record-state";
import { useAuth } from "@asym/lib/hooks";
import { useAskAgainWhile } from "@asym/lib/hooks/use-ask-again-while";
import { useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { toast } from "sonner";

import { insertDonorActivity } from "./donor-mutation-client";
import type { DonorActivityType } from "./donor-mutation-client";
import { filterAndSortDonors } from "./donors-list-model";
import type { SortOption } from "./donors-list-model";
import {
  applyDonorsStatFilter,
  createDefaultDonorsFilters,
  createDonorsPageSummary,
  formatDonorAddress,
  hasDonorsActiveFilters,
  removeTagSelection,
  toPartnerSafeDonor,
  toggleTagSelection,
} from "./donors-page-model";
import type {
  DonorsPageSummary,
  DonorsStatFilterType,
} from "./donors-page-model";

import type {
  Address,
  Activity,
  ActivityType,
  Donor,
  GiftType,
  RecurringDonation,
  RecurringStatus,
} from "./donor-types";
import type { SessionProfile } from "@asym/auth/session-profile";

type MissionaryDonorRow = NonNullable<
  ReturnType<typeof useMissionaryDonorRows>["data"]
>[number];

function isActivityType(value: string): value is ActivityType {
  switch (value) {
    case "gift":
    case "note":
    case "call":
    case "email":
    case "meeting":
    case "pledge_started":
    case "pledge_completed": {
      return true;
    }

    default: {
      return false;
    }
  }
}

function isGiftType(value: string): value is GiftType {
  switch (value) {
    case "Online":
    case "Check":
    case "Cash":
    case "Bank Transfer":
    case "Stock":
    case "In-Kind": {
      return true;
    }

    default: {
      return false;
    }
  }
}

function isRecurringStatus(value: string): value is RecurringStatus {
  switch (value) {
    case "active":
    case "completed":
    case "paused":
    case "cancelled": {
      return true;
    }

    default: {
      return false;
    }
  }
}

function toDonor(row: MissionaryDonorRow): Donor {
  const activities: Activity[] = row.activities.map((activity) => ({
    ...activity,
    type: isActivityType(activity.type) ? activity.type : "note",
    gift_type:
      activity.gift_type !== undefined && isGiftType(activity.gift_type)
        ? activity.gift_type
        : undefined,
  }));

  const recurring_donations: RecurringDonation[] = row.recurring_donations.map(
    (recurring) => ({
      ...recurring,
      status: isRecurringStatus(recurring.status)
        ? recurring.status
        : "cancelled",
    }),
  );

  return {
    ...row,
    activities,
    recurring_donations,
  };
}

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

  const [editDialogFor, setEditDialogFor] = React.useState<string | null>(null);
  const [isSavingNote, setIsSavingNote] = React.useState(false);
  const [refusedAt, setRefusedAt] = React.useState<number | null>(null);
  const { refetch: refetchDonors } = donorsQuery;

  const refusedNotSetUp = React.useCallback(() => {
    setRefusedAt(Date.now());
    refetchDonors().catch(() => undefined);
  }, [refetchDonors]);

  const firstReadRefused = isWorkerRecordNotSetUpError(donorsQuery.error);

  if (
    firstReadRefused &&
    (refusedAt === null || refusedAt < donorsQuery.dataUpdatedAt)
  ) {
    setRefusedAt(donorsQuery.dataUpdatedAt);
  }

  const notSetUp =
    (refusedAt !== null && donorsQuery.dataUpdatedAt <= refusedAt) ||
    firstReadRefused;

  useAskAgainWhile(notSetUp, donorsQuery.refetchInBackground);

  const donors = React.useMemo(
    () =>
      (donorsQuery.data ?? []).map((row) => toPartnerSafeDonor(toDonor(row))),
    [donorsQuery.data],
  );

  const error = donorsQuery.error ? donorsQuery.error.message : null;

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
    () => donors.find((d) => d.id === selectedDonorId) ?? null,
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

    if (noteSession && !isOpenFor(noteSession.donorId)) {
      setNoteSession(null);
    }

    if (editDialogFor && !isOpenFor(editDialogFor)) {
      setEditDialogFor(null);
    }
  }

  const activeNote =
    noteSession && isOpenFor(noteSession.donorId) ? noteSession : null;

  const copyToClipboard = React.useCallback((text: string, label: string) => {
    navigator.clipboard.writeText(text).catch(() => undefined);
    toast.success(`${label} copied to clipboard`);
  }, []);

  const selectDonorById = React.useCallback((id: string) => {
    setSelectedDonorId(id);
  }, []);

  const clearSelectedDonor = React.useCallback(() => {
    setSelectedDonorId(null);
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
      if (!selectedDonor || selectedDonor.is_anonymous) {
        return;
      }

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
      if (!selectedDonor || selectedDonor.is_anonymous) {
        return;
      }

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
      if (!selectedDonor || selectedDonor.is_anonymous) {
        return;
      }

      const donorId = selectedDonor.id;
      setNoteSession((previous) => ({
        ...noteSessionFor(previous, donorId),
        activityType,
      }));
    },
    [selectedDonor],
  );

  const handleAddNote = React.useCallback(async () => {
    if (!activeNote || !activeNote.text.trim()) {
      return;
    }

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
        handleRefreshDonors().catch(() => undefined);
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

  const openEditDialog = React.useCallback(() => {
    if (!selectedDonor || selectedDonor.is_anonymous) {
      return;
    }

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
