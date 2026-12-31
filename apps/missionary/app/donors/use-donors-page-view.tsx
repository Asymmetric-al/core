"use client";

import { isFinalAnswer } from "@asym/database/command-keys";
import { useMissionaryDonorRows } from "@asym/database/hooks";
import { readRefusalKind } from "@asym/database/load-failure";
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
    loadMoreFailed: boolean;
    isFetching: boolean;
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
    held: Donor | null;
    selectionRevision: number;
    selectById: (id: string) => void;
    clearSelection: () => void;
    hasMore: boolean;
    pageCount: number;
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
    retryRoster: () => Promise<void>;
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

type LastReadDonor = {
  profileId: string | null;
  donor: Donor;
  isHeld: boolean;
};

function currentOpenDonor(
  last: LastReadDonor | null,
  now: {
    readDonor: Donor | null;
    profileId: string | null;
    selectedDonorId: string | null;
    isSettled: boolean;
    isOutdated: boolean;
    paused: boolean;
  },
): LastReadDonor | null {
  const previous =
    last?.profileId === now.profileId && last.donor.id === now.selectedDonorId
      ? last
      : null;

  const remembered = now.isSettled && !now.paused ? null : previous?.donor;
  const donor = now.readDonor ?? remembered;

  if (!donor) {
    return null;
  }

  const isAnswered = now.readDonor !== null && !now.paused;

  const isHeld = now.isOutdated || (previous?.isHeld === true && !isAnswered);

  return previous?.donor === donor && previous.isHeld === isHeld
    ? previous
    : { profileId: now.profileId, donor, isHeld };
}

