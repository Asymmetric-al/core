"use client";

import { isFinalAnswer } from "@asym/database/command-keys";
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
  createDefaultDonorsFilters,
  formatDonorAddress,
  getActivityUnavailableReason,
  getEditUnavailableReason,
  hasDonorsActiveFilters,
  toPartnerSafeDonor,
} from "./donors-page-model";
import { usePartnerUpdateAccess } from "./use-partner-update-access";

import type { Address, Donor } from "./donor-types";
import type { PartnerUpdateAccess } from "./use-partner-update-access";
import type { SessionProfile } from "@asym/auth/session-profile";

async function writeClipboardText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch (error) {
    globalThis.reportError(error);
  }
}

type DonorsPageViewModel = {
  profile: SessionProfile | null;
  status: {
    isLoading: boolean;
    error: string | null;
    notSetUp: boolean;
    unavailable: boolean;
    sessionReadFailed: boolean;
    refusedNotSetUp: () => void;
  };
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
    listChanged: boolean;
    loadMore: () => Promise<void>;
  };
  filters: {
    searchTerm: string;
    pledgeFilter: string;
    hasActiveFilters: boolean;
    setSearchTerm: (value: string) => void;
    setPledgeFilter: (value: string) => void;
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
  updateAccess: PartnerUpdateAccess;
  actions: {
    refreshDonors: () => Promise<void>;
    copyToClipboard: (text: string, label: string) => void;
    showMonthlyPartners: () => void;
    formatAddress: (address: Address) => string[];
  };
};

type NoteSession = {
  donorId: string;
  draftId: string;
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
    : {
        donorId,
        draftId: crypto.randomUUID(),
        open: false,
        text: "",
        activityType: "note",
      };
}

function noteSessionAfterSave(
  current: NoteSession | null,
  sent: NoteSession,
): NoteSession | null {
  if (current?.draftId !== sent.draftId) {
    return current;
  }

  const next = { ...current, draftId: crypto.randomUUID() };

  return current.text === sent.text &&
    current.activityType === sent.activityType
    ? { ...next, text: "", open: false }
    : next;
}

type LastReadDonor = { profileId: string | null; donor: Donor };

function currentOpenDonor(
  last: LastReadDonor | null,
  now: {
    readDonor: Donor | null;
    profileId: string | null;
    selectedDonorId: string | null;
    isSettled: boolean;
  },
): LastReadDonor | null {
  const same =
    last?.profileId === now.profileId && last.donor.id === now.selectedDonorId;

  if (now.readDonor) {
    return same && last.donor === now.readDonor
      ? last
      : { profileId: now.profileId, donor: now.readDonor };
  }

  return same && !now.isSettled ? last : null;
}

