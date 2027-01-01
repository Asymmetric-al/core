"use client";

import {
  DELIVERY_NOTICE,
  formProblem,
  formPurposes,
  newPublicForm,
  publicFormDefinition,
} from "@asym/lib/cms/public-form";
import type {
  FormPurpose,
  PublicFormDefinition,
} from "@asym/lib/cms/public-form";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@asym/ui/components/shadcn/tabs";
import { useDocumentInfo, useFormModified } from "@payloadcms/ui";
import { Check } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";

import { isJsonBodyRecord } from "../../../../lib/value-guards";
import {
  EditButton,
  useOwnField,
} from "../collections/shared/document-workspace/held-document";
import {
  FormPlacements,
  PageAfterSending,
  SiteDocumentPicker,
} from "./FormPicker";
import { FormQuestions, Words } from "./FormQuestions";

const tabs = ["Purpose", "Questions", "Delivery", "Confirmation", "Review"];
const purposes: FormPurpose[] = ["general_inquiry", "resource_request"];

export function ConfirmationPage() {
  return null;
}

function Step({
  name,
  disabled,
  children,
}: {
  name: string;
  disabled: boolean;
  children: ReactNode;
}) {
  return (
    <TabsContent value={name}>
      <fieldset disabled={disabled} role="none" className="grid min-w-0 gap-4">
        {children}
      </fieldset>
    </TabsContent>
  );
}

export function FormBuilder({ readOnly }: { readOnly?: boolean }) {
  const { id, data } = useDocumentInfo();

  const field = useOwnField<PublicFormDefinition | null>({
    path: "definition",
  });

  const modified = useFormModified();
  const [next, setNext] = useState<FormPurpose | null>(null);
  const [undo, setUndo] = useState<PublicFormDefinition | null>(null);
  const value = field.value;
  const locked = isJsonBodyRecord(data) && data.purposeLocked === true;

  if (!modified && undo) {
    setUndo(null);
  }

  if (!value) {
    return <p role="status">Loading questions…</p>;
  }

  const parsed = publicFormDefinition.safeParse(value);
  const change = (updated: PublicFormDefinition) => field.setValue(updated);
  const disabled = readOnly === true || field.disabled;

  return (
    <div className="grid min-w-0 gap-4 wrap-anywhere">
      <Tabs defaultValue="Purpose" className="min-w-0 gap-5">
        <TabsList
          aria-label="Prepare your form"
          className="max-w-full"
          touchSize="wrapped"
        >
          {tabs.map((tab) => (
            <TabsTrigger key={tab} value={tab}>
              {tab}
            </TabsTrigger>
          ))}
        </TabsList>
        <Step name="Purpose" disabled={disabled}>
          <h2 className="text-lg font-semibold">What is this form for?</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {purposes.map((purpose) => (
              <EditButton
                key={purpose}
                variant="outline"
                aria-pressed={value.purpose === purpose}
                disabled={locked}
                size="multiline"
                onClick={() =>
                  setNext(purpose === value.purpose ? null : purpose)
                }
              >
                <span className="grid w-full gap-2 py-2 text-left text-pretty">
                  <span className="flex items-center justify-between gap-2">
                    {formPurposes[purpose].title}
                    {value.purpose === purpose && <Check aria-hidden />}
                  </span>
                  <span className="font-normal text-muted-foreground">
                    {formPurposes[purpose].description}
                  </span>
                </span>
              </EditButton>
            ))}
          </div>
          {locked && (
            <p>
              This form has been used on a page. Make a new form for a different
              purpose.
            </p>
          )}
          {next && (
            <div className="grid gap-3 rounded-lg border p-4">
              <p>
                Switch to {formPurposes[next].title}? This replaces the
                questions below, including their help and choices, and resets
                the send button.
              </p>
              <ul className="list-disc ps-5">
                {value.questions.map((question) => (
                  <li key={question.id}>{question.label}</li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                <EditButton
                  onClick={() => {
                    setUndo(value);
                    change({
                      ...newPublicForm(next),
                      introduction: value.introduction,
                      confirmation: value.confirmation,
                    });
                    setNext(null);
                  }}
                >
                  Change purpose
                </EditButton>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setNext(null)}
                >
                  Keep current purpose
                </Button>
              </div>
            </div>
          )}
          {modified && undo && !locked && !next && (
            <EditButton
              variant="outline"
              onClick={() => {
                change(undo);
                setUndo(null);
              }}
            >
              Undo purpose change
            </EditButton>
          )}
          <p className="text-sm text-muted-foreground">
            For gifts, link to your giving page.
          </p>
        </Step>
        <Step name="Questions" disabled={disabled}>
          <FormQuestions
            value={value}
            change={change}
            disabled={disabled || field.isHeld}
          />
        </Step>
        <Step name="Delivery" disabled={disabled}>
          <h2 className="text-lg font-semibold">Where the messages go</h2>
          <p>{DELIVERY_NOTICE}</p>
        </Step>
        <Step name="Confirmation" disabled={disabled}>
          <Words
            long
            label="Message after sending"
            value={value.confirmation}
            change={(confirmation) => change({ ...value, confirmation })}
          />
          <p className="text-sm text-muted-foreground">
            Keep it simple. Avoid promising an email or a reply time.
          </p>
          <SiteDocumentPicker confirmation readOnly={disabled} />
        </Step>
        <Step name="Review" disabled={disabled}>
          <h2 className="text-lg font-semibold">
            {formPurposes[value.purpose].title}
          </h2>
          <ol className="grid list-decimal gap-3 ps-5">
            <li>
              People answer these questions.
              <ul className="list-disc ps-5">
                {value.questions.map((item) => (
                  <li key={item.id}>
                    {item.label} ({item.required ? "required" : "optional"})
                  </li>
                ))}
              </ul>
            </li>
            <li>
              <FormPlacements id={id} />
            </li>
            <li>
              After sending, people will see “{value.confirmation}”
              <PageAfterSending />
            </li>
            <li>{DELIVERY_NOTICE}</li>
          </ol>
        </Step>
      </Tabs>
      {(!parsed.success || field.showError) && (
        <p role="alert" className="text-sm text-destructive">
          {parsed.success
            ? field.errorMessage || "Check your questions before saving."
            : formProblem(parsed.error)}
        </p>
      )}
    </div>
  );
}
