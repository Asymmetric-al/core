"use client";

import { FieldPrimitive } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { SearchableSelect } from "@asym/ui/components/shadcn/searchable-select";
import { Switch } from "@asym/ui/components/shadcn/switch";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import * as React from "react";
import { toast } from "sonner";

import { useSupportAgents } from "../../../hooks/use-support-agents";
import { useSaveSupportSignature } from "../../../hooks/use-support-mutations";
import { plainTextToHtml } from "../../../lib/text";
import { SettingsEditorForm } from "../SettingsEditorSheet";
import { SettingsRow } from "../SettingsRow";

import type { SupportSignature } from "../../../types";

interface SignatureFormProps {
  signature?: SupportSignature | null;
  onSaved: () => void;
  onCancel: () => void;
}

export function SignatureForm({
  signature,
  onSaved,
  onCancel,
}: SignatureFormProps) {
  const save = useSaveSupportSignature();
  const { data: agents } = useSupportAgents();
  const nameRef = React.useRef<HTMLInputElement>(null);
  const bodyRef = React.useRef<HTMLTextAreaElement>(null);
  const [submitted, setSubmitted] = React.useState(false);

  const [name, setName] = React.useState(signature?.name ?? "");

  const [ownerAgentId, setOwnerAgentId] = React.useState<string | null>(
    signature?.ownerAgentId ?? null,
  );

  const [bodyText, setBodyText] = React.useState(signature?.bodyText ?? "");

  const [isDefault, setIsDefault] = React.useState(
    signature?.isDefault ?? false,
  );

  const isDirty = React.useMemo(
    () =>
      !signature ||
      name !== signature.name ||
      ownerAgentId !== signature.ownerAgentId ||
      bodyText !== signature.bodyText ||
      isDefault !== signature.isDefault,
    [bodyText, isDefault, name, ownerAgentId, signature],
  );

  const nameError = name.trim() ? undefined : "Enter a name.";
  const bodyError = bodyText.trim() ? undefined : "Enter a signature body.";

  const handleSave = async () => {
    if (nameError || bodyError) {
      setSubmitted(true);
      const first = nameError ? nameRef : bodyRef;
      requestAnimationFrame(() => first.current?.focus());

      return;
    }

    try {
      await save.mutateAsync({
        id: signature?.id,
        ownerAgentId,
        name: name.trim(),
        bodyText: bodyText.trim(),
        bodyHtml: plainTextToHtml(bodyText.trim()),
        isDefault,
      });
      toast.success(signature ? "Signature updated." : "Signature created.");
      onSaved();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Could not save the signature.",
      );
    }
  };

  return (
    <SettingsEditorForm
      draft={{ name, ownerAgentId, bodyText, isDefault }}
      canSave={isDirty}
      isNew={!signature}
      isSaving={save.isPending}
      noun="signature"
      onSave={() => {
        handleSave().catch(globalThis.reportError);
      }}
      onCancel={onCancel}
    >
      <SettingsRow
        label="Name"
        htmlFor="sig-name"
        error={submitted ? nameError : undefined}
      >
        <Input
          ref={nameRef}
          id="sig-name"
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={80}
        />
      </SettingsRow>
      <SettingsRow
        control
        label="Owner"
        description="Choose the workspace or one agent as the signature’s owner."
      >
        <div className="max-w-sm">
          <SearchableSelect
            items={[
              { value: "workspace", label: "Workspace" },
              ...agents.map((agent) => ({
                value: agent.id,
                label: agent.name,
              })),
            ]}
            value={ownerAgentId ?? "workspace"}
            onValueChange={(value) => {
              if (value === null) {
                return;
              }

              setOwnerAgentId(value === "workspace" ? null : value);
            }}
            aria-label="Owner"
          />
        </div>
      </SettingsRow>
      <SettingsRow
        label="Body"
        htmlFor="sig-body"
        error={submitted ? bodyError : undefined}
        description="Plain text. Line breaks are kept; markup is displayed as text."
      >
        <FieldPrimitive.Control
          render={<Textarea rows={6} ref={bodyRef} />}
          id="sig-body"
          required
          value={bodyText}
          onValueChange={setBodyText}
          placeholder={"Name\nTitle\nemail@example.org"}
        />
      </SettingsRow>
      <SettingsRow
        control
        label="Default"
        description="Marks the default for its owner: the agent, or the whole workspace."
      >
        <div className="flex items-center gap-2">
          <Switch
            checked={isDefault}
            onCheckedChange={setIsDefault}
            aria-label="Default signature"
          />
          <span aria-hidden="true" className="text-xs text-muted-foreground">
            {isDefault ? "On" : "Off"}
          </span>
        </div>
      </SettingsRow>

      {bodyText.trim() ? (
        <div className="space-y-1.5">
          <p className="text-sm font-medium text-muted-foreground">Preview</p>
          <div className="rounded-xl border border-border bg-muted/40 p-3 font-mono text-xs text-foreground">
            {bodyText.split("\n").map((line, index) => (
              <span key={index} className="block">
                {line.length === 0 ? "\u00A0" : line}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </SettingsEditorForm>
  );
}
