"use client";

import {
  receivingImpactSchema,
  sameReceivingImpact,
} from "@asym/api/email/receiving/answers";
import type {
  ReceivingImpact,
  ReceivingStatus,
} from "@asym/api/email/receiving/answers";
import {
  MetricCard,
  MetricGrid,
} from "@asym/ui/components/primitives/metric-card";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@asym/ui/components/shadcn/input-group";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  ExternalLink,
  Globe,
  Info,
  Key,
  Loader2,
  RefreshCw,
  Send,
  XCircle,
} from "lucide-react";
import { useId, useState } from "react";
import type { ReactNode } from "react";
import { z } from "zod";

import {
  isBoolean,
  isNumber,
  isString,
  runDetached,
} from "../../../_lib/route-guards";

import { ReceivingProblem } from "./receiving/receiving-parts";
import { endOfReceiving, hasKey } from "./receiving/receiving-words";
import { formatValidatedAtUtcLabel } from "./validated-at";

import type {
  ResendConnectFormApi,
  ResendTestFormApi,
} from "./use-resend-forms";
import type {
  DeliverabilityWarning,
  DomainAuthentication,
  SenderIdentity,
  ResendInboundProof,
} from "@asym/email/types";

type ConnectionStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "error"
  | "unread";

type TestEmailStatus = "idle" | "sending" | "success" | "error" | "unknown";

const CONNECTION_NOTICE_TITLES: Partial<Record<ConnectionStatus, string>> = {
  error: "Connection failed",
  unread: "Connection status couldn’t be read",
};

const DISCONNECT_UNCONFIRMED =
  "Whether Resend is still connected is not confirmed until what is stored has been read.";

interface ConnectedConnectionSummary {
  persisted: boolean;
  inboundProof?: ResendInboundProof;
  apiKeyHint?: string;
  hasValidationMetadata: boolean;
  sendReady: boolean;
  validatedAt?: string;
  senderIdentities: SenderIdentity[];
  domainAuthentication: DomainAuthentication[];
  deliverabilityScore: number;
  warnings: DeliverabilityWarning[];
}

interface ResendConnectedViewProps {
  canSendTestEmail: boolean;
  connection: ConnectedConnectionSummary;
  receivingStatus: ReceivingStatus | undefined;
  receivingBusy?: boolean;
  unconfirmed?: boolean;
  onDisconnect: (reviewed: ReceivingImpact) => Promise<boolean>;
  onReconnect?: () => void;
  onOpenTestDialog: () => void;
}

interface ResendDisconnectedViewProps {
  connectHeld?: boolean;
  onCancelReconnect?: () => void;
  connectionError?: string;
  connectionWarnings: DeliverabilityWarning[];
  connectionStatus: ConnectionStatus;
  form: ResendConnectFormApi;
  showApiKey: boolean;
  onToggleApiKeyVisibility: () => void;
}

interface ResendTestDialogProps {
  form: ResendTestFormApi;
  open: boolean;
  testStatus: TestEmailStatus;
  testError: string | null;
  fromName: string;
  fromEmail: string;
  onOpenChange: (open: boolean) => void;
  onSendAnother: () => void;
}

const renderableErrorObjectSchema = z.object({
  message: z.string().min(1),
});

function getRenderableErrors(field: {
  form: { state: { submissionAttempts: number } };
  state: {
    meta: {
      errors: unknown[];
      isTouched: boolean;
    };
  };
}) {
  if (
    !field.state.meta.isTouched &&
    field.form.state.submissionAttempts === 0
  ) {
    return [];
  }

  const items: { message: string }[] = [];

  for (const issue of field.state.meta.errors) {
    if (
      issue === null ||
      issue === undefined ||
      issue === "" ||
      issue === false ||
      issue === 0
    ) {
      continue;
    }

    if (isString(issue)) {
      items.push({ message: issue });
      continue;
    }

    const parsed = renderableErrorObjectSchema.safeParse(issue);

    if (parsed.success) {
      items.push({ message: parsed.data.message });
      continue;
    }

    if (isNumber(issue) || isBoolean(issue)) {
      items.push({ message: String(issue) });
    }
  }

  return items;
}

