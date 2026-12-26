"use client";

import { EVE_LAUNCH_CANARY_IDS } from "@asym/api/eve/launch-readiness/types";
import { eveLaunchReadinessAnswerSchema } from "@asym/api/eve/launch-readiness/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { FieldError } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  Select,
  SelectContent,
  SelectControlLabel,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Rocket, ShieldAlert } from "lucide-react";
import { useRef, useState } from "react";
import type { RefObject } from "react";
import { z } from "zod";

import { runDetached } from "../../_lib/route-guards";

import {
  LAUNCH_PERMISSION_LABELS,
  LAUNCH_PERMISSIONS,
  PlatformOwnerField,
} from "./platform-owner-field";
import { EVE_GOVERNANCE_QUERY_KEY } from "./query-keys";

import type { EveGovernanceSnapshot } from "@asym/api/eve/governance/types";
import type { EveLaunchPermission } from "@asym/api/eve/launch-readiness/types";
import type { EveLaunchReadinessAnswer } from "@asym/api/eve/launch-readiness/answer";
import type { LocaleFormatters } from "@asym/lib/hooks/use-locale-format";

import {
  isUnknownOutcome,
  readRoute,
  unreadAnswer,
  writeRoute,
} from "@/features/mission-control/route-answer";
import {
  NOT_CONFIRMED,
  UnconfirmedWriteAlert,
} from "@/features/mission-control/unconfirmed-write-alert";
import { useRereadAfterUnknown } from "@/features/mission-control/use-reread-after-unknown";

type LaunchReadinessResponse = EveLaunchReadinessAnswer;

const QUERY_KEY = ["admin", "eve", "launch-readiness"] as const;

const COMPLETE_CANARY_RESULTS = Object.fromEntries(
  EVE_LAUNCH_CANARY_IDS.map((id) => [id, true]),
);

const FAILED_CANARY_RESULTS = Object.fromEntries(
  EVE_LAUNCH_CANARY_IDS.map((id) => [id, false]),
);

const READINESS_PATH = "/api/admin/eve/launch-readiness";

function loadReadiness(page = 0): Promise<LaunchReadinessResponse> {
  const path =
    page === 0 ? READINESS_PATH : `${READINESS_PATH}?manifestPage=${page}`;

  return readRoute(
    () =>
      ownApiFetch(path, {
        credentials: "same-origin",
        headers: { accept: "application/json" },
      }),
    eveLaunchReadinessAnswerSchema,
    {
      refused: "Could not load Eve launch readiness.",
      unread: unreadAnswer("Eve launch readiness"),
    },
  );
}

const jsonValueSchema = z.json();

type JsonValue = z.output<typeof jsonValueSchema>;

type LaunchReadinessMutationBody =
  | {
      kind: "manifest";
      document: JsonValue;
    }
  | {
      kind: "review";
      decision: "approved" | "rejected";
      manifestId: string;
      reviewerRole: "release" | "security";
      summary: string;
    }
  | {
      kind: "permission";
      enabled: boolean;
      permission: EveLaunchPermission;
      profileId: string;
      reason: string;
    }
  | {
      kind: "activate";
      expectedStateVersion: number | undefined;
      justification: string;
      manifestId: string | undefined;
    }
  | {
      kind: "safety_control";
      expectedStateVersion: number | undefined;
      mode: "disable" | "emergency_off" | "clear_emergency";
      reason: string;
    }
  | {
      kind: "canary";
      launchId: string;
      reason: string;
      results: Record<string, boolean>;
      status: "completed" | "failed";
    };

