"use client";

import { paymentTaxTimeZoneAnswerSchema } from "@asym/api/admin/payment-accounts/answer";
import type { PaymentLegalEntity } from "@asym/api/admin/payment-accounts/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { SearchableSelect } from "@asym/ui/components/shadcn/searchable-select";
import type { SearchableSelectOption } from "@asym/ui/components/shadcn/searchable-select";
import { Loader2 } from "lucide-react";
import { useMemo, useState } from "react";
import type { SubmitEvent } from "react";
import { toast } from "sonner";

import { runDetached } from "../../_lib/route-guards";

import {
  isUnknownOutcome,
  UNKNOWN_CHANGE,
  UnknownOutcomeError,
  writeRoute,
} from "@/features/mission-control/route-answer";

function timeZoneOptions(current: string | null): SearchableSelectOption[] {
  const zones = Intl.supportedValuesOf("timeZone");
  const listed = current === null || zones.includes(current);
  const all = listed ? zones : [current, ...zones];

  return all.map((zone) => ({ value: zone, label: zone }));
}

export function TaxTimeZoneForm({
  entity,
  draft,
  held,
  onDraftChange,
  onSaved,
  onUnknown,
}: {
  entity: PaymentLegalEntity;
  draft: string | null;
  held: boolean;
  onDraftChange: (zone: string) => void;
  onSaved: (sent: string) => void;
  onUnknown: (error: UnknownOutcomeError, sent: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const zone = draft ?? entity.tax_time_zone;
  const items = useMemo(() => timeZoneOptions(zone), [zone]);

  const fieldId = `tax-time-zone-${entity.id}`;
  const descriptionId = `${fieldId}-description`;
  const reasonId = `${fieldId}-reason`;
  const errorId = `${fieldId}-error`;

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = reason.trim();

    if (!zone) {
      const message = "Choose the legal entity's tax time zone before saving.";
      setError(message);
      toast.error("Tax time zone required", { description: message });

      return;
    }

    if (trimmed.length < 3 || trimmed.length > 500) {
      const message = "Enter an audit reason of at least 3 characters.";
      setError(message);
      toast.error("Reason required", { description: message });

      return;
    }

    setError(null);
    setSaving(true);

    try {
      const answer = await writeRoute(
        () =>
          ownApiFetch("/api/admin/payment-accounts/tax-time-zone", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              legalEntityId: entity.id,
              timeZone: zone,
              reason: trimmed,
            }),
          }),
        paymentTaxTimeZoneAnswerSchema,
        { refused: "Request failed." },
      );

      if (answer.result.legal_entity_id !== entity.id) {
        throw new UnknownOutcomeError(UNKNOWN_CHANGE);
      }

      setReason("");
      toast.success("Tax time zone saved", {
        description: `${entity.legal_name} now dates gifts in ${answer.result.tax_time_zone}.`,
      });
      onSaved(zone);
    } catch (error_) {
      const message =
        error_ instanceof Error ? error_.message : "Request failed.";

      if (isUnknownOutcome(error_)) {
        toast.error("Tax time zone may have been saved", {
          description: message,
        });
        onUnknown(error_, zone);

        return;
      }

      setError(message);
      toast.error("Unable to save tax time zone", { description: message });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(event) => runDetached(handleSubmit(event))}
      className="flex flex-col gap-3 border-t border-border pt-4"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field data-invalid={Boolean(error) || undefined}>
          <FieldLabel htmlFor={fieldId}>Tax time zone</FieldLabel>
          <SearchableSelect
            id={fieldId}
            items={items}
            value={zone}
            onValueChange={(value) => {
              if (value !== null) {
                onDraftChange(value);
              }
            }}
            disabled={saving}
            placeholder="Not set"
            searchLabel="Search time zones"
            aria-invalid={Boolean(error) || undefined}
            aria-describedby={
              error ? `${descriptionId} ${errorId}` : descriptionId
            }
          />
          <FieldDescription id={descriptionId}>
            Online gifts are dated in this time zone from the moment they are
            paid. Gifts wait to post until it is set, and a later change leaves
            dated gifts as they are.
          </FieldDescription>
        </Field>
        <Field data-invalid={Boolean(error) || undefined}>
          <FieldLabel htmlFor={reasonId}>Time zone audit reason</FieldLabel>
          <Input
            id={reasonId}
            value={reason}
            maxLength={500}
            aria-invalid={Boolean(error) || undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => setReason(event.target.value)}
            placeholder="e.g. The ministry files its tax returns in Chicago"
            disabled={saving}
          />
        </Field>
      </div>

      {error ? <FieldError id={errorId}>{error}</FieldError> : null}

      <div>
        <Button
          type="submit"
          variant="outline"
          size="sm"
          disabled={saving || held}
        >
          {saving ? (
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          ) : null}
          Save time zone
        </Button>
      </div>
    </form>
  );
}
