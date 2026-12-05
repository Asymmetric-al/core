"use client";

import {
  resendConnectAnswerSchema,
  resendConnectionStateAnswerSchema,
  resendTestSendAnswerSchema,
} from "@asym/api/email/resend-answers";
import { ownApiFetch } from "@asym/database/own-api";
import { readErrorMessage } from "@asym/lib/http/fetch-result";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import React, { useEffect, useState } from "react";
import { toast } from "sonner";

import { toResendConnectPayload } from "./resend-form-schema";
import {
  ResendConnectedView,
  ResendDisconnectedView,
  ResendTestDialog,
} from "./resend-sections";
import { useResendConnectForm, useResendTestForm } from "./use-resend-forms";

import type {
  DeliverabilityWarning,
  DomainAuthentication,
  SenderIdentity,
} from "@asym/email/types";

import { unreadAnswer } from "@/features/mission-control/route-answer";

const UNREAD_SETTINGS = unreadAnswer("Email delivery settings");
const UNREAD_CONNECT =
  "Resend may have been connected, but its answer couldn’t be read. Reload the page to see the connection.";
const UNREAD_TEST_SEND =
  "The test email may have been sent, but its answer couldn’t be read. Check the inbox before you send another.";
const UNREAD_DISCONNECT =
  "Resend may have been disconnected, but its answer couldn’t be read. Reload the page to see the connection.";

type ConnectionStatus = "disconnected" | "connecting" | "connected" | "error";
type TestEmailStatus = "idle" | "sending" | "success" | "error";

interface ConnectionState {
  status: ConnectionStatus;
  sendReady: boolean;
  hasValidationMetadata: boolean;
  persisted: boolean;
  apiKeyHint?: string;
  validatedAt?: string;
  senderIdentities: SenderIdentity[];
  domainAuthentication: DomainAuthentication[];
  deliverabilityScore: number;
  warnings: DeliverabilityWarning[];
  error?: string;
}

export default function ResendSettingsPage() {
  const [showApiKey, setShowApiKey] = useState(false);
  const [showTestDialog, setShowTestDialog] = useState(false);
  const [testStatus, setTestStatus] = useState<TestEmailStatus>("idle");
  const [testError, setTestError] = useState<string | null>(null);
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

  const connectForm = useResendConnectForm({
    onSubmit: async (value) => {
      setConnection((prev) => ({
        ...prev,
        status: "connecting",
        error: undefined,
      }));

      try {
        const response = await ownApiFetch("/api/email/connect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(toResendConnectPayload(value)),
        });

        const payload: unknown = await response.json().catch(() => null);
        const parsed = resendConnectAnswerSchema.safeParse(payload);

        if (!parsed.success || !parsed.data.success) {
          const errorMessage = !response.ok
            ? readErrorMessage(payload) || "Failed to connect"
            : !parsed.success
              ? UNREAD_CONNECT
              : parsed.data.error || "Failed to connect";
          setConnection((prev) => ({
            ...prev,
            status: "error",
            error: errorMessage,
            warnings: parsed.success ? parsed.data.warnings || [] : [],
          }));
          toast.error("Connection failed", { description: errorMessage });
          return;
        }
        const data = parsed.data;

        setConnection({
          status: "connected",
          sendReady: data.sendReady,
          hasValidationMetadata:
            data.senderIdentities !== undefined ||
            data.domainAuthentication !== undefined ||
            data.deliverabilityScore !== undefined,
          persisted: data.persisted ?? true,
          apiKeyHint: data.apiKeyHint ?? value.apiKey.slice(-4),
          validatedAt: data.validatedAt,
          senderIdentities: data.senderIdentities || [],
          domainAuthentication: data.domainAuthentication || [],
          deliverabilityScore: data.deliverabilityScore || 0,
          warnings: data.warnings || [],
        });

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
      } catch {
        setConnection((prev) => ({
          ...prev,
          status: "error",
          error: "Network error. Please try again.",
        }));
        toast.error("Connection failed", { description: "Network error" });
      }
    },
  });

  const testForm = useResendTestForm({
    onSubmit: async (value) => {
      setTestStatus("sending");
      setTestError(null);

      try {
        const response = await ownApiFetch("/api/email/test-send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            apiKey: connectForm.getFieldValue("apiKey") || undefined,
            toEmail: value.testEmail,
            fromEmail: connectForm.getFieldValue("fromEmail") || undefined,
            fromName: connectForm.getFieldValue("fromName") || undefined,
          }),
        });

        const payload: unknown = await response.json().catch(() => null);
        const parsed = resendTestSendAnswerSchema.safeParse(payload);

        if (!parsed.success || !parsed.data.success) {
          const errorMessage = !parsed.success
            ? response.ok
              ? UNREAD_TEST_SEND
              : readErrorMessage(payload) || "Failed to send test email"
            : parsed.data.error || "Failed to send test email";
          setTestStatus("error");
          setTestError(errorMessage);
          return;
        }
        const data = parsed.data;

        setTestStatus("success");
        if (data.auditLogged === false) {
          toast.warning("Test email sent, but audit logging failed", {
            description:
              data.warning ||
              `Check ${value.testEmail} for the test email, then review server logs for the audit logging failure.`,
          });
          return;
        }

        toast.success("Test email sent!", {
          description: `Check ${value.testEmail} for the test email`,
        });
      } catch {
        setTestStatus("error");
        setTestError("Network error. Please try again.");
      }
    },
  });

  useResendConnectionHydration({
    setConnection,
    connectForm,
    setIsHydratingConnection,
  });

  const handleDisconnect = async (): Promise<boolean> => {
    try {
      const response = await ownApiFetch("/api/email/connect", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
      });
      const payload: unknown = await response.json().catch(() => null);
      const parsed = resendConnectionStateAnswerSchema.safeParse(payload);

      if (!response.ok || !parsed.success || !parsed.data.success) {
        toast.error("Disconnect failed", {
          description: !response.ok
            ? readErrorMessage(payload) || "Unable to disconnect Resend."
            : !parsed.success
              ? UNREAD_DISCONNECT
              : parsed.data.error || "Unable to disconnect Resend.",
        });
        return false;
      }
      const data = parsed.data;

      setConnection({
        status: "disconnected",
        sendReady: false,
        hasValidationMetadata: false,
        persisted: data.persisted ?? connection.persisted,
        validatedAt: undefined,
        senderIdentities: [],
        domainAuthentication: [],
        deliverabilityScore: 0,
        warnings: [],
      });
      connectForm.setFieldValue("apiKey", "");
      toast.info("Resend disconnected");
      return true;
    } catch {
      toast.error("Disconnect failed", {
        description: "Network error while disconnecting Resend.",
      });
      return false;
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
        {connection.status === "connected" ? (
          <ResendConnectedView
            canSendTestEmail={canSendTestEmail}
            connection={connection}
            onDisconnect={handleDisconnect}
            onOpenTestDialog={() => handleTestDialogOpenChange(true)}
          />
        ) : (
          <ResendDisconnectedView
            connectionWarnings={connection.warnings}
            connectionError={connection.error}
            connectionStatus={connection.status}
            form={connectForm}
            showApiKey={showApiKey}
            onToggleApiKeyVisibility={() =>
              setShowApiKey((currentValue) => !currentValue)
            }
          />
        )}

        <ResendTestDialog
          form={testForm}
          fromEmail={String(connectForm.getFieldValue("fromEmail") ?? "")}
          fromName={String(connectForm.getFieldValue("fromName") ?? "")}
          open={showTestDialog}
          testError={testError}
          testStatus={testStatus}
          onOpenChange={handleTestDialogOpenChange}
        />
      </div>
    </PageShell>
  );
}

