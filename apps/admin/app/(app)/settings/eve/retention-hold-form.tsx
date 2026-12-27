"use client";

import type { EveRetentionAnswer } from "@asym/api/eve/retention/answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { FieldError } from "@asym/ui/components/shadcn/field";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  Select,
  SelectContent,
  SelectControlLabel,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useRef, useState } from "react";

import { formatStatusLabel } from "./section-states";

type HoldType = "incident" | "legal";

type HoldScope = "category" | "artifact";

export interface RetentionHoldRequest {
  holdType: HoldType;
  scopeType: HoldScope;
  targetId: string;
  reason: string;
}

const HOLD_TYPES: Record<HoldType, string> = {
  incident: "Incident",
  legal: "Legal",
};

const HOLD_SCOPES: Record<HoldScope, string> = {
  category: "Category",
  artifact: "Artifact",
};

const REASON_MISSING = "Enter why this hold is needed.";

const TARGET_MISSING: Record<HoldScope, string> = {
  category: "Choose the category to hold.",
  artifact: "Choose the artifact to hold.",
};

const TARGET_PLACEHOLDER: Record<HoldScope, string> = {
  category: "Choose a category",
  artifact: "Choose an artifact",
};

const NO_TARGETS: Record<HoldScope, string> = {
  category: "No categories",
  artifact: "No artifacts to hold",
};

export function artifactLabel(
  artifact: EveRetentionAnswer["artifacts"][number],
) {
  return `${formatStatusLabel(artifact.artifactKind)}: ${artifact.redactedSummary}`;
}

function holdTargets(
  scope: HoldScope,
  view: EveRetentionAnswer | undefined,
): Record<string, string> {
  if (scope === "category") {
    return Object.fromEntries(
      (view?.categories ?? []).map((category) => [
        category.category,
        formatStatusLabel(category.category),
      ]),
    );
  }

  return Object.fromEntries(
    (view?.artifacts ?? [])
      .filter(
        (artifact) =>
          artifact.status !== "expired" && artifact.status !== "delete_pending",
      )
      .map((artifact) => [artifact.id, artifactLabel(artifact)]),
  );
}

export function RetentionHoldForm({
  view,
  unavailable,
  pending,
  refusal,
  onPlace,
}: {
  view: EveRetentionAnswer | undefined;
  unavailable: boolean;
  pending: boolean;
  refusal: string | null;
  onPlace: (request: RetentionHoldRequest, onPlaced: () => void) => void;
}) {
  const [holdType, setHoldType] = useState<HoldType>("incident");
  const [scope, setScope] = useState<HoldScope>("category");
  const [chosenTarget, setTarget] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [showError, setShowError] = useState(false);
  const targetRef = useRef<HTMLButtonElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const targets = holdTargets(scope, view);
  const noTargets = Object.keys(targets).length === 0;

  const targetId =
    chosenTarget !== null && Object.hasOwn(targets, chosenTarget)
      ? chosenTarget
      : null;

  const targetMissing = showError && !noTargets && targetId === null;
  const reasonMissing = showError && reason.trim() === "";

  return (
    <form
      noValidate
      aria-labelledby="retention-place-hold-heading"
      className="mt-3 space-y-3 rounded-lg border p-4"
      onSubmit={(event) => {
        event.preventDefault();

        if (unavailable || noTargets) {
          return;
        }

        if (targetId === null) {
          setShowError(true);
          targetRef.current?.focus();

          return;
        }

        if (reason.trim() === "") {
          setShowError(true);
          reasonRef.current?.focus();

          return;
        }

        onPlace(
          { holdType, scopeType: scope, targetId, reason: reason.trim() },
          () => {
            setTarget(null);
            setReason("");
            setShowError(false);
          },
        );
      }}
    >
      <h4 id="retention-place-hold-heading" className="text-sm font-medium">
        Place a hold
      </h4>
      <div className="grid gap-3 md:grid-cols-3">
        <div className="min-w-0">
          <Select<HoldType>
            items={HOLD_TYPES}
            value={holdType}
            onValueChange={(value) => {
              if (value !== null) {
                setHoldType(value);
              }
            }}
          >
            <SelectControlLabel>Hold type</SelectControlLabel>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(HOLD_TYPES).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-0">
          <Select<HoldScope>
            items={HOLD_SCOPES}
            value={scope}
            onValueChange={(value) => {
              if (value !== null) {
                setScope(value);
                setTarget(null);
              }
            }}
          >
            <SelectControlLabel>Hold scope</SelectControlLabel>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(HOLD_SCOPES).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-0">
          <Select<string>
            items={targets}
            value={targetId}
            disabled={noTargets}
            onValueChange={(value) => {
              if (value !== null) {
                setTarget(value);
              }
            }}
          >
            <SelectControlLabel>{HOLD_SCOPES[scope]}</SelectControlLabel>
            <SelectTrigger
              ref={targetRef}
              className="w-full"
              aria-invalid={targetMissing ? true : undefined}
              aria-describedby={
                targetMissing ? "retention-hold-target-error" : undefined
              }
            >
              <SelectValue
                placeholder={
                  noTargets ? NO_TARGETS[scope] : TARGET_PLACEHOLDER[scope]
                }
              />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(targets).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {targetMissing ? (
            <FieldError id="retention-hold-target-error" className="mt-2">
              {TARGET_MISSING[scope]}
            </FieldError>
          ) : null}
        </div>
      </div>
      <div>
        <Label htmlFor="retention-hold-reason">Reason</Label>
        <Textarea
          ref={reasonRef}
          id="retention-hold-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          rows={2}
          maxLength={500}
          readOnly={pending}
          aria-invalid={reasonMissing ? true : undefined}
          aria-describedby={
            reasonMissing ? "retention-hold-reason-error" : undefined
          }
        />
        {reasonMissing ? (
          <FieldError id="retention-hold-reason-error" className="mt-2">
            {REASON_MISSING}
          </FieldError>
        ) : null}
      </div>
      {refusal === null ? null : (
        <Alert variant="destructive">
          <AlertTitle>Hold not placed</AlertTitle>
          <AlertDescription>{refusal}</AlertDescription>
        </Alert>
      )}
      {unavailable || noTargets ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          focusableWhenDisabled={pending}
          disabled
        >
          Place hold
        </Button>
      ) : (
        <Button type="submit" size="sm" variant="outline">
          Place hold
        </Button>
      )}
    </form>
  );
}
