"use client";

import { ownApiFetch } from "@asym/database/own-api";
import {
  watchSessionEnd,
  watchWaitingChange,
} from "@asym/database/session-hold";
import {
  answeredCode,
  isWorkerRecordNotSetUpError,
} from "@asym/database/worker-record-state";
import { useAskAgainWhile } from "@asym/lib/hooks/use-ask-again-while";
import { fetchResult, readErrorMessage } from "@asym/lib/http/fetch-result";
import {
  createDraftResource,
  useRetainedDraft,
  useRetainedDraftSessionPending,
  useRetainedDraftSessionReadFailed,
} from "@asym/ui/hooks";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryObserverResult } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";

import { hasProfileChanges } from "./profile-dirty-state";
import {
  asObject,
  asString,
  BIO_MAX_WORDS,
  countWords,
  initialProfile,
  isProfileJsonValue,
  mapApiProfileToProfileData,
  TAGLINE_MAX_LENGTH,
} from "./profile-model";

import type {
  PreviewMode,
  ProfileData,
  ProfileJsonObject,
  ValidationErrors,
} from "./profile-model";
import type * as React from "react";

type ProfilePageUiState = {
  isSaving: boolean;
  previewMode: PreviewMode;
  saveSuccess: boolean;
  validationErrors: ValidationErrors;
  rejectedSaveCount: number;
};

type ProfilePageUiAction =
  | { type: "SET_IS_SAVING"; payload: boolean }
  | {
      type: "SET_PREVIEW_MODE";
      payload: PreviewMode | ((prev: PreviewMode) => PreviewMode);
    }
  | { type: "SET_SAVE_SUCCESS"; payload: boolean }
  | {
      type: "SET_VALIDATION_ERRORS";
      payload:
        | ValidationErrors
        | ((prev: ValidationErrors) => ValidationErrors);
    }
  | { type: "REJECT_SAVE" };

function isPreviewModeUpdater(
  payload: PreviewMode | ((prev: PreviewMode) => PreviewMode),
): payload is (prev: PreviewMode) => PreviewMode {
  return typeof payload === "function";
}

function isValidationErrorsUpdater(
  payload: ValidationErrors | ((prev: ValidationErrors) => ValidationErrors),
): payload is (prev: ValidationErrors) => ValidationErrors {
  return typeof payload === "function";
}

function isValidationErrorField(
  field: keyof ProfileData,
): field is keyof ValidationErrors {
  switch (field) {
    case "firstName":
    case "lastName":
    case "phone":
    case "website":
    case "ministryFocus":
    case "bio": {
      return true;
    }

    case "avatarUrl":
    case "coverUrl":
    case "displayName":
    case "email":
    case "facebook":
    case "instagram":
    case "location":
    case "reviewState":
    case "revisionId":
    case "twitter":
    case "youtube": {
      return false;
    }

    default: {
      const exhaustive: never = field;

      return exhaustive;
    }
  }
}

function profilePageUiReducer(
  state: ProfilePageUiState,
  action: ProfilePageUiAction,
): ProfilePageUiState {
  switch (action.type) {
    case "SET_IS_SAVING": {
      return { ...state, isSaving: action.payload };
    }

    case "SET_PREVIEW_MODE": {
      const next = isPreviewModeUpdater(action.payload)
        ? action.payload(state.previewMode)
        : action.payload;

      return { ...state, previewMode: next };
    }

    case "SET_SAVE_SUCCESS": {
      return { ...state, saveSuccess: action.payload };
    }

    case "SET_VALIDATION_ERRORS": {
      const next = isValidationErrorsUpdater(action.payload)
        ? action.payload(state.validationErrors)
        : action.payload;

      return { ...state, validationErrors: next };
    }

    case "REJECT_SAVE": {
      return { ...state, rejectedSaveCount: state.rejectedSaveCount + 1 };
    }

    default: {
      return state;
    }
  }
}

const initialUiState: ProfilePageUiState = {
  isSaving: false,
  previewMode: "mobile",
  saveSuccess: false,
  validationErrors: {},
  rejectedSaveCount: 0,
};

