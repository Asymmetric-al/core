import {
  useAllFormFields,
  useConfig,
  useDocumentInfo,
  useForm,
  useFormProcessing,
  useLocale,
} from "@payloadcms/ui";
import { formatAdminURL, hasDraftValidationEnabled } from "payload/shared";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { z } from "zod";

import { runDetached } from "../../../../../../lib/detached";
import {
  hurryRetry,
  readSaveStatus,
} from "../../../shell/web-studio-save-status";

import type { SaveStatus } from "../../../shell/web-studio-save-status";
import type { Data, FormState } from "payload";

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

const sentTextSchema = z.looseObject({});

const comparableText = (data: Data): string =>
  JSON.stringify({ ...data, _status: undefined, updatedAt: undefined });

function isTextUnsent(data: Data, sentText: string | null): boolean {
  return (
    sentText !== null &&
    comparableText(data) !==
      comparableText(sentTextSchema.parse(JSON.parse(sentText)))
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
  const [fields] = useAllFormFields();
  const processing = useFormProcessing();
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

  const [unsentAttempt, setUnsentAttempt] = useState<number | null>(null);
  const typedAt = useRef(0);
  const lastFields = useRef(fields);
  const isInFlight = status.inFlight.size > 0;

  const holdsUnsentText =
    status.outcome.kind === "saved" && unsentAttempt === status.attempt;

  const isWanted = status.outcome.kind === "retrying" || holdsUnsentText;
  const isAllowed = isOnline || status.retry.isAsked;

  const isReady =
    isWanted && isAllowed && !processing && !hasInvalidField(fields);

  const closesOverlap =
    status.overlapped && !isInFlight && status.outcome.kind === "saved";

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

  const findUnsentText = useEffectEvent(() =>
    isTextUnsent(form.getData(), status.sentText),
  );

  useEffect(() => {
    if (holdsOtherValues(lastFields.current, fields)) {
      typedAt.current = Date.now();
    }

    lastFields.current = fields;

    if (!isReady) {
      return () => undefined;
    }

    const due = Math.max(
      holdsUnsentText ? 0 : status.retry.at,
      typedAt.current + QUIET_AFTER_TYPING_MS,
    );

    const timer = setTimeout(
      () => runDetached(send()),
      Math.max(due - Date.now(), 0),
    );

    return () => clearTimeout(timer);
  }, [fields, holdsUnsentText, isReady, status.retry.at]);

  useEffect(() => {
    if (!closesOverlap || !findUnsentText()) {
      return () => undefined;
    }

    const timer = setTimeout(() => {
      form.setModified(true);
      setUnsentAttempt(status.attempt);
    }, 0);

    return () => clearTimeout(timer);
  }, [closesOverlap, form, status.attempt]);

  useEffect(() => {
    const hurry = () => hurryRetry(saveKey);

    const hurryWhenVisible = () => {
      if (document.visibilityState === "visible") {
        hurry();
      }
    };

    window.addEventListener("online", hurry);
    document.addEventListener("visibilitychange", hurryWhenVisible);

    return () => {
      window.removeEventListener("online", hurry);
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
