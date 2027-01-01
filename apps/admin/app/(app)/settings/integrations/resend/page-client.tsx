"use client";

import type { ReceivingImpact } from "@asym/api/email/receiving/answers";
import {
  resendConnectAnswerSchema,
  resendConnectionStateAnswerSchema,
  resendConnectRefusalSchema,
  resendDisconnectAnswerSchema,
} from "@asym/api/email/resend-answers";
import type { ResendConnectionStateAnswer } from "@asym/api/email/resend-answers";
import { ownApiFetch } from "@asym/database/own-api";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";

import { runDetached } from "../../../_lib/route-guards";

import { ReceivingSection } from "./receiving/receiving-section";
import { useReceiving } from "./receiving/use-receiving";
import { toResendConnectPayload } from "./resend-form-schema";
import type { ResendConnectFormValues } from "./resend-form-schema";
import { ResendConnectedView, ResendDisconnectedView } from "./resend-sections";
import { ResendTestDialog } from "./resend-test-dialog";
import { useResendConnectForm, useResendTestForm } from "./use-resend-forms";

import type {
  DeliverabilityWarning,
  DomainAuthentication,
  SenderIdentity,
  ResendInboundProof,
} from "@asym/email/types";

import {
  isUnknownOutcome,
  readRoute,
  RefusedWrite,
  unreadAnswer,
  writeRoute,
  writeRouteWithRefusal,
} from "@/features/mission-control/route-answer";
import { writeTestSend } from "@/features/mission-control/test-send-answer";
import { UnconfirmedWriteAlert } from "@/features/mission-control/unconfirmed-write-alert";
import { useRereadAfterUnknown } from "@/features/mission-control/use-reread-after-unknown";
import type { ReadSource } from "@/features/mission-control/use-reread-after-unknown";

const CONNECTION_KEY = ["admin", "email", "resend-connection"] as const;
const TEST_SEND_KEY = ["admin", "email", "resend-test-send"] as const;

const TEST_SENDS_ARE_NEVER_READ: ReadSource = {
  refetch: async () => ({ isSuccess: false }),
};

const UNREAD_SETTINGS = unreadAnswer("Email delivery settings");

const UNKNOWN_CONNECT =
  "Resend may have been connected, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";

const UNKNOWN_DISCONNECT =
  "Resend may have been disconnected, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";

const JSON_HEADERS = { "Content-Type": "application/json" };

type ConnectionStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "error"
  | "unread";

type TestEmailStatus = "idle" | "sending" | "success" | "error" | "unknown";

interface ConnectionState {
  status: ConnectionStatus;
  sendReady: boolean;
  hasValidationMetadata: boolean;
  persisted: boolean;
  inboundProof?: ResendInboundProof;
  apiKeyHint?: string;
  validatedAt?: string;
  senderIdentities: SenderIdentity[];
  domainAuthentication: DomainAuthentication[];
  deliverabilityScore: number;
  warnings: DeliverabilityWarning[];
  error?: string;
}

type ConnectionRead =
  | { ok: true; data: ResendConnectionStateAnswer }
  | { ok: false; error: string };

function failureText(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}

async function readConnection(): Promise<ConnectionRead> {
  try {
    const data = await readRoute(
      () =>
        ownApiFetch("/api/email/connect", {
          method: "GET",
          headers: JSON_HEADERS,
        }),
      resendConnectionStateAnswerSchema,
      {
        refused: "Failed to load Resend connection status",
        unread: UNREAD_SETTINGS,
      },
    );

    return { ok: true, data };
  } catch (error) {
    return { ok: false, error: failureText(error, UNREAD_SETTINGS) };
  }
}