function hasPersonalFieldChanges(
  snapshot: ProfileData,
  baseline: ProfileData,
): boolean {
  return (
    snapshot.firstName !== baseline.firstName ||
    snapshot.lastName !== baseline.lastName ||
    snapshot.location !== baseline.location ||
    snapshot.phone !== baseline.phone ||
    snapshot.facebook !== baseline.facebook ||
    snapshot.instagram !== baseline.instagram ||
    snapshot.twitter !== baseline.twitter ||
    snapshot.youtube !== baseline.youtube ||
    snapshot.website !== baseline.website
  );
}

function publicSubmitBlockReason(
  snapshot: ProfileData,
  baseline: ProfileData,
  canWrite: boolean,
  loaded: boolean,
): string | null {
  if (!canWrite) {
    return "Your giving page is read-only. Changes cannot be submitted.";
  }

  if (!loaded) {
    return "Wait for your profile to finish loading before submitting.";
  }

  if (baseline.reviewState === "submitted") {
    return "Your public profile is already waiting for review.";
  }

  if (baseline.reviewState === "approved") {
    return "Your public profile is already approved.";
  }

  if (
    !snapshot.displayName.trim() &&
    !snapshot.ministryFocus.trim() &&
    !snapshot.bio.trim() &&
    !snapshot.avatarUrl.trim()
  ) {
    return "Add a public display name, tagline, story, or photo before submitting for review.";
  }

  return null;
}

type ProfilePageViewModel = {
  isLoading: boolean;
  sessionReadFailed: boolean;
  /** A request for the saved profile is in flight, including a refetch. */
  isFetching: boolean;
  /** The load failed with nothing loaded, so there is nothing to edit. */
  fetchError: string | null;
  notSetUp: boolean;
  notSetUpTakesFocus: boolean;
  /** A refetch failed over a loaded profile, which stays editable. */
  refreshError: string | null;
  /** Requests the saved profile again after a failed load or refetch. */
  refetch: () => Promise<QueryObserverResult<ProfileData | null>>;
  profile: ProfileData;
  validationErrors: ValidationErrors;
  rejectedSaveCount: number;
  bioWordCount: number;
  initials: string;
  hasChanges: boolean;
  canRead: boolean;
  /** Read access ended in this session; false while no session has loaded. */
  readRevoked: boolean;
  canWrite: boolean;
  isSaving: boolean;
  isWithdrawing: boolean;
  saveSuccess: boolean;
  publicProfileNotice: string | null;
  withdrawNotice: string | null;
  previewMode: PreviewMode;
  setPreviewMode: (value: React.SetStateAction<PreviewMode>) => void;
  updateProfile: (field: keyof ProfileData, value: string) => void;
  handleSave: () => Promise<void>;
  handleSubmitPublicProfile: () => Promise<void>;
  handleWithdraw: () => Promise<void>;
  checkWithdrawStatus: () => Promise<void>;
  handleDiscard: () => void;
};

const profileDraft =
  createDraftResource<Partial<Omit<ProfileData, "email">>>(
    "missionary-profile",
  );