function useDonorsPageView(): DonorsPageViewModel {
  const { profile, loading: authLoading, readFailed } = useAuth();
  const queryClient = useQueryClient();
  // Gift Anonymity: missionary partner rows are server-redacted. Keep the
  // missionary donor query; do not switch this surface to a client-side live
  // collection of unredacted donor rows.
  const donorsQuery = useMissionaryDonorRows(profile?.id);

  const [selection, setSelectedDonorId] = React.useReducer(
    (previous: { id: string | null; revision: number }, id: string | null) => ({
      id,
      revision: previous.revision + 1,
    }),
    { id: null, revision: 0 },
  );

  const selectedDonorId = selection.id;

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

  const [roster, setRoster] = React.useState({
    profileId: profile?.id,
    rows: donorsQuery.data,
    leftOut: donorsQuery.leftOut,
    pages: donorsQuery.pageCount,
  });

  const { resetAfterRefusal, loadMore, refetch, refetchIfStale } = donorsQuery;

  const refusedNotSetUp = React.useCallback(() => {
    setRefusedAt(Date.now());
    resetAfterRefusal().catch(() => undefined);
  }, [resetAfterRefusal]);

  const firstReadRefused = isWorkerRecordNotSetUpError(donorsQuery.error);

  const nextPageToRestore =
    refusedAt !== null &&
    donorsQuery.dataUpdatedAt > refusedAt &&
    roster.profileId === profile?.id &&
    donorsQuery.pageCount < roster.pages &&
    donorsQuery.hasMore &&
    !donorsQuery.listChanged
      ? donorsQuery.pageCount + 1
      : null;

  const { isOutdated, loadMoreFailed } = donorsQuery;
  const canReadOn = !isOutdated && !loadMoreFailed;

  React.useEffect(() => {
    if (nextPageToRestore !== null && !donorsQuery.isFetching && canReadOn) {
      loadMore({ cancelRefetch: false }).catch(() => undefined);
    }
  }, [nextPageToRestore, donorsQuery.isFetching, canReadOn, loadMore]);

  if (
    firstReadRefused &&
    (refusedAt === null || refusedAt < donorsQuery.dataUpdatedAt)
  ) {
    setRefusedAt(donorsQuery.dataUpdatedAt);
  } else if (
    !firstReadRefused &&
    nextPageToRestore === null &&
    refusedAt !== null &&
    refusedAt < donorsQuery.dataUpdatedAt
  ) {
    setRefusedAt(null);
  }

  const notSetUp =
    nextPageToRestore !== null ||
    (refusedAt !== null && donorsQuery.dataUpdatedAt <= refusedAt) ||
    firstReadRefused;

  useAskAgainWhile(notSetUp, donorsQuery.refetchInBackground);

  const paused =
    notSetUp &&
    roster.profileId === profile?.id &&
    readRefusalKind(donorsQuery.error) === null;

  if (
    !paused &&
    (roster.profileId !== profile?.id || roster.rows !== donorsQuery.data)
  ) {
    setRoster({
      profileId: profile?.id,
      rows: donorsQuery.data,
      leftOut: donorsQuery.leftOut,
      pages: donorsQuery.pageCount,
    });
  }

  const rows = paused ? roster.rows : donorsQuery.data;
  const leftOutRows = paused ? roster.leftOut : donorsQuery.leftOut;
  const donors = React.useMemo(() => rows.map(toPartnerSafeDonor), [rows]);

  const error = donorsQuery.error ? donorsQuery.error.message : null;

  const handleRefreshDonors = React.useCallback(async () => {
    await Promise.all([
      invalidateSupabaseTableQuery(queryClient, "donors"),
      invalidateSupabaseTableQuery(queryClient, "donor_activities"),
      invalidateSupabaseTableQuery(queryClient, "donor_pledges"),
    ]);
  }, [queryClient]);

  const retryRoster = React.useCallback(async () => {
    await refetch({ cancelRefetch: false });
  }, [refetch]);

  const loadMoreDonors = React.useCallback(async () => {
    try {
      await loadMore({ cancelRefetch: false });
    } catch {
      toast.error("Could not load more partners. Please try again.");
    }
  }, [loadMore]);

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
    const leftOut = leftOutRows.find(isSelected);

    return (
      donors.find(isSelected) ?? (leftOut ? toPartnerSafeDonor(leftOut) : null)
    );
  }, [donors, leftOutRows, selectedDonorId]);

  const [lastRead, setLastRead] = React.useState<LastReadDonor | null>(null);

  const openDonor = currentOpenDonor(lastRead, {
    readDonor,
    profileId: profile?.id ?? null,
    selectedDonorId,
    isSettled: donorsQuery.isSettled,
    isOutdated,
    paused,
  });

  if (openDonor !== lastRead) {
    setLastRead(openDonor);
  }

  const openPartner = openDonor?.donor ?? null;
  const isHeld = openDonor?.isHeld ?? false;
  const selectedDonor = isHeld ? null : openPartner;
  const hidesPartner = notSetUp || isHeld;

  const updateAccess = usePartnerUpdateAccess({
    partner: openPartner,
    beginChange: donorsQuery.beginUpdateRemoval,
    onNotSetUp: refusedNotSetUp,
  });

  const sessionDonorId =
    openPartner && !getActivityUnavailableReason(openPartner)
      ? openPartner.id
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

  const isLoading = authLoading || (!notSetUp && donorsQuery.isLoading);

  const hasActiveFilters = hasDonorsActiveFilters({
    searchTerm,
    pledgeFilter,
  });

  return {
    profile,
    status: {
      isLoading,
      error,
      loadMoreFailed,
      isFetching: donorsQuery.isFetching,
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
      held: isHeld ? openPartner : null,
      selectionRevision: selection.revision,
      selectById: selectDonorById,
      clearSelection: clearSelectedDonor,
      hasMore: donorsQuery.hasMore && !isOutdated,
      pageCount: donorsQuery.pageCount,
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
      isOpen: (activeNote?.open ?? false) && !hidesPartner,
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
      isOpen: isOpenFor(editDialogFor) && !hidesPartner,
      open: openEditDialog,
      close: closeEditDialog,
    },
    updateAccess: {
      ...updateAccess,
      isOpen: updateAccess.isOpen && !hidesPartner,
    },
    actions: {
      refreshDonors: handleRefreshDonors,
      retryRoster,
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
