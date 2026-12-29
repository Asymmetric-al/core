import { registerSessionEndCleanup } from "@asym/auth/client-session";
import {
  isSessionHeld,
  noteUnconfirmedChange,
} from "@asym/database/session-hold";
import {
  useAllFormFields,
  useConfig,
  useDocumentInfo,
  useForm,
  useFormBackgroundProcessing,
  useFormModified,
  useFormProcessing,
  useLocale,
} from "@payloadcms/ui";
import { formatAdminURL, hasDraftValidationEnabled } from "payload/shared";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";

import { runDetached } from "../../../../../../lib/detached";
import { isTextUnsent, openText } from "../../../shell/web-studio-open-text";
import { openForm } from "../../../shell/web-studio-sent-form";
import {
  askForMissedText,
  hurryRetry,
  isSavePaused,
  MISSED_SESSION,
  readSaveStatus,
  refuseSave,
  resumeRetry,
} from "../../../shell/web-studio-save-status";

import type { SaveStatus } from "../../../shell/web-studio-save-status";
import type { FormState } from "payload";

const QUIET_AFTER_TYPING_MS = 2500;

export function hasInvalidField(fields: FormState): boolean {
  return Object.values(fields).some(
    (field) => field.valid === false && field.passesCondition !== false,
  );
}

function holdsOtherValues(before: FormState, after: FormState): boolean {
  const paths = Object.keys(after);

  return (
    paths.length !== Object.keys(before).length ||
    paths.some((path) => before[path]?.value !== after[path]?.value)
  );
}

function subscribeToConnection(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);

  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

export function useAutosaveRetry({
  address,
  saveKey,
  status,
}: {
  address: `/${string}`;
  saveKey: string;
  status: SaveStatus;
}): void {
  const form = useForm();
  const { getFields } = form;
  const [fields] = useAllFormFields();
  const modified = useFormModified();
  const processing = useFormProcessing();
  const backgroundProcessing = useFormBackgroundProcessing();
  const locale = useLocale()?.code;

  const {
    config: {
      routes: { api: apiRoute },
    },
  } = useConfig();

  const {
    docConfig,
    mostRecentVersionIsAutosaved,
    setMostRecentVersionIsAutosaved,
    setUnpublishedVersionCount,
  } = useDocumentInfo();

  const isOnline = useSyncExternalStore(
    subscribeToConnection,
    () => navigator.onLine,
    () => true,
  );

  const typedAt = useRef(0);
  const lastFields = useRef(fields);
  const { hasUnsentText } = status;
  const isSending = status.inFlight.size > 0;
  const isPaused = isSavePaused(status);

  const isRetrying =
    !isPaused &&
    (status.outcome.kind === "retrying" || status.outcome.kind === "paused");

  const isStopped =
    isPaused ||
    status.outcome.kind === "ended" ||
    status.outcome.kind === "stopped";

  const isWanted = isRetrying || (!isStopped && hasUnsentText);
  const isAllowed = !isRetrying || isOnline || status.retry.isAsked;
  const invalid = hasInvalidField(fields);
  const isFree = !isSending && !processing && !invalid;
  const isReady = isWanted && isAllowed && isFree;

  const canBeMissed =
    modified && !isWanted && !isStopped && !backgroundProcessing && isFree;

  const send = useEffectEvent(async () => {
    if (readSaveStatus(saveKey)?.inFlight.size !== 0) {
      return;
    }

    const query = new URLSearchParams({
      autosave: "true",
      depth: "0",
      draft: "true",
      "fallback-locale": "null",
      ...(locale && { locale }),
    });

    form.setBackgroundProcessing(true);

    const result = await form.submit({
      acceptValues: false,
      action: formatAdminURL({
        apiRoute,
        path: `${address}?${query.toString()}`,
      }),
      context: {
        getDocPermissions: false,
        incrementVersionCount: !mostRecentVersionIsAutosaved,
      },
      disableFormWhileProcessing: false,
      disableSuccessStatus: true,
      method: "PATCH",
      overrides: { _status: "draft" },
      skipValidation: !docConfig || !hasDraftValidationEnabled(docConfig),
    });

    const after = readSaveStatus(saveKey);

    if (!after || after.inFlight.size === 0) {
      form.setBackgroundProcessing(false);
    }

    if (result?.res.ok && !mostRecentVersionIsAutosaved) {
      setMostRecentVersionIsAutosaved(true);
      setUnpublishedVersionCount((count) => count + 1);
    }
  });

  const stopForSessionEnd = useEffectEvent(() => {
    const isNewestTextSent =
      isSending && !isTextUnsent(saveKey, status.sentText);

    if (isSessionHeld() && modified && !isNewestTextSent) {
      noteUnconfirmedChange();
      refuseSave(saveKey, MISSED_SESSION);
    }
  });

  useEffect(() => registerSessionEndCleanup(stopForSessionEnd), []);

  useEffect(() => openText(saveKey, form.getData), [form, saveKey]);

  useEffect(() => openForm(saveKey, getFields), [getFields, saveKey]);

  useEffect(() => {
    if (holdsOtherValues(lastFields.current, fields)) {
      typedAt.current = Date.now();
    }

    if (isPaused && !invalid && hasInvalidField(lastFields.current)) {
      resumeRetry(saveKey, typedAt.current + QUIET_AFTER_TYPING_MS);
    }

    lastFields.current = fields;

    if (canBeMissed) {
      const timer = setTimeout(
        () => askForMissedText(saveKey),
        QUIET_AFTER_TYPING_MS,
      );

      return () => clearTimeout(timer);
    }

    if (!isReady) {
      return () => undefined;
    }

    const due = Math.max(
      hasUnsentText ? 0 : status.retry.at,
      typedAt.current + QUIET_AFTER_TYPING_MS,
    );

    const timer = setTimeout(
      () => runDetached(send()),
      Math.max(due - Date.now(), 0),
    );

    return () => clearTimeout(timer);
  }, [
    canBeMissed,
    fields,
    hasUnsentText,
    invalid,
    isPaused,
    isReady,
    saveKey,
    status.retry.at,
  ]);

  useLayoutEffect(() => {
    if ((hasUnsentText || status.outcome.kind === "paused") && !modified) {
      form.setModified(true);
    }
  }, [form, hasUnsentText, modified, status.outcome.kind]);

  useEffect(() => {
    const resume = () => resumeRetry(saveKey);

    const hurryWhenVisible = () => {
      if (document.visibilityState === "visible") {
        hurryRetry(saveKey);
      }
    };

    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", hurryWhenVisible);

    return () => {
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", hurryWhenVisible);
    };
  }, [saveKey]);
}

export function AutosaveRetry(
  props: Parameters<typeof useAutosaveRetry>[0],
): null {
  useAutosaveRetry(props);

  return null;
}