const WARNING_TITLES = new Map<string, string>([
  ["DEFAULT_FROM_EMAIL_DOMAIN_NOT_VERIFIED", "Sender domain not verified"],
  ["DOMAIN_NOT_VERIFIED", "Domain not verified"],
  ["NO_DOMAINS", "No sending domain"],
  ["INBOUND_RECOVERY_INCOMPLETE", "Recent replies need another check"],
  ["INBOUND_RECOVERY_PENDING", "Checking recent replies"],
  ["RESTRICTED_API_KEY", "Limited API key permissions"],
  ["API_KEY_METADATA_UNAVAILABLE", "API key details unavailable"],
  ["DOMAIN_DETAILS_INCOMPLETE", "Domain details incomplete"],
  ["DOMAIN_LIST_INCOMPLETE", "Domain list incomplete"],
  ["dmarc_policy_none", "DMARC policy is set to none"],
  ["dmarc_missing", "No DMARC record"],
  ["spf_missing", "No SPF record"],
  ["dkim_missing", "No DKIM record"],
]);

/**
 * The message without an opening sentence that only restates the title
 * ("Your DMARC policy is set to none." under "DMARC policy is set to
 * none"), so a recommendation says its point once.
 */
function warningBody(title: string, message: string): string {
  const match = /^(.*?[.!?])\s+(.+)$/s.exec(message.trim());

  if (!match) {
    return message;
  }

  const [, first, rest] = match;

  if (first === undefined || rest === undefined) {
    return message;
  }

  return first.toLowerCase().includes(title.toLowerCase()) ? rest : message;
}

function warningTitle(code: string): string {
  return WARNING_TITLES.get(code) ?? "Delivery setup notice";
}

function warningAlertVariant(
  severity: DeliverabilityWarning["severity"],
): "destructive" | "warning" | "info" {
  if (severity === "error") {
    return "destructive";
  }

  return severity === "warning" ? "warning" : "info";
}

function resolveSendDisabledReason(
  unconfirmed: boolean,
  connection: ConnectedConnectionSummary,
  blockingWarning: DeliverabilityWarning | undefined,
): string {
  if (unconfirmed) {
    return DISCONNECT_UNCONFIRMED;
  }

  if (!connection.hasValidationMetadata) {
    return "Reconnect Resend to refresh test-send readiness.";
  }

  if (blockingWarning?.message !== undefined) {
    return blockingWarning.message;
  }

  const needsDomainVerification =
    !connection.domainAuthentication.some((domain) => domain.valid) &&
    !connection.warnings.some(
      (warning) => warning.code === "RESTRICTED_API_KEY",
    );

  return needsDomainVerification
    ? "Verify a sending domain in Resend before sending a test."
    : "Reconnect Resend to refresh test-send readiness.";
}

