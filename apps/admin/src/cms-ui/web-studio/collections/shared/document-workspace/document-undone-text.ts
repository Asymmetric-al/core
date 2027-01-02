import { useAllFormFields, useForm, useFormModified } from "@payloadcms/ui";
import { getDataFromFormState } from "payload/shared";
import { useEffect, useRef } from "react";

import {
  comparableSentText,
  comparableText,
} from "../../../shell/web-studio-open-text";

import type { SaveStatus } from "../../../shell/web-studio-save-status";

const QUIET_AFTER_UNDOING_MS = 500;

const isSettled = ({ hasUnsentText, inFlight, outcome }: SaveStatus) =>
  inFlight.size === 0 &&
  !hasUnsentText &&
  (outcome.kind === "none" || outcome.kind === "saved");

export function DocumentUndoneText({
  isDeleting,
  status,
}: {
  isDeleting: boolean;
  status: SaveStatus | null;
}): null {
  const form = useForm();
  const [fields] = useAllFormFields();
  const modified = useFormModified();
  const savedText = useRef<string | null>(null);
  const savedBy = useRef(0);

  useEffect(() => {
    if (isDeleting || (status && !isSettled(status))) {
      return () => undefined;
    }

    const isNewlySaved =
      status?.outcome.kind === "saved" && savedBy.current !== status.decidedBy;

    if (isNewlySaved) {
      savedBy.current = status.decidedBy;
      savedText.current =
        status.sentText === null ? null : comparableSentText(status.sentText);
    }

    const text = comparableText(getDataFromFormState(fields, true));

    if (!modified) {
      savedText.current = text;

      return () => undefined;
    }

    if (text !== savedText.current) {
      return () => undefined;
    }

    if (isNewlySaved) {
      form.setModified(false);

      return () => undefined;
    }

    const timer = setTimeout(
      () => form.setModified(false),
      QUIET_AFTER_UNDOING_MS,
    );

    return () => clearTimeout(timer);
  }, [fields, form, isDeleting, modified, status]);

  const isStored = !modified && status !== null && isSettled(status);

  useEffect(() => {
    if (isStored && !form.isValid) {
      form.setIsValid(true);
    }
  }, [form, isStored]);

  return null;
}