function useDonorsPageView(): DonorsPageViewModel {
  const { profile, loading: authLoading, readFailed } = useAuth();
  const queryClient = useQueryClient();
  // Gift Anonymity: missionary partner rows are server-redacted. Keep the
  // missionary donor query; do not switch this surface to a client-side live
  // collection of unredacted donor rows.
  const donorsQuery = useMissionaryDonorRows(profile?.id);

  const [selectedDonorId, setSelectedDonorId] = React.useState<string | null>(
    null,
  );

  const [searchTerm, setSearchTerm] = React.useState("");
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
  const { refetch: refetchDonors, refetchIfStale } = donorsQuery;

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
    () => (donorsQuery.data ?? []).map((row) => toPartnerSafeDonor(row)),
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
        pledgeFilter,
        sortBy,
        sortAsc,
      }),
    [donors, searchTerm, pledgeFilter, sortBy, sortAsc],
  );

  const readDonor = React.useMemo(() => {
    const isSelected = (donor: { id: string }) => donor.id === selectedDonorId;
    const leftOut = donorsQuery.leftOut.find(isSelected);

    return (
      donors.find(isSelected) ?? (leftOut ? toPartnerSafeDonor(leftOut) : null)
    );
  }, [donors, donorsQuery.leftOut, selectedDonorId]);

  const [lastRead, setLastRead] = React.useState<LastReadDonor | null>(null);

  const openDonor = currentOpenDonor(lastRead, {
    readDonor,
    profileId: profile?.id ?? null,
    selectedDonorId,
    isSettled: donorsQuery.isSettled,
  });

  if (openDonor !== lastRead) {
    setLastRead(openDonor);
  }

  const selectedDonor = openDonor?.donor ?? null;

  const updateAccess = usePartnerUpdateAccess({
    partner: selectedDonor,
    beginChange: donorsQuery.beginUpdateRemoval,
    onNotSetUp: refusedNotSetUp,
  });

  const sessionDonorId =
    selectedDonor && !getActivityUnavailableReason(selectedDonor)
      ? selectedDonor.id
      : null;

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
    writeClipboardText(text).catch(() => undefined);
    toast.success(`${label} copied to clipboard`);
  }, []);

  const readAgainIfStale = React.useEffectEvent(() => {
    refetchIfStale().catch(() => undefined);
  });

  React.useEffect(() => {
    if (selectedDonorId) {
      readAgainIfStale();
    }
  }, [selectedDonorId]);

  const selectDonorById = React.useCallback((id: string) => {
    setSelectedDonorId(id);
  }, []);

  const clearSelectedDonor = React.useCallback(() => {
    setSelectedDonorId(null);
  }, []);

  const toggleSortAsc = React.useCallback(() => {
    setSortAsc((current) => !current);
  }, []);

  const openNoteComposer = React.useCallback(
    (nextActivityType?: DonorActivityType) => {
      if (!selectedDonor || getActivityUnavailableReason(selectedDonor)) {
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
      if (!selectedDonor || getActivityUnavailableReason(selectedDonor)) {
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
      if (!selectedDonor || getActivityUnavailableReason(selectedDonor)) {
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

    setIsSavingNote(true);

    try {
      const outcome = await insertDonorActivity({
        donorId: activeNote.donorId,
        activityType: activeNote.activityType,
        note: activeNote.text.trim(),
        idempotencyKey: activeNote.draftId,
      });

      if (outcome.ok) {
        toast.success("Activity logged successfully");
        setNoteSession((current) => noteSessionAfterSave(current, activeNote));
        handleRefreshDonors().catch(() => undefined);
      } else if (isWorkerRecordNotSetUpError(outcome)) {
        refusedNotSetUp();
      } else if (outcome.code === "idempotency_conflict") {
        toast.warning("An earlier version of this note was already saved.", {
          description: "Check the activity list before you save again.",
        });
        setNoteSession((current) =>
          current?.draftId === activeNote.draftId
            ? { ...current, draftId: crypto.randomUUID() }
            : current,
        );
        handleRefreshDonors().catch(() => undefined);
      } else if (
        outcome.status === undefined ||
        !isFinalAnswer(outcome.status)
      ) {
        toast.warning("The note may have been saved.", {
          description: "Check the activity list before you save again.",
        });
        handleRefreshDonors().catch(() => undefined);
        console.error(outcome.error);
      } else {
        toast.error("Failed to add activity");
        console.error(outcome.error);
      }
    } finally {
      setIsSavingNote(false);
    }
  }, [activeNote, handleRefreshDonors, refusedNotSetUp]);

  const openEditDialog = React.useCallback(() => {
    if (!selectedDonor || getEditUnavailableReason(selectedDonor)) {
      return;
    }

    setEditDialogFor(selectedDonor.id);
  }, [selectedDonor]);

  const closeEditDialog = React.useCallback(() => {
    setEditDialogFor(null);
  }, []);

  const showMonthlyPartners = React.useCallback(() => {
    setSearchTerm("");
    setPledgeFilter("Active");
    setSelectedDonorId(null);
  }, []);

  const clearAllFilters = React.useCallback(() => {
    const defaultFilters = createDefaultDonorsFilters();

    setPledgeFilter(defaultFilters.pledgeFilter);
    setSearchTerm(defaultFilters.searchTerm);
  }, []);

  const isLoading = authLoading || donorsQuery.isLoading;

  const hasActiveFilters = hasDonorsActiveFilters({
    searchTerm,
    pledgeFilter,
  });

  return {
    profile,
    status: {
      isLoading,
      error,
      notSetUp,
      unavailable: !authLoading && !profile?.id,
      sessionReadFailed: readFailed,
      refusedNotSetUp,
    },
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
      listChanged: donorsQuery.listChanged,
      loadMore: loadMoreDonors,
    },
    filters: {
      searchTerm,
      pledgeFilter,
      hasActiveFilters,
      setSearchTerm,
      setPledgeFilter,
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
    updateAccess: {
      ...updateAccess,
      isOpen: updateAccess.isOpen && !notSetUp,
    },
    actions: {
      refreshDonors: handleRefreshDonors,
      copyToClipboard,
      showMonthlyPartners,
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