function connectionFromRead(
  data: ResendConnectionStateAnswer,
): ConnectionState {
  if (!data.connected) {
    return {
      status: "disconnected",
      sendReady: data.sendReady,
      hasValidationMetadata: false,
      persisted: data.persisted ?? true,
      validatedAt: undefined,
      senderIdentities: [],
      domainAuthentication: [],
      deliverabilityScore: 0,
      warnings: data.warnings ?? [],
      error: data.error,
    };
  }

  return {
    status: "connected",
    inboundProof: data.inboundProof,
    sendReady: data.sendReady,
    hasValidationMetadata:
      data.senderIdentities !== undefined ||
      data.domainAuthentication !== undefined ||
      data.deliverabilityScore !== undefined,
    persisted: data.persisted ?? true,
    apiKeyHint: data.apiKeyHint ?? undefined,
    validatedAt: data.validatedAt,
    senderIdentities: data.senderIdentities ?? [],
    domainAuthentication: data.domainAuthentication ?? [],
    deliverabilityScore: data.deliverabilityScore ?? 0,
    warnings: data.warnings ?? [],
    error: data.error,
  };
}

export default function ResendSettingsPage() {
  const receiving = useReceiving();
  const [showApiKey, setShowApiKey] = useState(false);
  const [showTestDialog, setShowTestDialog] = useState(false);
  const [testStatus, setTestStatus] = useState<TestEmailStatus>("idle");
  const [testError, setTestError] = useState<string | null>(null);

  const testSend = useRereadAfterUnknown(
    TEST_SEND_KEY,
    TEST_SENDS_ARE_NEVER_READ,
  );

  const [connection, setConnection] = useState<ConnectionState>({
    status: "disconnected",
    sendReady: false,
    hasValidationMetadata: false,
    persisted: true,
    senderIdentities: [],
    domainAuthentication: [],
    deliverabilityScore: 0,
    warnings: [],
  });

  const [isHydratingConnection, setIsHydratingConnection] = useState(true);
  const readSeq = useRef(0);
  const appliedRead = useRef(0);

  const [storedSender, setStoredSender] = useState<Omit<
    ResendConnectFormValues,
    "apiKey"
  > | null>(null);

  const applyRead = useCallback((seq: number, read: ConnectionRead) => {
    if (seq < appliedRead.current) {
      return false;
    }

    appliedRead.current = seq;

    if (!read.ok) {
      setConnection((prev) => ({
        ...prev,
        status: "unread",
        error: read.error,
      }));

      return false;
    }

    setConnection(connectionFromRead(read.data));

    return true;
  }, []);

  const reread = useRereadAfterUnknown<ResendConnectionStateAnswer>(
    CONNECTION_KEY,
    {
      refetch: async () => {
        const seq = ++readSeq.current;
        const read = await readConnection();

        return {
          isSuccess: applyRead(seq, read),
          data: read.ok ? read.data : undefined,
        };
      },
    },
    (things, stored) => {
      if (!things.includes("connect") || !stored?.connected) {
        return;
      }

      if (!(stored.persisted ?? true)) {
        return;
      }

      setStoredSender({
        fromEmail: stored.defaultFromEmail ?? "",
        fromName: stored.defaultFromName ?? "",
        replyToEmail: stored.replyToEmail ?? "",
      });
    },
  );

  const disconnectHeld = reread.held("disconnect");

  const beginMountRead = useEffectEvent(() => {
    const ticket = reread.readStarted();

    return (isSuccess: boolean) => reread.readApplied(ticket, { isSuccess });
  });

  const [previousConnection, setPreviousConnection] = useState<{
    connection: ConnectionState;
    sender: { fromEmail: string; fromName: string; replyToEmail: string };
  } | null>(null);

  const connectForm = useResendConnectForm({
    onSubmit: async (value) => {
      setConnection((prev) => ({
        ...prev,
        status: "connecting",
        error: undefined,
      }));

      try {
        const data = await writeRouteWithRefusal(
          () =>
            ownApiFetch("/api/email/connect", {
              method: "POST",
              headers: JSON_HEADERS,
              body: JSON.stringify(toResendConnectPayload(value)),
            }),
          resendConnectAnswerSchema,
          resendConnectRefusalSchema,
          { refused: "Failed to connect", unknown: UNKNOWN_CONNECT },
        );

        setPreviousConnection(null);
        setConnection({
          status: "connected",
          inboundProof: data.inboundProof,
          sendReady: data.sendReady,
          hasValidationMetadata:
            data.senderIdentities !== undefined ||
            data.domainAuthentication !== undefined ||
            data.deliverabilityScore !== undefined,
          persisted: data.persisted ?? true,
          apiKeyHint: data.apiKeyHint ?? value.apiKey.slice(-4),
          validatedAt: data.validatedAt,
          senderIdentities: data.senderIdentities ?? [],
          domainAuthentication: data.domainAuthentication ?? [],
          deliverabilityScore: data.deliverabilityScore ?? 0,
          warnings: data.warnings ?? [],
        });

        runDetached(receiving.readAgain());

        if (data.persisted ?? true) {
          connectForm.reset({
            apiKey: "",
            fromEmail: value.fromEmail,
            fromName: value.fromName,
            replyToEmail: value.replyToEmail,
          });

          toast.success("Resend connected!", {
            description: "Your API key has been validated successfully",
          });
        } else {
          toast.warning("Resend validated for this session", {
            description:
              "This environment cannot persist the connection yet, so the key remains available only until refresh.",
          });
        }
      } catch (error) {
        const message = failureText(error, "Failed to connect");

        if (isUnknownOutcome(error)) {
          setPreviousConnection(null);
          setConnection((prev) => ({
            ...prev,
            status: "disconnected",
            error: undefined,
            warnings: [],
          }));
          toast.error("Resend may have been connected", {
            description: message,
          });
          reread.afterWriteError(error, "connect");
          runDetached(receiving.readAgain());

          return;
        }

        const refusal =
          error instanceof RefusedWrite
            ? resendConnectRefusalSchema.safeParse(error.payload)
            : null;

        setConnection((prev) => ({
          ...prev,
          status: "error",
          error: message,
          warnings: refusal?.success ? (refusal.data.warnings ?? []) : [],
        }));
        toast.error("Connection failed", { description: message });
      }
    },
  });

  const testForm = useResendTestForm({
    onSubmit: async (value) => {
      setTestStatus("sending");
      setTestError(null);

      try {
        await writeTestSend(() =>
          ownApiFetch("/api/email/test-send", {
            method: "POST",
            headers: JSON_HEADERS,
            body: JSON.stringify({
              apiKey: connectForm.getFieldValue("apiKey") || undefined,
              toEmail: value.testEmail,
              fromEmail: connectForm.getFieldValue("fromEmail") || undefined,
              fromName: connectForm.getFieldValue("fromName") || undefined,
            }),
          }),
        );

        setTestStatus("success");
        runDetached(receiving.readAgain());
        toast.success("Test email sent!", {
          description: `Check ${value.testEmail} for the test email`,
        });
      } catch (error) {
        if (isUnknownOutcome(error)) {
          testSend.afterWriteError(error);
          setTestStatus("idle");

          return;
        }

        setTestError(failureText(error, "Failed to send test email"));
        setTestStatus("error");
      }
    },
  });

  useEffect(() => {
    let active = true;
    const seq = ++readSeq.current;
    const applied = beginMountRead();

    const load = async () => {
      const read = await readConnection();

      if (!active) {
        return;
      }

      if (read.ok) {
        connectForm.reset({
          apiKey: "",
          fromEmail: read.data.defaultFromEmail ?? "",
          fromName: read.data.defaultFromName ?? "",
          replyToEmail: read.data.replyToEmail ?? "",
        });
      }

      applied(applyRead(seq, read));
      setIsHydratingConnection(false);
    };

    runDetached(load());

    return () => {
      active = false;
    };
  }, [applyRead, connectForm]);

  useEffect(() => {
    if (storedSender) {
      connectForm.reset({ apiKey: "", ...storedSender });
    }
  }, [connectForm, storedSender]);

  const handleDisconnect = async (
    reviewed: ReceivingImpact,
  ): Promise<boolean> => {
    try {
      const data = await writeRoute(
        () =>
          ownApiFetch("/api/email/connect", {
            method: "DELETE",
            body: JSON.stringify(reviewed),
            headers: JSON_HEADERS,
          }),
        resendDisconnectAnswerSchema,
        {
          refused: "Unable to disconnect Resend.",
          unknown: UNKNOWN_DISCONNECT,
        },
      );

      setConnection({
        status: "disconnected",
        sendReady: false,
        hasValidationMetadata: false,
        persisted: data.persisted,
        validatedAt: undefined,
        senderIdentities: [],
        domainAuthentication: [],
        deliverabilityScore: 0,
        warnings: [],
      });
      connectForm.setFieldValue("apiKey", "");
      runDetached(receiving.readAgain());
      toast.info("Resend disconnected");

      return true;
    } catch (error) {
      const message = failureText(error, "Unable to disconnect Resend.");

      if (isUnknownOutcome(error)) {
        toast.error("Resend may have been disconnected", {
          description: message,
        });
        reread.afterWriteError(error, "disconnect");
        runDetached(receiving.readAgain());
      } else {
        if (error instanceof RefusedWrite && error.status === 409) {
          await receiving.readAgain();
        }

        toast.error("Disconnect failed", { description: message });
      }

      throw new Error(message, { cause: error });
    }
  };

  const handleTestDialogOpenChange = (open: boolean) => {
    setShowTestDialog(open);

    if (open) {
      testForm.reset({ testEmail: "" });
      setTestStatus("idle");
      setTestError(null);
    }
  };

  const handleSendAnother = () => {
    testSend.releaseByChoice();
    setTestStatus("idle");
    setTestError(null);
  };

  if (isHydratingConnection) {
    return (
      <PageShell
        title="Email delivery"
        description="Send receipts and email through your own verified domain with Resend."
        density="compact"
      >
        <div className="flex flex-col gap-4" role="status">
          <span className="sr-only">Loading email delivery settings…</span>
          <Skeleton className="h-40 rounded-xl" />
          <Skeleton className="h-64 rounded-xl" />
        </div>
      </PageShell>
    );
  }

  const canSendTestEmail = connection.sendReady;

  return (
    <PageShell
      title="Email delivery"
      description="Send receipts and email through your own verified domain with Resend."
      density="compact"
    >
      <div className="flex flex-col gap-8">
        <UnconfirmedWriteAlert
          title={
            disconnectHeld
              ? "Resend may have been disconnected"
              : "Resend may have been connected"
          }
          write={reread.write}
          readFailed={reread.readFailed}
          readLabel="Reload Resend status"
          onReadAgain={reread.readAgain}
        />
        {connection.status === "connected" ? (
          <ResendConnectedView
            canSendTestEmail={canSendTestEmail}
            connection={connection}
            receivingStatus={
              receiving.isRefreshing ? undefined : receiving.status
            }
            receivingBusy={receiving.isBusy}
            unconfirmed={disconnectHeld}
            onReconnect={() => {
              setPreviousConnection({
                connection,
                sender: {
                  fromEmail: connectForm.getFieldValue("fromEmail"),
                  fromName: connectForm.getFieldValue("fromName"),
                  replyToEmail: connectForm.getFieldValue("replyToEmail") ?? "",
                },
              });
              setConnection({
                ...connection,
                status: "disconnected",
                error: undefined,
              });
              setShowApiKey(false);
            }}
            onDisconnect={handleDisconnect}
            onOpenTestDialog={() => handleTestDialogOpenChange(true)}
          />
        ) : (
          <ResendDisconnectedView
            connectHeld={reread.unavailable}
            connectionWarnings={connection.warnings}
            onCancelReconnect={
              previousConnection
                ? () => {
                    connectForm.reset({
                      ...previousConnection.sender,
                      apiKey: "",
                    });
                    setConnection(previousConnection.connection);
                    setPreviousConnection(null);
                    setShowApiKey(false);
                  }
                : undefined
            }
            connectionError={connection.error}
            connectionStatus={connection.status}
            form={connectForm}
            showApiKey={showApiKey}
            onToggleApiKeyVisibility={() =>
              setShowApiKey((currentValue) => !currentValue)
            }
          />
        )}

        <ReceivingSection receiving={receiving} />

        <ResendTestDialog
          form={testForm}
          fromEmail={connectForm.getFieldValue("fromEmail") ?? ""}
          fromName={connectForm.getFieldValue("fromName") ?? ""}
          open={showTestDialog}
          testError={testSend.write?.message ?? testError}
          testStatus={testSend.unavailable ? "unknown" : testStatus}
          onOpenChange={handleTestDialogOpenChange}
          onSendAnother={handleSendAnother}
        />
      </div>
    </PageShell>
  );
}