export function useProfilePageView(): ProfilePageViewModel {
  const [uiState, dispatch] = useReducer(profilePageUiReducer, initialUiState);

  const {
    isSaving,
    previewMode,
    saveSuccess,
    validationErrors,
    rejectedSaveCount,
  } = uiState;

  const setIsSaving = useCallback((value: boolean) => {
    dispatch({ type: "SET_IS_SAVING", payload: value });
  }, []);

  const setPreviewMode = useCallback(
    (value: React.SetStateAction<PreviewMode>) => {
      dispatch({ type: "SET_PREVIEW_MODE", payload: value });
    },
    [],
  );

  const setSaveSuccess = useCallback((value: boolean) => {
    dispatch({ type: "SET_SAVE_SUCCESS", payload: value });
  }, []);

  const setValidationErrors = useCallback(
    (value: React.SetStateAction<ValidationErrors>) => {
      dispatch({ type: "SET_VALIDATION_ERRORS", payload: value });
    },
    [],
  );

  const queryClient = useQueryClient();

  const {
    value: draft,
    read: readDraft,
    update: retainDraft,
    discard: discardDraft,
    beginSave,
    finishSave,
    active,
    canRead,
    canWrite,
    isCurrent,
    isSaving: retainedSaving,
    revokeRead,
    revokeWrite,
  } = useRetainedDraft(profileDraft);

  const sessionPending = useRetainedDraftSessionPending();
  const sessionReadFailed = useRetainedDraftSessionReadFailed();

  const profileQuery = useQuery<ProfileData | null>({
    queryKey: ["profile"],
    enabled: canRead,
    queryFn: async () => {
      const res = await ownApiFetch("/api/profile");
      let payload: ProfileJsonObject | null = null;

      try {
        const raw: unknown = await res.json();

        if (isProfileJsonValue(raw)) {
          payload = asObject(raw);
        }
      } catch {
        // Leave as null; we'll surface a generic error.
      }

      if (!isCurrent()) {
        return null;
      }

      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          revokeRead();
        }

        const message = asString(payload?.error);
        throw Object.assign(new Error(message || "Failed to load profile"), {
          status: res.status,
          code: answeredCode(payload),
        });
      }

      return payload && "profile" in payload
        ? mapApiProfileToProfileData(payload.profile)
        : null;
    },
    retry: false,
    refetchOnWindowFocus: false,
  });

  const { refetch: refetchProfile } = profileQuery;

  // The query cache is the saved baseline; `draft` holds only the user's
  // unsaved edits, so nothing has to be copied into state when data arrives.
  const originalProfile =
    (canRead ? profileQuery.data : null) ?? initialProfile;

  const profile = useMemo(
    () => ({ ...originalProfile, ...draft }),
    [originalProfile, draft],
  );

  const initials =
    (profile.firstName?.[0] || "") + (profile.lastName?.[0] || "");

  const bioWordCount = countWords(profile.bio);
  const hasChanges = hasProfileChanges(profile, originalProfile);

  // The page shows this inline as an alert, its one announcement: a toast
  // would read the same message out again on every failed load.
  let loadError: string | null = null;

  if (profileQuery.error) {
    loadError =
      profileQuery.error instanceof Error
        ? profileQuery.error.message
        : "Failed to load profile";
  }

  // A failed refetch keeps the loaded data, so the editor can stay.
  const loaded = profileQuery.data !== undefined;
  const fetchError = loaded ? null : loadError;
  const refreshError = loaded ? loadError : null;

  useEffect(() => {
    if (!saveSuccess) {
      return () => undefined;
    }

    const timeout = setTimeout(() => setSaveSuccess(false), 2000);

    return () => clearTimeout(timeout);
  }, [saveSuccess, setSaveSuccess]);

  const [notSetUpBySave, setNotSetUpBySave] = useState(false);
  const [refusedOnLoad, setRefusedOnLoad] = useState(false);
  const firstReadRefused = isWorkerRecordNotSetUpError(profileQuery.error);

  if (firstReadRefused && !loaded && !refusedOnLoad) {
    setRefusedOnLoad(true);
  }

  const notSetUp =
    canRead &&
    (notSetUpBySave || firstReadRefused || (refusedOnLoad && !loaded));

  const isLoading = canRead
    ? profileQuery.isPending && !notSetUp
    : sessionPending;

  const askWhileNotSetUp = useCallback(async () => {
    const answer = await refetchProfile();

    if (answer.isSuccess && answer.data !== null) {
      setNotSetUpBySave(false);
    }
  }, [refetchProfile]);

  useAskAgainWhile(notSetUp, askWhileNotSetUp);

  // The photo uploader calls `updateProfile(field, url); handleSave()` in one
  // event. Keep a live snapshot so save reads that pending edit instead of
  // the previous render's `profile` closure.
  const originalProfileRef = useRef(originalProfile);
  const profileRef = useRef(profile);
  const saveRequestIdRef = useRef(0);
  const saveAbortRef = useRef<AbortController | null>(null);
  const saveInFlightRef = useRef(false);
  const saveQueuedRef = useRef(false);
  const queuedSaveLapsedRef = useRef<() => boolean>(() => false);
  const saveCancelledRef = useRef(false);
  const queuedSubmitPublicRef = useRef(false);

  const [publicProfileNotice, setPublicProfileNotice] = useState<string | null>(
    null,
  );

  const [withdrawNotice, setWithdrawNotice] = useState<string | null>(null);
  const [isWithdrawing, setIsWithdrawing] = useState(false);
  const withdrawInFlightRef = useRef(false);
  useLayoutEffect(() => {
    originalProfileRef.current = originalProfile;
    profileRef.current = profile;
  }, [originalProfile, profile]);

  const validateProfile = useCallback(
    (data: ProfileData): boolean => {
      const errors: ValidationErrors = {};

      if (data.firstName && data.firstName.length > 50) {
        errors.firstName = "First name is too long (max 50 characters)";
      }

      if (data.lastName && data.lastName.length > 50) {
        errors.lastName = "Last name is too long (max 50 characters)";
      }

      if (data.phone && !/^[+\d\s()-]*$/.test(data.phone)) {
        errors.phone = "Please enter a valid phone number";
      }

      if (
        data.ministryFocus &&
        data.ministryFocus.length > TAGLINE_MAX_LENGTH
      ) {
        errors.ministryFocus = `Tagline is too long (max ${TAGLINE_MAX_LENGTH} characters)`;
      }

      if (data.bio) {
        const wordCount = countWords(data.bio);

        if (wordCount > BIO_MAX_WORDS) {
          errors.bio = `Please keep under ${BIO_MAX_WORDS} words (currently ${wordCount})`;
        }
      }

      if (
        data.website &&
        data.website.length > 0 &&
        !data.website.startsWith("http://") &&
        !data.website.startsWith("https://")
      ) {
        errors.website = "Website should start with http:// or https://";
      }

      setValidationErrors(errors);

      return Object.keys(errors).length === 0;
    },
    [setValidationErrors],
  );

  const updateProfile = useCallback(
    (field: keyof ProfileData, value: string) => {
      if (field === "email" || !canWrite) {
        return;
      }

      const next = { ...readDraft(), [field]: value };
      profileRef.current = { ...originalProfileRef.current, ...next };
      retainDraft(next, {
        dirty: hasProfileChanges(
          profileRef.current,
          originalProfileRef.current,
        ),
      });
      setSaveSuccess(false);

      if (isValidationErrorField(field) && validationErrors[field]) {
        setValidationErrors((prev) => ({ ...prev, [field]: undefined }));
      }
    },
    [
      canWrite,
      readDraft,
      retainDraft,
      setSaveSuccess,
      validationErrors,
      setValidationErrors,
    ],
  );

  const persistProfile = useCallback(
    async function runPersistProfile(submitPublic: boolean) {
      if (submitPublic) {
        const blockReason = publicSubmitBlockReason(
          profileRef.current,
          originalProfileRef.current,
          canWrite,
          loaded,
        );

        if (blockReason) {
          saveQueuedRef.current &&= saveInFlightRef.current;
          setPublicProfileNotice(blockReason);
          toast.error(blockReason);

          return;
        }
      }

      if (
        !canWrite ||
        !isCurrent() ||
        (retainedSaving && !saveInFlightRef.current)
      ) {
        return;
      }

      // Photo widgets call handleSave on upload without checking isSaving, so a
      // second save can start while the first PATCH is still in flight. The API
      // applies every truthy avatar/cover URL, so the slower first request can
      // write the previous photo after the UI has already toasted success.
      if (saveInFlightRef.current) {
        saveQueuedRef.current = true;
        queuedSaveLapsedRef.current = watchWaitingChange();

        if (submitPublic) {
          queuedSubmitPublicRef.current = true;
        }

        return;
      }

      const initialSnapshot = profileRef.current;

      if (!validateProfile(initialSnapshot)) {
        saveQueuedRef.current = false;
        dispatch({ type: "REJECT_SAVE" });
        toast.error("Please fix the errors before saving");

        return;
      }

      saveInFlightRef.current = true;
      saveCancelledRef.current = false;
      setIsSaving(true);

      let pendingSubmitPublic = submitPublic;
      let submittedState: ProfileData["reviewState"] | null = null;
      let savedLatestRevision = false;
      let saveFailed = false;
      let restrictedNotice: string | null = null;
      setPublicProfileNotice(null);

      while (true) {
        const wasQueued = saveQueuedRef.current;

        const submitPublicProfile =
          pendingSubmitPublic || queuedSubmitPublicRef.current;

        pendingSubmitPublic = false;
        queuedSubmitPublicRef.current = false;
        saveQueuedRef.current = false;

        if (!isCurrent()) {
          break;
        }

        const save = beginSave();

        if (!save && !submitPublicProfile) {
          break;
        }

        if (wasQueued && queuedSaveLapsedRef.current()) {
          if (save) {
            finishSave(save, false);
          }

          break;
        }

        // The provider revision survives route eviction; the old mount's ref
        // can lag behind edits made by the remounted editor.
        const snapshot = save
          ? { ...profileRef.current, ...save.value }
          : profileRef.current;

        if (submitPublicProfile) {
          const blockReason = publicSubmitBlockReason(
            snapshot,
            originalProfileRef.current,
            canWrite,
            loaded,
          );

          if (blockReason) {
            if (save) {
              finishSave(save, false);
            }

            setPublicProfileNotice(blockReason);
            toast.error(blockReason);
            saveFailed = true;
            break;
          }
        }

        if (!validateProfile(snapshot)) {
          dispatch({ type: "REJECT_SAVE" });
          toast.error("Please fix the errors before saving");

          if (save) {
            finishSave(save, false);
          }

          saveFailed = true;
          break;
        }

        const controller = new AbortController();
        saveAbortRef.current = controller;
        const requestId = ++saveRequestIdRef.current;

        const publicOnlySubmit =
          submitPublicProfile &&
          (!save ||
            !hasPersonalFieldChanges(snapshot, originalProfileRef.current));

        const requestBody: {
          displayName: string;
          firstName?: string;
          lastName?: string;
          bio: string;
          tagline: string;
          location?: string;
          phone?: string;
          avatarUrl: string | null;
          socialLinks?: {
            facebook: string;
            instagram: string;
            twitter: string;
            youtube: string;
            website: string;
          };
          submitPublicProfile?: true;
        } = publicOnlySubmit
          ? {
              displayName: snapshot.displayName,
              bio: snapshot.bio,
              tagline: snapshot.ministryFocus,
              avatarUrl: snapshot.avatarUrl || null,
              submitPublicProfile: true,
            }
          : {
              displayName: snapshot.displayName,
              firstName: snapshot.firstName,
              lastName: snapshot.lastName,
              bio: snapshot.bio,
              tagline: snapshot.ministryFocus,
              location: snapshot.location,
              phone: snapshot.phone,
              avatarUrl: snapshot.avatarUrl || null,
              socialLinks: {
                facebook: snapshot.facebook,
                instagram: snapshot.instagram,
                twitter: snapshot.twitter,
                youtube: snapshot.youtube,
                website: snapshot.website,
              },
            };

        if (!publicOnlySubmit && submitPublicProfile) {
          requestBody.submitPublicProfile = true;
        }

        const metSessionEnd = watchSessionEnd();

        // fetchResult never throws, so no try/finally is needed here (the React
        // Compiler cannot lower those yet); HTTP error payloads arrive as data.
        const result = await fetchResult("/api/profile", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify(requestBody),
        });

        // Discard (and any other generation bump) always ends this drain.
        // Continuing here would flush a save the user just cancelled.
        if (
          requestId !== saveRequestIdRef.current ||
          !(save ? save.isCurrent() : isCurrent())
        ) {
          if (save) {
            finishSave(save, false);
          }

          break;
        }

        if (!result.ok) {
          if (save) {
            finishSave(save, false);
          }

          if (
            result.error.kind === "http" &&
            result.error.status === 401 &&
            !metSessionEnd()
          ) {
            revokeRead();
          }

          const errorCode =
            result.error.kind === "http"
              ? answeredCode(result.error.payload)
              : null;

          const isPublicProfileBlock =
            errorCode === "PROFILE_RESTRICTED" ||
            errorCode === "PROFILE_REVISION_PENDING_OTHER_AUTHOR";

          if (
            result.error.kind === "http" &&
            result.error.status === 403 &&
            !isPublicProfileBlock
          ) {
            revokeWrite();
          }

          if (
            result.error.kind === "network" &&
            result.error.cause instanceof Error &&
            result.error.cause.name === "AbortError"
          ) {
            break;
          }

          // Photo auto-save queues a follow-up instead of overlapping PATCHes.
          // If this attempt failed, still flush the latest snapshot so a later
          // cover/avatar upload is not dropped with the failed request.
          if (isWorkerRecordNotSetUpError(result.error)) {
            setNotSetUpBySave(true);
            saveFailed = true;
            break;
          }

          if (saveQueuedRef.current && !queuedSaveLapsedRef.current()) {
            continue;
          }

          const errorMessage =
            (result.error.kind === "http" &&
              readErrorMessage(result.error.payload)) ||
            "Failed to save profile";

          if (isPublicProfileBlock || submitPublicProfile) {
            setPublicProfileNotice(errorMessage);
          }

          console.error("Failed to save profile:", result.error);
          toast.error(errorMessage);
          saveFailed = true;
          break;
        }

        const rawBody: unknown = await result.response.json().catch(() => null);

        const body = isProfileJsonValue(rawBody) ? asObject(rawBody) : null;

        if (
          !(save ? save.isCurrent() : isCurrent()) ||
          requestId !== saveRequestIdRef.current
        ) {
          if (save) {
            finishSave(save, false);
          }

          break;
        }

        const saved =
          body !== null &&
          body.profile !== undefined &&
          body.profile !== null &&
          body.profile !== false &&
          body.profile !== "" &&
          body.profile !== 0
            ? mapApiProfileToProfileData(body.profile)
            : snapshot;

        const notice = asString(body?.public_profile_notice);

        if (notice) {
          restrictedNotice = notice;
        } else if (submitPublicProfile) {
          submittedState = saved.reviewState;
        }

        queryClient.setQueryData<ProfileData | null>(["profile"], saved);
        originalProfileRef.current = saved;
        savedLatestRevision = save ? finishSave(save, true) : true;

        if (!saveQueuedRef.current) {
          break;
        }
      }

      const restartQueued = saveCancelledRef.current && saveQueuedRef.current;
      saveQueuedRef.current = restartQueued;

      const restartSubmitPublic =
        restartQueued && queuedSubmitPublicRef.current;

      queuedSubmitPublicRef.current = false;
      saveInFlightRef.current = false;
      saveAbortRef.current = null;
      setIsSaving(false);

      if (restrictedNotice && !saveCancelledRef.current) {
        setPublicProfileNotice(restrictedNotice);
        toast.error(restrictedNotice);
      } else if (
        savedLatestRevision &&
        !saveFailed &&
        !saveCancelledRef.current
      ) {
        setSaveSuccess(true);

        if (submittedState === "approved") {
          toast.success("Public profile published");
        } else if (submittedState) {
          toast.success("Public profile submitted for review");
        } else {
          toast.success("Profile saved");
        }
      }

      if (restartQueued) {
        saveCancelledRef.current = false;
        runPersistProfile(restartSubmitPublic).catch(() => undefined);
      }
    },
    [
      beginSave,
      canWrite,
      finishSave,
      isCurrent,
      loaded,
      queryClient,
      retainedSaving,
      revokeRead,
      revokeWrite,
      setIsSaving,
      setSaveSuccess,
      validateProfile,
    ],
  );

  const handleSave = useCallback(() => persistProfile(false), [persistProfile]);

  const handleSubmitPublicProfile = useCallback(
    () => persistProfile(true),
    [persistProfile],
  );

  const handleWithdraw = useCallback(async () => {
    if (!canWrite || !isCurrent() || withdrawInFlightRef.current) {
      return;
    }

    const current = originalProfileRef.current;

    if (
      !current.revisionId ||
      (current.reviewState !== "submitted" &&
        current.reviewState !== "approved")
    ) {
      return;
    }

    const metSessionEnd = watchSessionEnd();
    withdrawInFlightRef.current = true;
    setIsWithdrawing(true);
    setWithdrawNotice(null);

    const result = await fetchResult("/api/profile/withdraw", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revisionId: current.revisionId }),
    });

    withdrawInFlightRef.current = false;
    setIsWithdrawing(false);

    if (!isCurrent()) {
      return;
    }

    if (!result.ok) {
      if (
        result.error.kind === "http" &&
        result.error.status === 401 &&
        !metSessionEnd()
      ) {
        revokeRead();

        return;
      }

      if (result.error.kind === "http" && result.error.status === 403) {
        revokeWrite();

        return;
      }

      if (isWorkerRecordNotSetUpError(result.error)) {
        setNotSetUpBySave(true);

        return;
      }

      const unconfirmed =
        result.error.kind === "network" ||
        (result.error.kind === "http" &&
          (answeredCode(result.error.payload) === "UNCONFIRMED" ||
            result.error.status === 502 ||
            result.error.status === 503 ||
            result.error.status === 504 ||
            (result.error.status >= 500 &&
              !readErrorMessage(result.error.payload))));

      if (unconfirmed) {
        setWithdrawNotice(
          "Couldn’t confirm whether your profile revision was withdrawn. Check your profile before trying again.",
        );

        return;
      }

      const errorMessage =
        (result.error.kind === "http" &&
          readErrorMessage(result.error.payload)) ||
        "Couldn’t withdraw your profile revision.";

      toast.error(errorMessage);

      return;
    }

    const withdrawn: ProfileData = {
      ...current,
      reviewState: "withdrawn",
      avatarUrl: "",
    };

    queryClient.setQueryData<ProfileData | null>(["profile"], withdrawn);
    originalProfileRef.current = withdrawn;
    toast.success("Profile revision withdrawn");
    refetchProfile().catch(() => undefined);
  }, [
    canWrite,
    isCurrent,
    queryClient,
    refetchProfile,
    revokeRead,
    revokeWrite,
  ]);

  const checkWithdrawStatus = useCallback(async () => {
    const refreshed = await refetchProfile();

    if (!isCurrent()) {
      return;
    }

    if (!refreshed.error) {
      setWithdrawNotice(null);
    }
  }, [isCurrent, refetchProfile]);

  const handleDiscard = useCallback(() => {
    saveCancelledRef.current = true;
    saveQueuedRef.current = false;
    queuedSubmitPublicRef.current = false;
    // Bump generation before abort so the in-flight PATCH cannot continue
    // this drain even if a later handleSave queues work during the abort.
    saveRequestIdRef.current += 1;
    saveAbortRef.current?.abort();
    saveAbortRef.current = null;
    setIsSaving(false);
    profileRef.current = originalProfileRef.current;
    discardDraft();
    setValidationErrors({});
    setPublicProfileNotice(null);
    toast.info("Changes discarded");
  }, [discardDraft, setIsSaving, setValidationErrors]);

  return {
    isLoading,
    sessionReadFailed: !canRead && sessionReadFailed,
    isFetching: profileQuery.isFetching,
    fetchError,
    notSetUp,
    notSetUpTakesFocus: notSetUpBySave,
    refreshError,
    refetch: refetchProfile,
    profile,
    validationErrors,
    rejectedSaveCount,
    bioWordCount,
    initials,
    hasChanges,
    canRead,
    // With no session, nothing can be read yet, but nothing was revoked.
    readRevoked: active && !canRead,
    canWrite,
    isSaving: isSaving || retainedSaving,
    isWithdrawing,
    saveSuccess,
    publicProfileNotice,
    withdrawNotice,
    previewMode,
    setPreviewMode,
    updateProfile,
    handleSave,
    handleSubmitPublicProfile,
    handleWithdraw,
    checkWithdrawStatus,
    handleDiscard,
  };
}
