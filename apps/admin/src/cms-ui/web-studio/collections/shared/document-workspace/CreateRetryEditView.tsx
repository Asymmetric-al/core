"use client";

import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import {
  SaveButton,
  useDocumentInfo,
  useForm,
  useFormProcessing,
} from "@payloadcms/ui";
import { useLayoutEffect } from "react";

import { saveAdvice } from "../../../shell/web-studio-save-message";
import { useCreateProblem } from "../../../shell/web-studio-document-create";
import { useWebStudioRefusalNotice } from "../../../shell/web-studio-refusal-notice";
import { NativeCollectionEditView } from "./NativeCollectionEditView";

import type { StudioEditViewProps } from "./NativeCollectionEditView";

function RetrySave() {
  const { formRef } = useForm();
  const processing = useFormProcessing();
  const openRefusal = useWebStudioRefusalNotice();

  useLayoutEffect(() => {
    if (processing || openRefusal !== null) {
      return () => undefined;
    }

    const afterDialog = window.requestAnimationFrame(() => {
      formRef.current
        ?.querySelector<HTMLButtonElement>("#action-save")
        ?.focus();
    });

    return () => window.cancelAnimationFrame(afterDialog);
  }, [formRef, processing, openRefusal]);

  return <SaveButton label="Try again" />;
}

export function CreateRetryEditView({
  collection,
  ...props
}: StudioEditViewProps & { collection: "forms" | "navigation" }) {
  const { id } = useDocumentInfo();
  const problem = useCreateProblem(`/${collection}`, id);
  const isCorrecting = problem?.reason === "correcting";

  return (
    <NativeCollectionEditView
      {...props}
      studioCollection={collection}
      BeforeDocumentMeta={
        problem ? (
          <>
            {props.BeforeDocumentMeta}
            <Alert
              variant={isCorrecting ? "default" : "destructive"}
              role={isCorrecting ? "status" : "alert"}
              data-create-retry=""
            >
              <AlertDescription>{saveAdvice(problem)}</AlertDescription>
            </Alert>
          </>
        ) : (
          props.BeforeDocumentMeta
        )
      }
      SaveButton={problem?.action === "try" ? <RetrySave /> : props.SaveButton}
    />
  );
}
