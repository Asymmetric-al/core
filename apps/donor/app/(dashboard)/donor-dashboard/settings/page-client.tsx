"use client";

import {
  buildDonorProfileSettingsPatch,
  buildProfileFormState,
} from "@asym/api/donor-portal/settings-patch";
import {
  useDonorPortalSnapshot,
  useUpdateDonorPortal,
} from "@asym/database/hooks";
import { readLoadFailure } from "@asym/database/load-failure";
import {
  custodyImagePath,
  custodyImageSource,
} from "@asym/database/media-address";
import { ownApiFetch } from "@asym/database/own-api";
import { watchWaitingChange } from "@asym/database/session-hold";
import { useAuth } from "@asym/lib/hooks/use-auth";
import { motion } from "@asym/lib/motion";
import { useWithinViewTransitionRouteLayer } from "@asym/lib/view-transitions";
import { ChangeEmailForm } from "@asym/ui/components/auth/change-email-form";
import { ChangePasswordForm } from "@asym/ui/components/auth/change-password-form";
import { CloseAccount } from "@asym/ui/components/auth/close-account";
import { SignOutOtherSessions } from "@asym/ui/components/auth/sign-out-other-sessions";
import { PageHeader } from "@asym/ui/components/page-header";
import { ImageUpload } from "@asym/ui/components/primitives/image-upload";
import { ReadOnlyField } from "@asym/ui/components/primitives/read-only-field";
import { SettingsCard, SettingsLayout } from "@asym/ui/components/settings";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Button } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Switch } from "@asym/ui/components/shadcn/switch";
import { TabsContent } from "@asym/ui/components/shadcn/tabs";
import {
  createDraftResource,
  useLoadRetry,
  useRetainedDraft,
} from "@asym/ui/hooks";
import { cn } from "@asym/ui/lib/utils";
import { Loader2, Lock, Mail, UserRound } from "lucide-react";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

type TabId = "profile" | "email" | "security";

const TABS: { id: TabId; label: string; icon: React.ElementType }[] = [
  { id: "profile", label: "Profile", icon: UserRound },
  { id: "email", label: "Email & privacy", icon: Mail },
  { id: "security", label: "Security", icon: Lock },
];

type ProfileFormFields = {
  avatarUrl: string;
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
};

const profileDraft =
  createDraftResource<Omit<ProfileFormFields, "email">>("donor-profile");

type TextField = keyof ProfileFormFields;

type NameError = { field: "firstName" | "lastName"; message: string };

function hasNumericStatus(error: unknown): error is Error & { status: number } {
  return (
    error instanceof Error &&
    "status" in error &&
    typeof error.status === "number"
  );
}

function hasNoEmailAddressCode(
  error: unknown,
): error is Error & { code: "no_email_address" } {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "no_email_address"
  );
}

function hasStringError(value: unknown): value is { error: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof value.error === "string"
  );
}

function hasStringUrl(value: unknown): value is { url: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "url" in value &&
    typeof value.url === "string"
  );
}

function TabLoading({ label }: { label: string }) {
  return (
    <div
      className="space-y-6"
      role="status"
      aria-busy="true"
      aria-label={label}
    >
      <Skeleton className="h-40 w-full rounded-xl" />
      <Skeleton className="h-80 w-full rounded-xl" />
    </div>
  );
}

type SettingsSnapshot = ReturnType<typeof useDonorPortalSnapshot>;

// Offline, a first load waits for the connection without fetching; it is
// still loading, not failed or empty.
function settingsLoading(snapshot: SettingsSnapshot) {
  return snapshot.isLoading || (snapshot.isPending && snapshot.isPaused);
}

type SaveTab = "profile" | "email";

const SAVED_REFRESH_FAILED_MESSAGE =
  "Saved, though the page couldn’t refresh your latest details.";

const NEWS_DESCRIPTION =
  "Stories, newsletters and the occasional appeal from the organization.";

const SHOW_NAME_DESCRIPTION =
  "Each gift you make while signed in starts with this choice, and you can change it at checkout. When your name is hidden, missionaries see “Anonymous partner”. Gifts you already gave, and monthly gifts you already started, keep their own choice: to hide or show your name on an earlier gift, ask your organization’s staff. It also applies to missionaries who added you as a partner before you gave to them, and to missionaries whose updates you ask to follow.";

const RECEIPTS_NOT_EMAILED =
  "Receipts are not emailed to you while your record is marked do-not-email. Turning this on removes that mark. You can still download your receipts.";