function mutateReadiness(
  body: LaunchReadinessMutationBody,
): Promise<LaunchReadinessResponse> {
  return writeRoute(
    () =>
      ownApiFetch(READINESS_PATH, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    eveLaunchReadinessAnswerSchema,
    { refused: "Eve launch operation failed." },
  );
}

function launchStatusVariant(status: string) {
  if (status === "ready" || status === "completed") {
    return "success";
  }

  if (status === "not_ready" || status === "rolled_back") {
    return "destructive";
  }

  return "secondary";
}

function formatLaunchStatus(status: string) {
  const phrase = status.split("_").join(" ");

  return `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)}`;
}

type LaunchManifest = LaunchReadinessResponse["manifests"][number];

type LaunchRecord = NonNullable<LaunchReadinessResponse["latestLaunch"]>;

function LaunchReadinessStatusGrid({
  isLoading,
  manifest,
  runtimeTarget,
  unconfirmed,
}: {
  isLoading: boolean;
  manifest: LaunchManifest | undefined;
  runtimeTarget: LaunchReadinessResponse["runtimeTarget"];
  unconfirmed: boolean;
}) {
  if (isLoading) {
    return <Skeleton className="h-44" />;
  }

  let latestManifestLabel = "None";

  if (unconfirmed) {
    latestManifestLabel = NOT_CONFIRMED;
  } else if (manifest) {
    latestManifestLabel = formatLaunchStatus(manifest.status);
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="rounded-lg border p-3">
        <p className="text-xs text-muted-foreground">Runtime target</p>
        <Badge className="mt-2" variant={runtimeTarget ? "success" : "warning"}>
          {runtimeTarget ? "Configured" : "Incomplete"}
        </Badge>
      </div>
      <div className="rounded-lg border p-3">
        <p className="text-xs text-muted-foreground">Latest manifest</p>
        <Badge
          className="mt-2"
          variant={
            manifest && !unconfirmed
              ? launchStatusVariant(manifest.status)
              : "outline"
          }
        >
          {latestManifestLabel}
        </Badge>
      </div>
    </div>
  );
}

function LaunchManifestImportSection({
  error,
  isPending,
  manifestJson,
  manifestRef,
  onManifestJsonChange,
  onSubmit,
}: {
  error?: string;
  isPending: boolean;
  manifestJson: string;
  manifestRef: RefObject<HTMLTextAreaElement | null>;
  onManifestJsonChange: (value: string) => void;
  onSubmit: () => void;
}) {
  return (
    <section aria-labelledby="eve-launch-manifest-title">
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <Label id="eve-launch-manifest-title" htmlFor="eve-launch-manifest">
          Signed-off launch evidence (JSON)
        </Label>
        <Textarea
          ref={manifestRef}
          id="eve-launch-manifest"
          className="mt-2"
          value={manifestJson}
          placeholder='{"schemaVersion":"eve-launch-manifest-v1", ...}'
          onChange={(event) => onManifestJsonChange(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "eve-launch-manifest-error" : undefined}
        />
        {error ? (
          <FieldError id="eve-launch-manifest-error" className="mt-2">
            {error}
          </FieldError>
        ) : null}
        {/* A disabled submit Button is natively disabled and drops focus, so it
            is a plain button while pending; both branches keep one DOM node. */}
        {isPending ? (
          <Button
            type="button"
            className="mt-2"
            size="sm"
            variant="outline"
            focusableWhenDisabled
            disabled
          >
            Validate and import
          </Button>
        ) : (
          <Button type="submit" className="mt-2" size="sm" variant="outline">
            Validate and import
          </Button>
        )}
      </form>
    </section>
  );
}

function LaunchManifestPicker({
  disabled,
  hasOlder,
  manifests,
  onPageChange,
  onSelect,
  page,
  selected,
}: {
  disabled: boolean;
  hasOlder: boolean;
  manifests: LaunchManifest[];
  onPageChange: (page: number) => void;
  onSelect: (id: string) => void;
  page: number;
  selected: LaunchManifest | undefined;
}) {
  const { formatDateTime } = useLocaleFormat();

  const items = manifests.map(
    ({ contentHash, createdAt, document, id, status }) => ({
      label: `${formatLaunchStatus(status)} · ${document.target.environment} · ${document.target.deploymentId} · ${formatDateTime(createdAt)} · ${contentHash.slice(0, 12)}`,
      value: id,
    }),
  );

  return (
    <div className="space-y-2">
      <Select
        wrapLabels
        disabled={disabled || items.length === 0}
        items={items}
        value={selected?.id ?? null}
        onValueChange={(id) => {
          if (id !== null) {
            onSelect(id);
          }
        }}
      >
        <SelectControlLabel>Launch manifest</SelectControlLabel>
        <SelectTrigger className="w-full">
          <SelectValue placeholder="Choose a manifest" />
        </SelectTrigger>
        <SelectContent>
          {items.map(({ label, value }) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {page > 0 || hasOlder ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || page === 0}
            onClick={() => onPageChange(page - 1)}
          >
            Newer manifests
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || !hasOlder}
            onClick={() => onPageChange(page + 1)}
          >
            Older manifests
          </Button>
          <span className="text-xs text-muted-foreground" role="status">
            Page {page + 1}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function LaunchReasonSection({
  reason,
  onReasonChange,
}: {
  reason: string;
  onReasonChange: (value: string) => void;
}) {
  return (
    <section aria-labelledby="eve-launch-reason-title">
      <Label id="eve-launch-reason-title" htmlFor="eve-launch-reason">
        Reason for this change
      </Label>
      <Input
        id="eve-launch-reason"
        className="mt-2"
        value={reason}
        onChange={(event) => onReasonChange(event.target.value)}
        placeholder="A short reason, with no personal or secret details"
        aria-describedby="eve-launch-reason-hint"
      />
      <p
        id="eve-launch-reason-hint"
        className="mt-2 text-xs text-muted-foreground"
      >
        Every button below needs a reason, even before any evidence is imported.
        It is saved with the change in the audit history.
      </p>
    </section>
  );
}

function LaunchIndependentReviewSection({
  canReview,
  explanation,
  isPending,
  manifest,
  onReview,
}: {
  canReview: boolean;
  explanation: string;
  isPending: boolean;
  manifest: LaunchManifest;
  onReview: (input: {
    decision: "approved" | "rejected";
    reviewerRole: "release" | "security";
  }) => void;
}) {
  const reviewable =
    manifest.evaluation.ready &&
    (manifest.status === "evidence_passed" || manifest.status === "ready");

  return (
    <section className="space-y-3" aria-labelledby="eve-launch-review-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="eve-launch-review-title" className="text-sm font-medium">
          Two-person review
        </h3>
        <span className="text-xs text-muted-foreground">
          {manifest.reviews.length} recorded review(s)
        </span>
      </div>
      {manifest.evaluation.blockers.length > 0 ? (
        <p className="text-xs text-destructive">
          {manifest.evaluation.blockers.length} problem(s) stop this launch:{" "}
          {manifest.evaluation.blockers.slice(0, 3).join(", ")}
        </p>
      ) : null}
      <details className="rounded-lg border p-3">
        <summary className="cursor-pointer text-sm font-medium">
          Show the full evidence and its fingerprint
        </summary>
        <p className="mt-2 break-all text-xs text-muted-foreground">
          SHA-256: {manifest.contentHash}
        </p>
        <pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap break-words text-xs">
          {JSON.stringify(manifest.document, null, 2)}
        </pre>
      </details>
      <div className="flex flex-wrap gap-2">
        {(["release", "security"] as const).flatMap((reviewerRole) =>
          (["approved", "rejected"] as const).map((decision) => (
            <Button
              key={`${reviewerRole}:${decision}`}
              size="sm"
              variant={decision === "approved" ? "outline" : "destructive"}
              focusableWhenDisabled={isPending}
              disabled={
                isPending ||
                !canReview ||
                !reviewable ||
                explanation.length === 0
              }
              onClick={() => onReview({ decision, reviewerRole })}
            >
              {decision === "approved" ? "Approve" : "Reject"} as {reviewerRole}
            </Button>
          )),
        )}
      </div>
    </section>
  );
}

function LaunchPermissionsSection({
  explanation,
  isPending,
  profileId,
  onProfileIdChange,
  onSetPermission,
}: {
  explanation: string;
  isPending: boolean;
  profileId: string;
  onProfileIdChange: (value: string) => void;
  onSetPermission: (permission: EveLaunchPermission, enabled: boolean) => void;
}) {
  const unavailable =
    isPending || profileId.trim().length === 0 || explanation.length === 0;

  return (
    <section
      className="space-y-3"
      aria-labelledby="eve-launch-permissions-title"
    >
      <h3 id="eve-launch-permissions-title" className="text-sm font-medium">
        Launch permissions
      </h3>
      <p className="text-xs text-muted-foreground">
        Only a platform operator can grant or revoke these, and they can only be
        given to another platform operator who belongs to this organization.
      </p>
      <PlatformOwnerField
        profileId={profileId}
        onProfileIdChange={onProfileIdChange}
      />
      <ul className="divide-y rounded-lg border">
        {LAUNCH_PERMISSIONS.map((permission) => {
          const { label, detail } = LAUNCH_PERMISSION_LABELS[permission];

          return (
            <li
              key={permission}
              className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium">{label}</p>
                <p className="text-xs text-muted-foreground">{detail}</p>
              </div>
              <div className="flex shrink-0 gap-2">
                {([true, false] as const).map((enabled) => {
                  const verb = enabled ? "Grant" : "Revoke";

                  return (
                    <Button
                      key={String(enabled)}
                      size="sm"
                      variant="outline"
                      aria-label={`${verb}: ${label}`}
                      focusableWhenDisabled={isPending}
                      disabled={unavailable}
                      onClick={() => onSetPermission(permission, enabled)}
                    >
                      {verb}
                    </Button>
                  );
                })}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function LaunchReleaseControlsSection({
  canActivate,
  explanation,
  governance,
  isPending,
  manifest,
  onMutate,
  runtimeTarget,
  stopPending,
  unconfirmed,
}: {
  canActivate: boolean;
  explanation: string;
  governance: EveGovernanceSnapshot | null | undefined;
  isPending: boolean;
  manifest: LaunchManifest | undefined;
  onMutate: (body: LaunchReadinessMutationBody) => void;
  runtimeTarget: LaunchReadinessResponse["runtimeTarget"];
  stopPending: boolean;
  unconfirmed: boolean;
}) {
  const matchesTarget =
    runtimeTarget &&
    manifest &&
    JSON.stringify(runtimeTarget) === JSON.stringify(manifest.document.target);

  const activateUnavailable =
    isPending ||
    !manifest ||
    manifest.status !== "ready" ||
    !manifest.evaluation.ready ||
    !canActivate ||
    !matchesTarget ||
    !governance ||
    explanation.length === 0;

  const emergencyOffUnavailable =
    stopPending || !governance || explanation.length === 0;

  return (
    <section
      className="rounded-lg border border-destructive/40 p-4"
      aria-labelledby="eve-release-control-title"
    >
      <h3
        id="eve-release-control-title"
        className="flex items-center gap-2 text-sm font-medium"
      >
        <ShieldAlert aria-hidden="true" className="size-4 text-destructive" />
        Switch Eve on or off
      </h3>
      <p className="mt-1 text-xs text-muted-foreground">
        {runtimeTarget && manifest && !matchesTarget
          ? "The selected evidence does not match this deployment."
          : "Activation needs approved evidence that matches this deployment."}{" "}
        Emergency off stops Eve at once.
      </p>
      {unconfirmed ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Whether Eve’s release is on is not confirmed until what is stored has
          been read.
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <AlertDialog>
          <AlertDialogTrigger
            disabled={activateUnavailable}
            render={
              <Button
                size="sm"
                variant={activateUnavailable ? "outline" : "default"}
              >
                Activate this deployment
              </Button>
            }
          />
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                Activate Eve for this exact deployment?
              </AlertDialogTitle>
              <AlertDialogDescription>
                This is the only button that can switch Eve on. Before it does,
                the server checks again that the evidence matches this
                deployment, both reviews are approved, the policy is ready and
                every kill switch is clear. Then a 15-minute trial run starts.
              </AlertDialogDescription>
              <p className="break-all text-sm">
                {manifest
                  ? `Manifest SHA-256: ${manifest.contentHash}`
                  : "The selected manifest is no longer on this page."}
              </p>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                disabled={activateUnavailable}
                onClick={() =>
                  onMutate({
                    kind: "activate",
                    expectedStateVersion: governance?.stateVersion,
                    justification: explanation,
                    manifestId: manifest?.id,
                  })
                }
              >
                Activate and start trial run
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        {governance?.releaseEnabled && !unconfirmed ? (
          <Button
            size="sm"
            variant="outline"
            focusableWhenDisabled={isPending}
            disabled={isPending || explanation.length === 0}
            onClick={() =>
              onMutate({
                kind: "safety_control",
                expectedStateVersion: governance.stateVersion,
                mode: "disable",
                reason: explanation,
              })
            }
          >
            Disable release (no emergency)
          </Button>
        ) : null}
        <Button
          size="sm"
          variant={emergencyOffUnavailable ? "outline" : "destructive"}
          focusableWhenDisabled={stopPending}
          disabled={emergencyOffUnavailable}
          onClick={() =>
            onMutate({
              kind: "safety_control",
              expectedStateVersion: governance?.stateVersion,
              mode: "emergency_off",
              reason: explanation,
            })
          }
        >
          Emergency off
        </Button>
        {governance?.emergencyOff && !unconfirmed ? (
          <Button
            size="sm"
            variant="outline"
            focusableWhenDisabled={isPending}
            disabled={isPending || explanation.length === 0}
            onClick={() =>
              onMutate({
                kind: "safety_control",
                expectedStateVersion: governance.stateVersion,
                mode: "clear_emergency",
                reason: explanation,
              })
            }
          >
            Clear emergency (keep release off)
          </Button>
        ) : null}
      </div>
    </section>
  );
}

function LaunchCanarySection({
  explanation,
  formatDateTime,
  isPending,
  launch,
  onMutate,
}: {
  explanation: string;
  formatDateTime: LocaleFormatters["formatDateTime"];
  isPending: boolean;
  launch: LaunchRecord;
  onMutate: (body: LaunchReadinessMutationBody) => void;
}) {
  return (
    <section
      className="space-y-3 rounded-lg border p-4"
      aria-labelledby="eve-launch-canary-title"
    >
      <h3 id="eve-launch-canary-title" className="text-sm font-medium">
        15-minute trial run in progress
      </h3>
      <p className="text-xs text-muted-foreground">
        Mark it passed before {formatDateTime(launch.canaryDeadline)}. If it
        fails or time runs out, Eve is switched off with emergency off.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          focusableWhenDisabled={isPending}
          disabled={isPending || explanation.length === 0}
          onClick={() =>
            onMutate({
              kind: "canary",
              launchId: launch.id,
              reason: explanation,
              results: COMPLETE_CANARY_RESULTS,
              status: "completed",
            })
          }
        >
          Mark every trial check passed
        </Button>
        <Button
          size="sm"
          variant="destructive"
          focusableWhenDisabled={isPending}
          disabled={isPending || explanation.length === 0}
          onClick={() =>
            onMutate({
              kind: "canary",
              launchId: launch.id,
              reason: explanation,
              results: FAILED_CANARY_RESULTS,
              status: "failed",
            })
          }
        >
          Fail the trial and switch Eve off
        </Button>
      </div>
    </section>
  );
}

const RELEASE = "release";

function heldThing(body: LaunchReadinessMutationBody) {
  return body.kind === "manifest" ||
    body.kind === "review" ||
    body.kind === "permission"
    ? body.kind
    : RELEASE;
}

export function EveLaunchReadinessPanel() {
  const queryClient = useQueryClient();
  const { formatDateTime } = useLocaleFormat();
  const [manifestJson, setManifestJson] = useState("");
  const [manifestPage, setManifestPage] = useState(0);
  const [selectedManifestId, setSelectedManifestId] = useState<string | null>();
  const [profileId, setProfileId] = useState("");
  const [reason, setReason] = useState("");
  const [manifestError, setManifestError] = useState<string>();
  const manifestRef = useRef<HTMLTextAreaElement>(null);

  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => loadReadiness(),
    refetchInterval: 15_000,
    retry: false,
  });

  const older = useQuery({
    queryKey: [...QUERY_KEY, manifestPage],
    queryFn: () => loadReadiness(manifestPage),
    enabled: manifestPage > 0,
    gcTime: 0,
    refetchInterval: 15_000,
    retry: false,
  });

  const reread = useRereadAfterUnknown(QUERY_KEY, query);

  const mutation = useMutation({
    mutationFn: mutateReadiness,
    onSettled(_data, _error, body) {
      if (
        manifestPage > 0 &&
        (body.kind === "review" || body.kind === "activate")
      ) {
        runDetached(older.refetch());
      }
    },
    async onSuccess(data) {
      queryClient.setQueryData(QUERY_KEY, data);
      // Activation, safety controls, and canary failures all write
      // eve_governance_state, so the separately cached governance panel must
      // refetch instead of showing release/emergency state from before the call.
      await queryClient.invalidateQueries({
        queryKey: EVE_GOVERNANCE_QUERY_KEY,
      });
    },
    onError(error, body) {
      reread.afterWriteError(error, heldThing(body));

      if (isUnknownOutcome(error)) {
        runDetached(
          queryClient.invalidateQueries({
            queryKey: EVE_GOVERNANCE_QUERY_KEY,
          }),
        );
      }
    },
  });

  const busy = mutation.isPending || reread.unavailable;
  const refused = reread.settledError(mutation.error);
  const governance = query.data?.governance;
  const page = manifestPage === 0 ? query : older;
  const pageConfirmed = page.isSuccess && !reread.unavailable;
  const manifests = pageConfirmed ? page.data.manifests : [];
  const latestManifest = query.data?.manifests[0];
  const manifest = manifests.find((item) => item.id === selectedManifestId);

  const manifestBusy =
    busy ||
    page.isError ||
    query.isError ||
    (manifestPage > 0 && older.isFetching);

  const launch = query.data?.latestLaunch;
  const explanation = reason.trim();

  if (selectedManifestId === undefined && query.data) {
    setSelectedManifestId(latestManifest?.id ?? null);
  }

  const rejectManifest = (message: string) => {
    setManifestError(message);
    manifestRef.current?.focus();
  };

  const submitManifest = () => {
    if (busy) {
      return;
    }

    if (manifestJson.trim().length === 0) {
      rejectManifest("Paste the signed-off launch evidence.");

      return;
    }

    let document: JsonValue;

    try {
      document = jsonValueSchema.parse(JSON.parse(manifestJson));
    } catch {
      rejectManifest("The launch evidence must be valid JSON.");

      return;
    }

    setManifestError(undefined);
    mutation.mutate({ kind: "manifest", document });
  };

  const setPermission = (permission: EveLaunchPermission, enabled: boolean) => {
    mutation.mutate({
      kind: "permission",
      enabled,
      permission,
      profileId: profileId.trim(),
      reason: explanation,
    });
  };

  return (
    <Card id="eve-launch-readiness">
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          <span className="flex items-center gap-2">
            <Rocket aria-hidden="true" className="size-5" />
            Launch readiness
          </span>
        </CardTitle>
        <CardDescription>
          Eve goes live in four steps: import signed-off evidence for this exact
          deployment, get it approved by a release reviewer and a security
          reviewer (two different people), activate it, then pass a 15-minute
          trial run. Importing or reviewing evidence never switches Eve on.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {mutation.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            Updating launch readiness…
          </p>
        ) : null}
        <UnconfirmedWriteAlert
          title="Launch change not confirmed"
          write={reread.write}
          readFailed={reread.readFailed}
          readLabel="Reload launch readiness"
          onReadAgain={reread.readAgain}
        />
        {query.error || refused ? (
          <Alert variant="destructive">
            <AlertDescription>
              {query.error?.message ?? refused?.message}
            </AlertDescription>
          </Alert>
        ) : null}
        <LaunchReadinessStatusGrid
          isLoading={query.isLoading}
          manifest={latestManifest}
          runtimeTarget={query.data?.runtimeTarget}
          unconfirmed={reread.unavailable}
        />

        <LaunchManifestImportSection
          error={manifestError}
          isPending={busy}
          manifestJson={manifestJson}
          manifestRef={manifestRef}
          onManifestJsonChange={(value) => {
            setManifestJson(value);
            setManifestError(undefined);
          }}
          onSubmit={submitManifest}
        />

        {manifestPage > 0 && older.isLoading ? (
          <p role="status">Loading older manifests…</p>
        ) : null}
        {manifestPage > 0 && older.isError ? (
          <Alert variant="destructive">
            <AlertDescription>{older.error.message}</AlertDescription>
          </Alert>
        ) : null}
        {manifests.length > 0 || manifestPage > 0 ? (
          <LaunchManifestPicker
            disabled={busy || page.isLoading}
            page={manifestPage}
            hasOlder={Boolean(page.data?.hasOlderManifests)}
            onPageChange={(next) => {
              setManifestPage(next);
              setSelectedManifestId(null);
              setReason("");
            }}
            manifests={manifests}
            selected={manifest}
            onSelect={(id) => {
              setSelectedManifestId(id);
              setReason("");
            }}
          />
        ) : null}

        {selectedManifestId && !manifest && pageConfirmed ? (
          <p role="status" className="text-sm text-muted-foreground">
            The selected manifest is no longer on this page. Choose a manifest
            to continue.
          </p>
        ) : null}

        <LaunchReasonSection reason={reason} onReasonChange={setReason} />

        {manifest ? (
          <LaunchIndependentReviewSection
            key={manifest.id}
            canReview={Boolean(query.data?.canReview)}
            explanation={explanation}
            isPending={manifestBusy}
            manifest={manifest}
            onReview={({ decision, reviewerRole }) =>
              mutation.mutate({
                kind: "review",
                decision,
                manifestId: manifest.id,
                reviewerRole,
                summary: explanation,
              })
            }
          />
        ) : null}

        <LaunchPermissionsSection
          explanation={explanation}
          isPending={busy}
          profileId={profileId}
          onProfileIdChange={setProfileId}
          onSetPermission={setPermission}
        />

        <LaunchReleaseControlsSection
          governance={governance}
          canActivate={Boolean(query.data?.canActivate) && !manifestBusy}
          explanation={explanation}
          isPending={busy}
          manifest={manifest}
          onMutate={(body) => mutation.mutate(body)}
          runtimeTarget={query.data?.runtimeTarget}
          stopPending={mutation.isPending || reread.held(RELEASE)}
          unconfirmed={reread.unavailable}
        />

        {launch?.status === "active" && !reread.unavailable ? (
          <LaunchCanarySection
            explanation={explanation}
            formatDateTime={formatDateTime}
            isPending={busy}
            launch={launch}
            onMutate={(body) => mutation.mutate(body)}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}
