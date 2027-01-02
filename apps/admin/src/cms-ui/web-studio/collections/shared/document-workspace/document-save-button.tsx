"use client";

import {
  useShortcut,
  useShortcutHint,
} from "@asym/ui/components/primitives/shortcut";
import {
  FormSubmit,
  useDocumentDrawerContext,
  useDocumentInfo,
  useForm,
  useFormModified,
  useModal,
  useTranslation,
} from "@payloadcms/ui";
import { useEffect, useRef } from "react";

import { runDetached } from "../../../../../../lib/detached";
import { topModalSlug } from "../../../shell/web-studio-leave-question";
import { useIsHeld } from "./held-document";

export function useFrontEditor() {
  const { drawerSlug } = useDocumentDrawerContext();
  const { modalState } = useModal();
  const top = topModalSlug(modalState);

  return top ? drawerSlug === top : !drawerSlug;
}

export function DocumentSaveButton() {
  const { action, collectionSlug, setUnpublishedVersionCount, uploadStatus } =
    useDocumentInfo();

  const { formRef, submit } = useForm();
  const modified = useFormModified();
  const isHeld = useIsHeld();
  const { t } = useTranslation();
  const draft = collectionSlug === "pages";
  const label = draft ? t("version:saveDraft") : t("general:save");
  const button = useRef<HTMLButtonElement>(null);
  const active = useFrontEditor();
  const hint = useShortcutHint("mod+s");

  useShortcut(active ? "mod+s" : null, () => button.current?.click(), {
    allowInInput: true,
    allowInOverlay: true,
    description: label,
  });

  useEffect(() => {
    const form = formRef.current;

    const onSubmit = (event: SubmitEvent) => {
      if (event.target === form) {
        event.preventDefault();
        event.stopPropagation();
        button.current?.click();
      }
    };

    form?.addEventListener("submit", onSubmit);

    return () => form?.removeEventListener("submit", onSubmit);
  }, [formRef]);

  async function save() {
    if (!draft) {
      await submit({ disableSuccessStatus: collectionSlug === "navigation" });

      return;
    }

    if (!action) {
      return;
    }

    const url = new URL(action, window.location.href);
    url.searchParams.set("draft", "true");

    const saved = await submit({
      action: url.href,
      disableSuccessStatus: true,
      overrides: { _status: "draft" },
      skipValidation: true,
    });

    if (saved?.res.ok) {
      setUnpublishedVersionCount((count) => count + 1);
    }
  }

  return (
    <FormSubmit
      ref={button}
      aria-keyshortcuts={hint.ariaKeyshortcuts}
      buttonId={draft ? "action-save-draft" : "action-save"}
      buttonStyle={draft ? "secondary" : undefined}
      disabled={!modified || isHeld || uploadStatus === "uploading"}
      onClick={() => runDetached(save())}
      size="medium"
      type="button"
    >
      {label}
    </FormSubmit>
  );
}