const SAVE_FAILED_MESSAGE = "Couldn’t save that change. Try again.";

const NO_EMAIL_ADDRESS_MESSAGE =
  "We can’t find one email address for your giving record, so this choice can’t be saved.";

type SettingsRetry = ReturnType<typeof useLoadRetry>;

type SettingsRetryState = {
  retry: SettingsRetry;
  keepFormOnRefreshError: boolean;
  refreshNotice: SettingsRetry | null;
  refreshFailedFor: SaveTab | null;
  beginSaveRefreshGuard: () => void;
  endSaveRefreshGuard: (refreshFailedFor?: SaveTab | null) => void;
};

const SettingsRetryContext = createContext<SettingsRetryState | null>(null);

// The tab panel a TabError, or its pressed Try again, is in.
function tabPanel(from: HTMLElement | null) {
  return from?.closest<HTMLElement>('[role="tabpanel"]');
}

// Try again for settings that failed to load. The profile and email tabs show
// the same settings, so they share one retry: a retry pressed in one tab is
// busy in the other too, and never runs twice. When the settings recover,
// however that happened, focus on a TabError stays in its tab panel instead
// of dropping to the page.
function SettingsRetryProvider({ children }: { children: React.ReactNode }) {
  const snapshot = useDonorPortalSnapshot();
  const [activeSaves, setActiveSaves] = useState(0);

  const [refreshFailedFor, setRefreshFailedFor] = useState<SaveTab | null>(
    null,
  );

  const { refetch } = snapshot;

  const recoveredAfterRefreshFailure =
    refreshFailedFor !== null &&
    activeSaves === 0 &&
    Boolean(snapshot.data) &&
    !snapshot.error &&
    !snapshot.isFetching;

  if (recoveredAfterRefreshFailure) {
    setRefreshFailedFor(null);
  }

  const snapshotErrorStatus = hasNumericStatus(snapshot.error)
    ? snapshot.error.status
    : null;

  const isAuthOrScopeRefusal =
    snapshotErrorStatus === 401 || snapshotErrorStatus === 403;

  const retainedRefreshError =
    readLoadFailure(snapshot.error, {
      hasRows: snapshot.data !== undefined,
    }).retained !== null;

  const keepFormOnRefreshError =
    Boolean(snapshot.data) &&
    !isAuthOrScopeRefusal &&
    (retainedRefreshError || activeSaves > 0 || refreshFailedFor !== null);

  const showRefreshNotice = retainedRefreshError && activeSaves === 0;

  const refreshNotice = useLoadRetry({
    error: showRefreshNotice && snapshot.error,
    loading: snapshot.isFetching,
    onRetry: () => refetch({ cancelRefetch: false }),
    landing: tabPanel,
  });

  const handleRetry = useCallback(() => {
    setRefreshFailedFor(null);

    return refetch();
  }, [refetch]);

  const retry = useLoadRetry({
    error:
      !snapshot.data?.profile ||
      !snapshot.data.donor ||
      (Boolean(snapshot.error) && !keepFormOnRefreshError),
    loading: settingsLoading(snapshot),
    onRetry: handleRetry,
    landing: tabPanel,
  });

  const beginSaveRefreshGuard = useCallback(() => {
    setActiveSaves((count) => count + 1);
  }, []);

  const endSaveRefreshGuard = useCallback((failedFor?: SaveTab | null) => {
    setActiveSaves((count) => Math.max(0, count - 1));

    if (failedFor !== undefined) {
      setRefreshFailedFor(failedFor);
    }
  }, []);

  const contextValue = useMemo(
    () => ({
      retry,
      keepFormOnRefreshError,
      refreshNotice: showRefreshNotice ? refreshNotice : null,
      refreshFailedFor,
      beginSaveRefreshGuard,
      endSaveRefreshGuard,
    }),
    [
      retry,
      keepFormOnRefreshError,
      showRefreshNotice,
      refreshNotice,
      refreshFailedFor,
      beginSaveRefreshGuard,
      endSaveRefreshGuard,
    ],
  );

  return (
    <SettingsRetryContext value={contextValue}>{children}</SettingsRetryContext>
  );
}

function useSettingsRetry(): SettingsRetryState {
  const state = useContext(SettingsRetryContext);

  if (!state) {
    throw new Error("Settings tabs need a SettingsRetryProvider.");
  }

  return state;
}