export function ResendConnectedView({
  canSendTestEmail,
  connection,
  receivingStatus,
  receivingBusy = false,
  unconfirmed = false,
  onReconnect,
  onDisconnect,
  onOpenTestDialog,
}: ResendConnectedViewProps) {
  const [reviewed, setReviewed] = useState<ReceivingImpact | null>(null);

  const changed =
    reviewed &&
    receivingStatus &&
    !sameReceivingImpact(reviewed, receivingStatus);

  const unavailable = !receivingStatus || receivingBusy || unconfirmed;
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);
  let disconnectProblem = disconnectError;

  if (!receivingStatus) {
    disconnectProblem = "Cancel and check receiving before disconnecting.";
  } else if (changed) {
    disconnectProblem =
      "Receiving changed. Cancel and review the new details before disconnecting.";
  }

  const sendDisabledReasonId = useId();
  const sendable = canSendTestEmail && !unconfirmed;

  const blockingWarning = connection.warnings.find(
    (warning) => warning.severity === "error",
  );

  const sendDisabledReason = resolveSendDisabledReason(
    unconfirmed,
    connection,
    blockingWarning,
  );

  async function handleDisconnect() {
    if (!reviewed || changed || unavailable) {
      return;
    }

    if (!navigator.onLine) {
      setDisconnectError(
        "You’re offline. Nothing was sent. Reconnect and try again.",
      );

      return;
    }

    setIsDisconnecting(true);
    setDisconnectError(null);

    try {
      if (!(await onDisconnect(reviewed))) {
        throw new Error("Unable to disconnect Resend. Try again.");
      }

      setReviewed(null);
    } catch (error) {
      setDisconnectError(
        error instanceof Error
          ? error.message
          : "Unable to disconnect Resend. Try again.",
      );
    } finally {
      setIsDisconnecting(false);
    }
  }

  const authenticatedDomains = connection.domainAuthentication.filter(
    (domain) => domain.valid,
  ).length;

  const proofTime =
    connection.inboundProof?.status === "proved"
      ? connection.inboundProof.provedAt
      : null;

  const proofTimeLabel = formatValidatedAtUtcLabel(proofTime ?? undefined);
  const validatedAtLabel = formatValidatedAtUtcLabel(connection.validatedAt);
  const replyDomain = connection.inboundProof?.domain;
  let inboundProofNotice: ReactNode = null;

  if (!receivingStatus || unconfirmed || !receivingStatus.isConnected) {
    inboundProofNotice = (
      <CardDescription>
        Reply delivery hasn’t been confirmed. See Receiving mail below.
      </CardDescription>
    );
  } else if (
    replyDomain &&
    receivingStatus.movedDomains.includes(replyDomain.toLowerCase())
  ) {
    inboundProofNotice = (
      <CardDescription>
        Only your own Resend account can receive mail for {replyDomain}. See
        Receiving mail below for its status.
      </CardDescription>
    );
  } else if (connection.inboundProof?.status === "proved") {
    inboundProofNotice = (
      <CardDescription>
        Replies to {connection.inboundProof.domain} are enabled.{" "}
        {proofTime && proofTimeLabel && (
          <>
            Domain verified <time dateTime={proofTime}>{proofTimeLabel}</time>.
          </>
        )}
      </CardDescription>
    );
  } else if (connection.inboundProof?.status === "unproved") {
    inboundProofNotice = (
      <CardDescription>
        Replies to {connection.inboundProof.domain ?? "your sender domain"} are
        held. Connect again with a key that can list domains to verify the
        domain and receive replies.
      </CardDescription>
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-lg">
                {unconfirmed ? "Connection not confirmed" : "Connection active"}
              </CardTitle>
              <CardDescription>
                API key: ********{connection.apiKeyHint ?? "----"}
              </CardDescription>
              {inboundProofNotice}
              {validatedAtLabel && connection.validatedAt ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  Last verified{" "}
                  <time dateTime={connection.validatedAt}>
                    {validatedAtLabel}
                  </time>
                </p>
              ) : null}
            </div>
            {connection.persisted && onReconnect && !unconfirmed && (
              <Button size="sm" variant="outline" onClick={onReconnect}>
                Reconnect
              </Button>
            )}
            <AlertDialog
              open={reviewed !== null}
              onOpenChange={(open) => {
                if (isDisconnecting) {
                  return;
                }

                setReviewed(
                  open && receivingStatus
                    ? receivingImpactSchema.parse(receivingStatus)
                    : null,
                );

                if (open) {
                  setDisconnectError(null);
                }
              }}
            >
              <AlertDialogTrigger
                render={
                  <Button size="sm" variant="outline" disabled={unavailable}>
                    Disconnect
                  </Button>
                }
              />
              <AlertDialogContent scrollable>
                <AlertDialogHeader>
                  <AlertDialogTitle>Disconnect Resend?</AlertDialogTitle>
                  <AlertDialogDescription render={<div />}>
                    <div className="flex flex-col gap-2 wrap-anywhere">
                      <p>
                        Receipts and other email stop sending until you connect
                        a key again. Your Resend account and domains are not
                        changed.
                      </p>
                      {receivingStatus && hasKey(receivingStatus) ? (
                        <p>
                          Asym erases all receiving keys and signing secrets,
                          too.
                        </p>
                      ) : null}
                      {receivingStatus &&
                        endOfReceiving(receivingStatus).map((line) => (
                          <p key={line}>{line}</p>
                        ))}
                    </div>
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <ReceivingProblem text={disconnectProblem} />
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={isDisconnecting}>
                    Cancel
                  </AlertDialogCancel>
                  <Button
                    variant="destructive"
                    disabled={
                      isDisconnecting || unavailable || Boolean(changed)
                    }
                    aria-busy={isDisconnecting}
                    onClick={() => runDetached(handleDisconnect())}
                  >
                    {isDisconnecting ? "Disconnecting…" : "Disconnect"}
                  </Button>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {connection.hasValidationMetadata ? (
            <MetricGrid
              label="Email delivery summary"
              // Three across a phone card left ~70px per label, so
              // "Deliverability" touched its tile edge.
              className="grid-cols-1 sm:grid-cols-3 [&>*:first-child]:col-span-1"
            >
              <MetricCard
                compactOnPhone
                label="Suggested senders"
                value={connection.senderIdentities.length}
              />
              <MetricCard
                compactOnPhone
                label="Verified domains"
                value={authenticatedDomains}
              />
              <MetricCard
                compactOnPhone
                label="Deliverability score"
                value={`${connection.deliverabilityScore}%`}
              />
            </MetricGrid>
          ) : (
            <Alert>
              <Info className="size-4 text-muted-foreground" />
              <AlertTitle>Reconnect required</AlertTitle>
              <AlertDescription>
                Reconnect Resend once to refresh verified domains, sender
                suggestions, and test-send readiness for this saved connection.
              </AlertDescription>
            </Alert>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button
              disabled={!sendable}
              aria-describedby={sendable ? undefined : sendDisabledReasonId}
              onClick={onOpenTestDialog}
            >
              <Send className="mr-2 size-4" />
              Send test email
            </Button>
            <ButtonLink
              href="https://resend.com/domains"
              target="_blank"
              rel="noopener noreferrer"
              variant="outline"
            >
              <ExternalLink aria-hidden="true" className="mr-2 size-4" />
              Open Resend dashboard{" "}
              <span className="sr-only">(opens in a new tab)</span>
            </ButtonLink>
          </div>
          {sendable ? null : (
            <p
              id={sendDisabledReasonId}
              className="text-sm text-muted-foreground"
            >
              {sendDisabledReason}
            </p>
          )}
        </CardContent>
      </Card>

      {connection.warnings.length > 0 ? (
        <div className="space-y-3">
          <h3 className="flex items-center gap-2 font-semibold text-foreground">
            <AlertTriangle className="size-4 text-warning" />
            Recommendations
          </h3>
          {connection.warnings.map((warning) => (
            <Alert
              key={`${warning.code}-${warning.message}`}
              variant={warningAlertVariant(warning.severity)}
            >
              <AlertTitle>{warningTitle(warning.code)}</AlertTitle>
              <AlertDescription>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span>
                    {warningBody(warningTitle(warning.code), warning.message)}
                  </span>
                  {warning.helpUrl ? (
                    <ButtonLink
                      href={warning.helpUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      size="sm"
                      variant="link"
                    >
                      Learn more{" "}
                      <ArrowRight aria-hidden="true" className="ml-1 size-3" />
                      <span className="sr-only">(opens in a new tab)</span>
                    </ButtonLink>
                  ) : null}
                </div>
              </AlertDescription>
            </Alert>
          ))}
        </div>
      ) : null}

      {connection.hasValidationMetadata &&
      connection.domainAuthentication.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              <span className="flex items-center gap-2">
                <Globe className="size-4 text-info" />
                Domain authentication
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {connection.domainAuthentication.map((domain) => (
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted p-3"
                key={domain.id}
              >
                <div>
                  <div className="font-medium text-foreground">
                    {domain.domain}
                  </div>
                  {domain.subdomain ? (
                    <div className="text-sm text-muted-foreground">
                      Subdomain: {domain.subdomain}
                    </div>
                  ) : null}
                </div>
                <Badge variant={domain.valid ? "success" : "warning"}>
                  {domain.valid ? "Verified" : "Pending"}
                </Badge>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

export function ResendDisconnectedView({
  connectHeld = false,
  onCancelReconnect,
  connectionError,
  connectionWarnings,
  connectionStatus,
  form,
  showApiKey,
  onToggleApiKeyVisibility,
}: ResendDisconnectedViewProps) {
  const pendingActionLabelId = useId();
  const noticeTitle = CONNECTION_NOTICE_TITLES[connectionStatus];

  const resendCredentialFieldId = "resend-api-key";
  const keyHelpId = `${resendCredentialFieldId}-help`;
  const keyErrorId = `${resendCredentialFieldId}-error`;

  const handleConnectSubmit = () => {
    if (connectHeld) {
      return;
    }

    runDetached(form.handleSubmit());
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        handleConnectSubmit();
      }}
    >
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="flex items-center gap-2">
              <Key className="size-5 text-muted-foreground" />
              {onCancelReconnect
                ? "Reconnect Resend"
                : "API key and sender defaults"}
            </h2>
          </CardTitle>
          {onCancelReconnect && (
            <CardDescription>
              Enter the key for the saved sender. Your current connection stays
              active until the new key is verified.
            </CardDescription>
          )}
        </CardHeader>
        <CardContent className="space-y-6">
          <form.Field name="apiKey">
            {(field) => {
              const errors = getRenderableErrors(field);

              return (
                <Field data-invalid={errors.length > 0}>
                  <FieldLabel htmlFor={resendCredentialFieldId}>
                    Resend API key <span className="text-destructive">*</span>
                  </FieldLabel>
                  <FieldContent>
                    <InputGroup>
                      <InputGroupInput
                        id={resendCredentialFieldId}
                        aria-invalid={errors.length > 0}
                        aria-describedby={
                          errors.length > 0
                            ? `${keyErrorId} ${keyHelpId}`
                            : keyHelpId
                        }
                        onBlur={field.handleBlur}
                        onChange={(event) =>
                          field.handleChange(event.target.value)
                        }
                        placeholder="re_xxxxxxxxxxxxxxxxxxxx"
                        type={showApiKey ? "text" : "password"}
                        value={field.state.value}
                      />
                      <InputGroupAddon align="inline-end">
                        <InputGroupButton
                          aria-label={
                            showApiKey ? "Hide API key" : "Show API key"
                          }
                          onClick={onToggleApiKeyVisibility}
                          size="icon-xs"
                        >
                          {showApiKey ? (
                            <EyeOff className="size-4 text-muted-foreground" />
                          ) : (
                            <Eye className="size-4 text-muted-foreground" />
                          )}
                        </InputGroupButton>
                      </InputGroupAddon>
                    </InputGroup>
                    <FieldDescription id={keyHelpId}>
                      Open{" "}
                      <a
                        href="https://resend.com/api-keys"
                        rel="noopener noreferrer"
                        target="_blank"
                      >
                        Resend API keys{" "}
                        <span className="sr-only">(opens in a new tab)</span>
                      </a>{" "}
                      to copy a key starting with re_. Use a sending key for
                      outbound email or a full-access key to verify your domain
                      and recover recent replies.
                    </FieldDescription>
                    <FieldError id={keyErrorId} errors={errors} />
                  </FieldContent>
                </Field>
              );
            }}
          </form.Field>

          <div className="grid gap-4 md:grid-cols-2">
            <form.AppField name="fromEmail">
              {(field) => (
                <field.TextField
                  inputClassName=""
                  label={
                    <>
                      From email <span className="text-destructive">*</span>
                    </>
                  }
                  placeholder="hello@yourdomain.com"
                  type="email"
                />
              )}
            </form.AppField>

            <form.AppField name="fromName">
              {(field) => (
                <field.TextField
                  label={
                    <>
                      From name <span className="text-destructive">*</span>
                    </>
                  }
                  placeholder="Your organization"
                />
              )}
            </form.AppField>
          </div>

          <form.AppField name="replyToEmail">
            {(field) => (
              <field.TextField
                label="Reply-to email (optional)"
                placeholder="support@yourdomain.com"
                type="email"
              />
            )}
          </form.AppField>

          {noticeTitle && connectionError ? (
            <Alert variant="destructive">
              <XCircle className="size-4" />
              <AlertTitle>{noticeTitle}</AlertTitle>
              <AlertDescription>{connectionError}</AlertDescription>
            </Alert>
          ) : null}

          {connectionWarnings.map((warning) => (
            <Alert
              key={`${warning.code}-${warning.message}`}
              variant={warningAlertVariant(warning.severity)}
            >
              <AlertTitle>{warningTitle(warning.code)}</AlertTitle>
              <AlertDescription>{warning.message}</AlertDescription>
            </Alert>
          ))}
        </CardContent>
        <CardFooter className="flex flex-wrap items-center justify-between gap-3 pt-6">
          <ButtonLink
            href="https://resend.com/signup"
            target="_blank"
            rel="noopener noreferrer"
            variant="outline"
          >
            <ExternalLink aria-hidden="true" className="mr-2 size-4" />
            Create Resend account{" "}
            <span className="sr-only">(opens in a new tab)</span>
          </ButtonLink>
          {onCancelReconnect && (
            <Button
              type="button"
              variant="outline"
              disabled={connectionStatus === "connecting"}
              onClick={onCancelReconnect}
            >
              Cancel
            </Button>
          )}
          <form.Subscribe
            selector={(state) => ({
              canSubmit: state.canSubmit,
              isSubmitting: state.isSubmitting,
            })}
          >
            {({ canSubmit, isSubmitting }) => (
              <div className="min-w-35">
                <Button
                  aria-labelledby={`${pendingActionLabelId}-8`}
                  focusableWhenDisabled={isSubmitting}
                  className="w-full"
                  disabled={!canSubmit || isSubmitting || connectHeld}
                  onClick={handleConnectSubmit}
                  type="button"
                >
                  <span id={`${pendingActionLabelId}-8`} className="sr-only">
                    {isSubmitting
                      ? "Connecting and checking recent replies…"
                      : "Connect Resend"}
                  </span>
                  {isSubmitting ? (
                    <>
                      <Loader2 className="mr-2 size-4 animate-spin" />
                      Connecting and checking recent replies…
                    </>
                  ) : (
                    "Connect Resend"
                  )}
                </Button>
              </div>
            )}
          </form.Subscribe>
        </CardFooter>
      </Card>
    </form>
  );
}

export function ResendTestDialog({
  form,
  open,
  testStatus,
  testError,
  fromName,
  fromEmail,
  onOpenChange,
  onSendAnother,
}: ResendTestDialogProps) {
  const pendingActionLabelId = useId();
  const sendHeld = testStatus === "unknown";

  const handleTestSubmit = () => {
    if (sendHeld) {
      return;
    }

    runDetached(form.handleSubmit());
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-md">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            handleTestSubmit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-center gap-2">
                <Send className="size-5 text-info" />
                Send test email
              </span>
            </DialogTitle>
            <DialogDescription>
              Send a test email to confirm your Resend configuration is working.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <form.AppField name="testEmail">
              {(field) => (
                <field.TextField
                  label="Recipient email"
                  placeholder="you@example.com"
                  type="email"
                />
              )}
            </form.AppField>

            <div className="rounded-lg border border-border bg-muted p-3 text-sm">
              <div className="grid grid-cols-2 gap-2 text-muted-foreground">
                <span className="text-muted-foreground">From:</span>
                <span className="font-medium">
                  {fromName} &lt;{fromEmail}&gt;
                </span>
                <span className="text-muted-foreground">Subject:</span>
                <span className="font-medium">Resend test email</span>
              </div>
            </div>

            {testStatus === "success" ? (
              <Alert variant="success">
                <CheckCircle2 className="size-4" />
                <AlertTitle>Email Sent!</AlertTitle>
                <AlertDescription>
                  Check your inbox for the test email.
                </AlertDescription>
              </Alert>
            ) : null}

            {testStatus === "error" && testError ? (
              <Alert variant="destructive">
                <XCircle className="size-4" />
                <AlertTitle>Failed to Send</AlertTitle>
                <AlertDescription>{testError}</AlertDescription>
              </Alert>
            ) : null}

            {testStatus === "unknown" && testError ? (
              <Alert variant="warning">
                <AlertTriangle className="size-4" />
                <AlertTitle>The test email may have been sent</AlertTitle>
                <AlertDescription>
                  <p>{testError}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onSendAnother}
                  >
                    Send another anyway
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}
          </div>

          <DialogFooter>
            <Button
              onClick={() => onOpenChange(false)}
              type="button"
              variant="outline"
            >
              {testStatus === "success" ? "Close" : "Cancel"}
            </Button>
            <form.Subscribe
              selector={(state) => ({
                canSubmit: state.canSubmit,
                isSubmitting: state.isSubmitting,
              })}
            >
              {({ canSubmit, isSubmitting }) => {
                let buttonLabel = "Send test";

                if (isSubmitting) {
                  buttonLabel = "Sending…";
                } else if (testStatus === "success") {
                  buttonLabel = "Send another";
                }

                let buttonContent: ReactNode = (
                  <>
                    <Send className="mr-2 size-4" />
                    Send Test
                  </>
                );

                if (isSubmitting) {
                  buttonContent = (
                    <>
                      <Loader2 className="mr-2 size-4 animate-spin" />
                      Sending…
                    </>
                  );
                } else if (testStatus === "success") {
                  buttonContent = (
                    <>
                      <RefreshCw className="mr-2 size-4" />
                      Send Another
                    </>
                  );
                }

                return (
                  <Button
                    aria-labelledby={`${pendingActionLabelId}-9`}
                    focusableWhenDisabled={isSubmitting}
                    disabled={!canSubmit || isSubmitting || sendHeld}
                    onClick={handleTestSubmit}
                    type="button"
                  >
                    <span id={`${pendingActionLabelId}-9`} className="sr-only">
                      {buttonLabel}
                    </span>
                    {buttonContent}
                  </Button>
                );
              }}
            </form.Subscribe>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
