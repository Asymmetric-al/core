"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { FieldPrimitive } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@asym/ui/components/shadcn/input-group";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import * as React from "react";
import { toast } from "sonner";

import { useSupportCannedResponses } from "../../../hooks/use-support-canned-responses";
import { useSaveSupportCannedResponse } from "../../../hooks/use-support-mutations";
import { SUPPORTED_MERGE_VARIABLES } from "../../../lib/merge-variables";
import { plainTextToHtml } from "../../../lib/text";
import { SettingsEditorForm } from "../SettingsEditorSheet";
import { SettingsRow } from "../SettingsRow";

import type { SupportCannedResponse } from "../../../types";

const CODE_CONFLICT = "This shortcode is already in use.";

interface CannedResponseFormProps {
  response?: SupportCannedResponse | null;
  onSaved: () => void;
  onCancel: () => void;
}

export function CannedResponseForm({
  response,
  onSaved,
  onCancel,
}: CannedResponseFormProps) {
  const save = useSaveSupportCannedResponse();
  const responses = useSupportCannedResponses();
  const codeRef = React.useRef<HTMLInputElement>(null);
  const bodyRef = React.useRef<HTMLTextAreaElement>(null);
  const [submitted, setSubmitted] = React.useState(false);
  const [conflictCode, setConflictCode] = React.useState<string | null>(null);

  const [title, setTitle] = React.useState(response?.title ?? "");
  const [shortCode, setShortCode] = React.useState(response?.shortCode ?? "");
  const [bodyText, setBodyText] = React.useState(response?.bodyText ?? "");

  const isDirty = React.useMemo(
    () =>
      !response ||
      title !== response.title ||
      shortCode !== response.shortCode ||
      bodyText !== response.bodyText,
    [bodyText, response, shortCode, title],
  );

  const titleError = title.trim() ? undefined : "Enter a title.";
  const bodyError = bodyText.trim() ? undefined : "Enter response text.";
  const code = shortCode.trim().replace(/^\//, "");

  const codeError = React.useMemo(() => {
    if (!code) {
      return "Enter a shortcode.";
    }

    if (
      code !== response?.shortCode &&
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(code)
    ) {
      return "Use lowercase letters, numbers and hyphens.";
    }

    const duplicate = responses.data.some(
      (other) =>
        other.id !== response?.id &&
        other.ownerAgentId === (response?.ownerAgentId ?? null) &&
        other.shortCode.toLowerCase() === code.toLowerCase(),
    );

    return duplicate ? CODE_CONFLICT : undefined;
  }, [code, response, responses.data]);

  const visibleCodeError = conflictCode === code ? CODE_CONFLICT : codeError;

  const handleSave = async () => {
    setSubmitted(true);

    if (titleError || codeError || bodyError) {
      requestAnimationFrame(() =>
        codeRef.current?.form
          ?.querySelector<HTMLElement>('[aria-invalid="true"]')
          ?.focus(),
      );

      return;
    }

    setConflictCode(null);

    try {
      await save.mutateAsync({
        id: response?.id,
        title: title.trim(),
        shortCode: code,
        bodyText: bodyText.trim(),
        bodyHtml: plainTextToHtml(bodyText.trim()),
        ownerAgentId: response?.ownerAgentId ?? null,
      });
      toast.success(
        response ? "Canned response updated." : "Canned response created.",
      );
      onSaved();
    } catch (error) {
      if (error instanceof Error && error.message === CODE_CONFLICT) {
        setConflictCode(code);
        requestAnimationFrame(() => codeRef.current?.focus());

        return;
      }

      toast.error(
        error instanceof Error
          ? error.message
          : "Could not save the canned response.",
      );
    }
  };

  return (
    <SettingsEditorForm
      draft={{ title, shortCode, bodyText }}
      canSave={isDirty}
      isNew={!response}
      isSaving={save.isPending}
      noun="response"
      onSave={() => {
        handleSave().catch(globalThis.reportError);
      }}
      onCancel={onCancel}
    >
      <SettingsRow
        label="Title"
        htmlFor="canned-title"
        error={submitted ? titleError : undefined}
      >
        <Input
          id="canned-title"
          required
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={80}
        />
      </SettingsRow>
      <SettingsRow
        label="Shortcode"
        description="Type / and this shortcode in the reply composer to insert the response."
        htmlFor="canned-code"
        error={submitted ? visibleCodeError : undefined}
      >
        <InputGroup>
          <InputGroupAddon aria-hidden="true">/</InputGroupAddon>
          <InputGroupInput
            ref={codeRef}
            id="canned-code"
            required
            value={shortCode}
            onChange={(event) => {
              setConflictCode(null);
              setShortCode(event.target.value);
            }}
            maxLength={40}
            placeholder="receipt"
            className="font-mono"
          />
        </InputGroup>
      </SettingsRow>
      <SettingsRow
        label="Response text"
        htmlFor="canned-body"
        error={submitted ? bodyError : undefined}
        description="Plain text. Merge variables such as {{donor.name}} are filled in when the response is inserted."
      >
        <FieldPrimitive.Control
          render={<Textarea rows={8} ref={bodyRef} />}
          id="canned-body"
          required
          value={bodyText}
          onValueChange={setBodyText}
        />
      </SettingsRow>
      {response?.bodyText.trim().startsWith("<") &&
      response.bodyHtml === response.bodyText ? (
        <p className="text-sm text-muted-foreground">
          This response was stored as HTML. Saving converts it to plain text,
          including any markup shown here.
        </p>
      ) : null}
      <SettingsRow control label="Merge variables">
        <ul className="flex flex-wrap gap-1">
          {SUPPORTED_MERGE_VARIABLES.map((token) => (
            <li key={token}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const body = bodyRef.current;
                  const start = body?.selectionStart ?? bodyText.length;
                  const end = body?.selectionEnd ?? start;
                  setBodyText(
                    bodyText.slice(0, start) + token + bodyText.slice(end),
                  );
                  requestAnimationFrame(() => {
                    body?.focus();
                    body?.setSelectionRange(
                      start + token.length,
                      start + token.length,
                    );
                  });
                }}
              >
                {token}
              </Button>
            </li>
          ))}
        </ul>
      </SettingsRow>
    </SettingsEditorForm>
  );
}