function SettingsRefreshNotice({
  retry: { failureView, ...retry },
  afterSave = false,
}: {
  retry: SettingsRetry;
  afterSave?: boolean;
}) {
  return (
    <div ref={failureView} className="flex flex-wrap items-center gap-2">
      {afterSave ? null : (
        <p
          key={retry.failedRetries}
          role="status"
          className="text-sm text-muted-foreground"
        >
          Your settings may be out of date. Refresh to check your current
          preferences.
        </p>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        focusableWhenDisabled
        disabled={retry.retrying}
        onClick={retry.retry}
      >
        {retry.retrying ? "Refreshing…" : "Refresh settings"}
      </Button>
    </div>
  );
}

function TabError({
  retry: { failureView, ...retry },
}: {
  retry: SettingsRetry;
}) {
  return (
    <Card ref={failureView}>
      <CardContent className="space-y-3 p-6">
        <p
          key={retry.failedRetries}
          role="alert"
          className="text-sm font-medium text-destructive"
        >
          We couldn’t load your settings.
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={retry.retrying}
          focusableWhenDisabled
          onClick={retry.retry}
        >
          {retry.retrying ? "Trying again…" : "Try again"}
        </Button>
      </CardContent>
    </Card>
  );
}

export async function uploadDonorAvatar(file: File): Promise<string> {
  const formData = new FormData();
  formData.append("file", file, file.name || "photo.webp");
  formData.append("bucket", "profiles");
  formData.append("path", "avatars");

  const response = await ownApiFetch("/api/upload/image", {
    method: "POST",
    body: formData,
  });

  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const message =
      hasStringError(body) && body.error.trim().length > 0
        ? body.error
        : "Upload failed.";

    throw new Error(message);
  }

  const canonical =
    hasStringUrl(body) && !body.url.includes("?")
      ? custodyImagePath(body.url)
      : null;

  if (!canonical) {
    throw new Error("Upload failed.");
  }

  return canonical;
}

function PhotoCard({
  avatarUrl,
  disabled,
  initials,
  onAvatarUrlChange,
}: {
  avatarUrl: string;
  disabled: boolean;
  initials: string;
  onAvatarUrlChange: (url: string) => void;
}) {
  const uploadRef = useRef<HTMLButtonElement>(null);
  const avatarSrc = custodyImageSource(avatarUrl) ?? (avatarUrl || undefined);

  return (
    <SettingsCard
      title="Photo"
      description="Shown on your donor account profile."
    >
      <div className="flex items-center gap-4">
        <Avatar className="size-16">
          <AvatarImage src={avatarSrc} alt="" />
          <AvatarFallback>{initials}</AvatarFallback>
        </Avatar>
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            JPG, PNG, WebP or GIF. Large files auto-optimized.
          </p>
          <div className="flex flex-wrap gap-2">
            <ImageUpload
              value={avatarUrl}
              onChange={onAvatarUrlChange}
              uploadFile={uploadDonorAvatar}
              path="avatars"
              aspect={1}
              disabled={disabled}
            >
              <Button ref={uploadRef} variant="outline" size="sm">
                {avatarUrl ? "Change photo" : "Upload photo"}
              </Button>
            </ImageUpload>
            {avatarUrl ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={() => {
                  onAvatarUrlChange("");
                  // Remove goes away with the photo; the upload button stays.
                  uploadRef.current?.focus();
                }}
              >
                Remove
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </SettingsCard>
  );
}

function DetailsCard({
  canWrite,
  errorMessage,
  form,
  nameError,
  onFieldChange,
  onSave,
  pending,
  saveStatusMessage,
  savedRefresh,
}: {
  canWrite: boolean;
  errorMessage: string | null;
  form: ProfileFormFields;
  nameError: NameError | null;
  onFieldChange: (key: TextField, value: string) => void;
  onSave: () => void;
  pending: boolean;
  saveStatusMessage: string;
  savedRefresh: SettingsRetry | null;
}) {
  const { user, loading } = useAuth();
  const formRef = useRef<HTMLFormElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const firstNameRef = useRef<HTMLInputElement>(null);
  const lastNameRef = useRef<HTMLInputElement>(null);
  const saveDisabled = pending || !canWrite;
  // Each failed save sets a new error, so focus returns to the field at fault.
  useEffect(() => {
    if (!nameError) {
      return;
    }

    (nameError.field === "firstName"
      ? firstNameRef
      : lastNameRef
    ).current?.focus();
  }, [nameError]);

  const firstNameError =
    nameError?.field === "firstName" ? nameError.message : null;

  const lastNameError =
    nameError?.field === "lastName" ? nameError.message : null;

  // A disabled submit button would drop focus to the page, so focus waits on
  // the form while the save runs and then returns to the button.
  useLayoutEffect(() => {
    if (saveDisabled) {
      if (document.activeElement === saveRef.current) {
        formRef.current?.focus({ preventScroll: true });
      }
    } else if (document.activeElement === formRef.current) {
      saveRef.current?.focus();
    }
  }, [saveDisabled]);

  const liveAnnouncement = pending ? "Saving…" : saveStatusMessage;

  return (
    <form
      ref={formRef}
      aria-label="Your details"
      noValidate
      tabIndex={-1}
      className="outline-none"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <SettingsCard
        title="Your details"
        description="Your name and contact details on your giving record."
        footer={
          <div className="flex w-full flex-col-reverse items-center justify-between gap-3 sm:flex-row">
            <p
              key={savedRefresh?.failedRetries ?? 0}
              role="status"
              aria-atomic="true"
              className="sr-only"
            >
              {liveAnnouncement}
            </p>
            <p
              role={errorMessage ? "alert" : undefined}
              className={cn(
                "text-sm",
                errorMessage ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {errorMessage ?? saveStatusMessage}
            </p>
            {savedRefresh ? (
              <SettingsRefreshNotice retry={savedRefresh} afterSave />
            ) : null}
            <Button ref={saveRef} type="submit" disabled={pending || !canWrite}>
              {pending ? (
                <Loader2 className="animate-spin" data-icon="inline-start" />
              ) : null}
              {pending ? "Saving…" : "Save changes"}
            </Button>
          </div>
        }
      >
        <FieldGroup>
          <div className="grid gap-4 pointer-coarse:max-sm:gap-y-2 md:grid-cols-2">
            <Field data-invalid={firstNameError ? true : undefined}>
              <FieldLabel htmlFor="settings-first-name">First name</FieldLabel>
              <Input
                ref={firstNameRef}
                id="settings-first-name"
                autoComplete="given-name"
                required
                maxLength={120}
                readOnly={!canWrite}
                aria-invalid={firstNameError ? true : undefined}
                aria-describedby={
                  firstNameError ? "settings-first-name-error" : undefined
                }
                value={form.firstName}
                onChange={(event) =>
                  onFieldChange("firstName", event.target.value)
                }
              />
              {firstNameError ? (
                <FieldError id="settings-first-name-error">
                  {firstNameError}
                </FieldError>
              ) : null}
            </Field>
            <Field data-invalid={lastNameError ? true : undefined}>
              <FieldLabel htmlFor="settings-last-name">Last name</FieldLabel>
              <Input
                ref={lastNameRef}
                id="settings-last-name"
                autoComplete="family-name"
                maxLength={120}
                readOnly={!canWrite}
                aria-invalid={lastNameError ? true : undefined}
                aria-describedby={
                  lastNameError ? "settings-last-name-error" : undefined
                }
                value={form.lastName}
                onChange={(event) =>
                  onFieldChange("lastName", event.target.value)
                }
              />
              {lastNameError ? (
                <FieldError id="settings-last-name-error">
                  {lastNameError}
                </FieldError>
              ) : null}
            </Field>
            <Field>
              <FieldLabel htmlFor="settings-phone">Phone</FieldLabel>
              <Input
                id="settings-phone"
                type="tel"
                autoComplete="tel"
                maxLength={80}
                readOnly={!canWrite}
                value={form.phone}
                onChange={(event) => onFieldChange("phone", event.target.value)}
              />
            </Field>
            <ReadOnlyField
              label="Sign-in email"
              value={user?.email || (loading ? "Loading…" : "Unavailable")}
              description="Change it under Security."
            />
          </div>
        </FieldGroup>
      </SettingsCard>
    </form>
  );
}

const SIGN_IN_ENDED =
  "Your sign-in has ended. Copy your changes, then sign in again.";

function ProfileTab() {
  const snapshot = useDonorPortalSnapshot();
  const update = useUpdateDonorPortal();

  const {
    retry,
    keepFormOnRefreshError,
    refreshNotice,
    refreshFailedFor,
    beginSaveRefreshGuard,
    endSaveRefreshGuard,
  } = useSettingsRetry();

  const retained = useRetainedDraft(profileDraft);

  const { revokeRead } = retained;

  const readStatus = hasNumericStatus(snapshot.error)
    ? snapshot.error.status
    : null;

  const signInEnded = readStatus === 401;
  useEffect(() => {
    if (readStatus === 403) {
      revokeRead();
    }
  }, [readStatus, revokeRead]);
  const baseline = buildProfileFormState({ ...snapshot.data?.profile });
  const form = { ...baseline, ...retained.value };
  const [saved, setSaved] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [nameError, setNameError] = useState<NameError | null>(null);

  const setField = (key: TextField, value: string) => {
    if (key === "email" || !retained.canWrite) {
      return;
    }

    const current = retained.read() ?? {
      firstName: form.firstName,
      lastName: form.lastName,
      phone: form.phone,
      avatarUrl: form.avatarUrl,
    };

    const next = { ...current, [key]: value };
    retained.update(next, {
      dirty:
        next.firstName !== baseline.firstName ||
        next.lastName !== baseline.lastName ||
        next.phone !== baseline.phone ||
        next.avatarUrl !== baseline.avatarUrl,
    });
    setSaved(false);
    setErrorMessage(null);

    if (nameError?.field === key) {
      setNameError(null);
    }
  };

  const handleSave = async () => {
    if (!retained.canWrite || retained.isSaving || update.isPending) {
      return;
    }

    setErrorMessage(null);
    const savePatch = buildDonorProfileSettingsPatch(form, baseline);

    if (!savePatch.ok) {
      if (form.firstName.trim()) {
        setErrorMessage(savePatch.errorMessage);
      } else {
        setNameError({ field: "firstName", message: savePatch.errorMessage });
      }

      return;
    }

    setNameError(null);

    if (!retained.read()) {
      retained.update({
        firstName: form.firstName,
        lastName: form.lastName,
        phone: form.phone,
        avatarUrl: form.avatarUrl,
      });
    }

    const save = retained.beginSave();

    if (!save) {
      return;
    }

    beginSaveRefreshGuard();

    try {
      const { firstName, lastName, phone, avatarUrl } = savePatch.patch;

      const result = await update.mutateAsync({
        firstName,
        lastName,
        phone,
        avatarUrl,
      });

      endSaveRefreshGuard(result?.refreshError ? "profile" : null);
      const current = save.isCurrent();
      const matched = retained.finishSave(save, true);

      if (current) {
        setSaved(matched);
      }
    } catch (error) {
      endSaveRefreshGuard();
      retained.finishSave(save, false);

      if (!save.isCurrent()) {
        return;
      }

      const status = hasNumericStatus(error) ? error.status : null;

      if (status === 403) {
        retained.revokeWrite();
      }

      if (status === 401) {
        setErrorMessage(SIGN_IN_ENDED);
      } else if (status === 403) {
        setErrorMessage("Couldn’t save your changes.");
      } else {
        setErrorMessage("Couldn’t save your changes. Try again.");
      }
    }
  };

  if (!retained.canRead) {
    return (
      <Card>
        <CardContent>
          <p role="status">Your profile is unavailable in this account.</p>
        </CardContent>
      </Card>
    );
  }

  // With nothing cached, a retry loads afresh; the error view stays so Try
  // again keeps focus. The form never starts from settings that did not load.
  if (settingsLoading(snapshot) && !retry.retrying) {
    return <TabLoading label="Loading profile" />;
  }

  if (
    (!snapshot.data?.profile && !(signInEnded && retained.dirty)) ||
    (snapshot.error && !keepFormOnRefreshError && !signInEnded) ||
    retry.retrying
  ) {
    return <TabError retry={retry} />;
  }

  const initials =
    `${form.firstName[0] ?? ""}${form.lastName[0] ?? ""}`.toUpperCase() || "··";

  const savedWithWarning = saved && refreshFailedFor === "profile";

  const savedMessage = savedWithWarning
    ? SAVED_REFRESH_FAILED_MESSAGE
    : "Saved.";

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      className="space-y-6"
    >
      {refreshNotice && !savedWithWarning ? (
        <SettingsRefreshNotice retry={refreshNotice} />
      ) : null}
      {retained.canWrite ? null : (
        <p role="status">
          Your profile is read-only.{" "}
          {retained.dirty
            ? "Your changes are still shown here, but they can’t be saved."
            : "Changes can’t be saved."}
        </p>
      )}
      <PhotoCard
        avatarUrl={form.avatarUrl}
        disabled={!retained.canWrite}
        initials={initials}
        onAvatarUrlChange={(url) => setField("avatarUrl", url)}
      />
      <DetailsCard
        canWrite={retained.canWrite}
        errorMessage={signInEnded ? SIGN_IN_ENDED : errorMessage}
        form={form}
        nameError={nameError}
        onFieldChange={setField}
        onSave={() => {
          handleSave().catch(() => undefined);
        }}
        pending={update.isPending || retained.isSaving}
        saveStatusMessage={saved ? savedMessage : ""}
        savedRefresh={savedWithWarning ? refreshNotice : null}
      />
    </motion.div>
  );
}

/** One preference that saves as soon as it changes. */
function PreferenceSwitch({
  label,
  description,
  checked,
  onCheckedChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const id = useId();

  return (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <FieldDescription id={`${id}-description`}>
          {description}
        </FieldDescription>
      </FieldContent>
      <Switch
        id={id}
        aria-describedby={`${id}-description`}
        checked={checked}
        onCheckedChange={onCheckedChange}
      />
    </Field>
  );
}

function EmailPrivacyTab() {
  const snapshot = useDonorPortalSnapshot();
  const update = useUpdateDonorPortal();

  const [status, setStatus] = useState<
    "idle" | "saved" | "no_email_address" | "error"
  >("idle");

  // Shown optimistically while a save is in flight; the snapshot wins after.
  const [pending, setPending] = useState<{
    news?: boolean;
    showName?: boolean;
  }>({});

  // Every preference save waits for the one before it, across both switches.
  // Each save answers with the whole donor snapshot, so two in flight at once
  // could land out of order and restore a value the donor already changed.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef<Partial<Record<"news" | "showName", number>>>({});

  const {
    retry,
    keepFormOnRefreshError,
    refreshNotice,
    refreshFailedFor,
    beginSaveRefreshGuard,
    endSaveRefreshGuard,
  } = useSettingsRetry();

  if (settingsLoading(snapshot) && !retry.retrying) {
    return <TabLoading label="Loading email settings" />;
  }

  const donor = snapshot.data?.donor;

  if (!donor || (snapshot.error && !keepFormOnRefreshError) || retry.retrying) {
    return <TabError retry={retry} />;
  }

  const { givingPreferences } = donor;
  const news = pending.news ?? !(donor.doNotEmail || donor.newsOptOut);
  const receiptsNotEmailed = donor.doNotEmail && !news;

  const showName =
    pending.showName ?? givingPreferences.defaultAnonymousToRecipient !== true;

  const save = async (
    key: "news" | "showName",
    value: boolean,
    patch: Parameters<typeof update.mutateAsync>[0],
  ) => {
    setPending((current) => ({ ...current, [key]: value }));
    setStatus("idle");
    const turn = (latest.current[key] ?? 0) + 1;
    latest.current[key] = turn;

    const previous = queue.current;
    const hasLapsed = watchWaitingChange();

    const run = (async () => {
      await previous;

      if (hasLapsed()) {
        if (latest.current[key] === turn) {
          setStatus("error");
          setPending((current) => ({ ...current, [key]: undefined }));
        }

        return;
      }

      beginSaveRefreshGuard();

      try {
        const result = await update.mutateAsync(patch);
        endSaveRefreshGuard(result?.refreshError ? "email" : null);

        if (latest.current[key] === turn) {
          setStatus("saved");
        }
      } catch (error) {
        endSaveRefreshGuard();

        if (latest.current[key] === turn) {
          setStatus(
            hasNoEmailAddressCode(error) ? "no_email_address" : "error",
          );
        }
      } finally {
        if (latest.current[key] === turn) {
          setPending((current) => ({ ...current, [key]: undefined }));
        }
      }
    })();

    queue.current = run;
    await run;
  };

  const failed = status === "error" || status === "no_email_address";
  const savedWithWarning = status === "saved" && refreshFailedFor === "email";
  const savedRefresh = savedWithWarning ? refreshNotice : null;
  let emailStatusMessage = "";

  switch (status) {
    case "saved": {
      emailStatusMessage = savedWithWarning
        ? SAVED_REFRESH_FAILED_MESSAGE
        : "Saved.";
      break;
    }

    case "error": {
      emailStatusMessage = SAVE_FAILED_MESSAGE;
      break;
    }

    case "no_email_address": {
      emailStatusMessage = NO_EMAIL_ADDRESS_MESSAGE;
      break;
    }

    case "idle": {
      break;
    }

    default: {
      const exhaustive: never = status;
      throw new Error(`Unhandled email settings status: ${String(exhaustive)}`);
    }
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      className="space-y-6"
    >
      {refreshNotice && !savedWithWarning ? (
        <SettingsRefreshNotice retry={refreshNotice} />
      ) : null}
      <SettingsCard
        title="Email"
        description={
          receiptsNotEmailed
            ? "Account emails don’t depend on this choice."
            : "Receipts and account emails don’t depend on this choice."
        }
      >
        <PreferenceSwitch
          label="News and appeals"
          description={
            receiptsNotEmailed
              ? `${NEWS_DESCRIPTION} ${RECEIPTS_NOT_EMAILED}`
              : NEWS_DESCRIPTION
          }
          checked={news}
          onCheckedChange={(checked) => {
            save("news", checked, { newsOptOut: !checked }).catch(
              () => undefined,
            );
          }}
        />
      </SettingsCard>
      <SettingsCard
        title="Privacy"
        description="Your organization always sees your name, so it can send receipts."
      >
        <PreferenceSwitch
          label="Show my name on new gifts"
          description={SHOW_NAME_DESCRIPTION}
          checked={showName}
          onCheckedChange={(checked) => {
            save("showName", checked, {
              givingPreferences: { defaultAnonymousToRecipient: !checked },
            }).catch(() => undefined);
          }}
        />
      </SettingsCard>
      <div className="flex flex-wrap items-center gap-2">
        <p
          key={savedRefresh?.failedRetries ?? 0}
          role={failed ? "alert" : "status"}
          className={cn(
            "text-sm",
            failed ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {emailStatusMessage}
        </p>
        {savedRefresh ? (
          <SettingsRefreshNotice retry={savedRefresh} afterSave />
        ) : null}
      </div>
    </motion.div>
  );
}

function SecurityTab({ setPassword }: { setPassword: React.ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      className="space-y-6"
    >
      <SettingsCard
        title="Sign-in email"
        description="Enter your current password to move your sign-in to another address."
      >
        <ChangeEmailForm />
      </SettingsCard>
      <SettingsCard
        title="Password"
        description="Enter your current password to choose a new one."
      >
        {setPassword}
        <ChangePasswordForm />
      </SettingsCard>
      <SettingsCard
        title="Signed-in devices"
        description="Lost a phone or used a shared computer? Sign out everywhere except here."
      >
        <SignOutOtherSessions />
      </SettingsCard>
      <CloseAccount />
    </motion.div>
  );
}

export default function DonorSettingsPage({
  setPassword = null,
}: {
  setPassword?: React.ReactNode;
}) {
  const [activeTab, setActiveTab] = useState<TabId>("profile");
  // Route VT owns the entrance when active; only animate on plain mounts.
  const withinRouteVt = useWithinViewTransitionRouteLayer();

  return (
    <div
      className={cn(
        "mx-auto flex w-full max-w-6xl flex-col gap-6 pb-20",
        !withinRouteVt && "animate-in fade-in duration-300",
      )}
    >
      <PageHeader
        title="Settings"
        description="Your details, email choices and sign-in security."
      />

      <SettingsLayout
        value={activeTab}
        onValueChange={(value) => {
          if (
            value === "profile" ||
            value === "email" ||
            value === "security"
          ) {
            setActiveTab(value);
          }
        }}
        ariaLabel="Settings sections"
        tabs={TABS.map((tab) => ({
          value: tab.id,
          label: tab.label,
          icon: <tab.icon aria-hidden="true" className="max-sm:hidden" />,
        }))}
      >
        <SettingsRetryProvider>
          {/* Stays mounted while hidden, so unsaved edits survive a look at
              another tab. */}
          <TabsContent value="profile" keepMounted>
            <ProfileTab />
          </TabsContent>
          <TabsContent value="email" keepMounted>
            <EmailPrivacyTab />
          </TabsContent>
          <TabsContent value="security">
            {activeTab === "security" && (
              <SecurityTab setPassword={setPassword} />
            )}
          </TabsContent>
        </SettingsRetryProvider>
      </SettingsLayout>
    </div>
  );
}