function useResendConnectionHydration({
  setConnection,
  connectForm,
  setIsHydratingConnection,
}: {
  setConnection: React.Dispatch<React.SetStateAction<ConnectionState>>;
  connectForm: ReturnType<typeof useResendConnectForm>;
  setIsHydratingConnection: React.Dispatch<React.SetStateAction<boolean>>;
}) {
  useEffect(() => {
    let isActive = true;

    async function hydrateConnectionState() {
      try {
        const response = await ownApiFetch("/api/email/connect", {
          method: "GET",
          headers: { "Content-Type": "application/json" },
        });

        const payload: unknown = await response.json().catch(() => null);

        if (!isActive) {
          return;
        }

        const parsed = resendConnectionStateAnswerSchema.safeParse(payload);
        if (!response.ok || !parsed.success) {
          setConnection((prev) => ({
            ...prev,
            status: "error",
            error: !response.ok
              ? readErrorMessage(payload) ||
                "Failed to load Resend connection status"
              : UNREAD_SETTINGS,
          }));
          return;
        }
        const data = parsed.data;

        connectForm.reset({
          apiKey: "",
          fromEmail: data.defaultFromEmail ?? "",
          fromName: data.defaultFromName ?? "",
          replyToEmail: data.replyToEmail ?? "",
        });

        if (!data.connected) {
          setConnection({
            status: "disconnected",
            sendReady: data.sendReady,
            hasValidationMetadata: false,
            persisted: data.persisted ?? true,
            validatedAt: undefined,
            senderIdentities: [],
            domainAuthentication: [],
            deliverabilityScore: 0,
            warnings: data.warnings || [],
            error: data.error,
          });
          return;
        }

        setConnection({
          status: "connected",
          sendReady: data.sendReady,
          hasValidationMetadata:
            data.senderIdentities !== undefined ||
            data.domainAuthentication !== undefined ||
            data.deliverabilityScore !== undefined,
          persisted: data.persisted ?? true,
          apiKeyHint: data.apiKeyHint ?? undefined,
          validatedAt: data.validatedAt,
          senderIdentities: data.senderIdentities || [],
          domainAuthentication: data.domainAuthentication || [],
          deliverabilityScore: data.deliverabilityScore || 0,
          warnings: data.warnings || [],
          error: data.error,
        });
      } catch {
        if (!isActive) {
          return;
        }

        setConnection((prev) => ({
          ...prev,
          status: "error",
          error: "Failed to load Resend connection status.",
        }));
      } finally {
        if (isActive) {
          setIsHydratingConnection(false);
        }
      }
    }

    hydrateConnectionState();

    return () => {
      isActive = false;
    };
  }, [connectForm, setConnection, setIsHydratingConnection]);

  return {};
}
