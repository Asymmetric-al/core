"use client";

import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import {
  SaveButton,
  useDocumentInfo,
  useForm,
  useFormProcessing,
} from "@payloadcms/ui";
import { useLayoutEffect } from "react";

import { useCreateMessage } from "../../shell/web-studio-document-create";
import { NativeCollectionEditView } from "../../collections/shared/document-workspace/NativeCollectionEditView";

import type { DocumentViewClientProps } from "payload";

function RetrySave() {
  const { formRef } = useForm();
  const processing = useFormProcessing();

  useLayoutEffect(() => {
    if (!processing) {
      formRef.current
        ?.querySelector<HTMLButtonElement>("#action-save")
        ?.focus();
    }
  }, [formRef, processing]);

  return <SaveButton label="Try again" />;
}

export function NavigationNativeEditView(props: DocumentViewClientProps) {
  const { id } = useDocumentInfo();
  const retry = useCreateMessage("/navigation", id);

  return (
    <NativeCollectionEditView
      {...props}
      studioCollection="navigation"
      BeforeDocumentMeta={
        retry ? (
          <>
            {props.BeforeDocumentMeta}
            <Alert variant="destructive" data-menu-retry="">
              <AlertDescription>{retry}</AlertDescription>
            </Alert>
          </>
        ) : (
          props.BeforeDocumentMeta
        )
      }
      SaveButton={retry ? <RetrySave /> : props.SaveButton}
    />
  );
}
