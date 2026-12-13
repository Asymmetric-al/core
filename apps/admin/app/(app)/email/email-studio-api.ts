import {
  emailTemplateSavedAnswerSchema,
  emailTemplatesAnswerSchema,
} from "@asym/api/email/template-answers";
import { ownApiFetch } from "@asym/database/own-api";

import type {
  EmailMetadata,
  EmailTemplateListEntry,
} from "./email-studio-types";
import type { EmailStudioExportResult } from "@asym/email/email-builder-types";

import {
  readRoute,
  unreadAnswer,
  writeRoute,
} from "@/features/mission-control/route-answer";
import { writeTestSend } from "@/features/mission-control/test-send-answer";

export const UNKNOWN_TEMPLATE_SAVE =
  "The template may have been saved, but its answer couldn’t be read. The saved templates are being read again: check them before you save again.";

export async function fetchEmailTemplates(): Promise<EmailTemplateListEntry[]> {
  const answer = await readRoute(
    () => ownApiFetch("/api/email/templates", { method: "GET" }),
    emailTemplatesAnswerSchema,
    {
      refused: "Failed to load templates",
      unread: unreadAnswer("Email templates"),
    },
  );

  return answer.templates;
}

export async function persistEmailTemplate(
  metadata: EmailMetadata,
  exportResult: EmailStudioExportResult,
): Promise<{ id: string; name: string }> {
  const payload = {
    name: metadata.name.trim(),
    category: "campaign" as const,
    builder: exportResult.builder,
    builderVersion: exportResult.builderVersion,
    designJson: exportResult.design,
    htmlContent: exportResult.html,
    textContent: exportResult.text,
    defaultSubject: metadata.subject || null,
    defaultPreheader: metadata.preheader || null,
    editorMetadata: {
      source: "admin_email_studio",
      savedAt: new Date().toISOString(),
    },
  };

  const { template } = await writeRoute(
    () =>
      ownApiFetch(
        metadata.id
          ? `/api/email/templates/${metadata.id}`
          : "/api/email/templates",
        {
          method: metadata.id ? "PATCH" : "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        },
      ),
    emailTemplateSavedAnswerSchema,
    { refused: "Failed to save template", unknown: UNKNOWN_TEMPLATE_SAVE },
  );

  return { id: template.id, name: template.name };
}

export async function sendTemplateTestEmail(
  toEmail: string,
  metadata: EmailMetadata,
  exportResult: EmailStudioExportResult,
): Promise<{ messageId?: string }> {
  const testSendPath = metadata.id
    ? `/api/email/templates/${metadata.id}/test-send`
    : "/api/email/templates/test-send";

  const answer = await writeTestSend(() =>
    ownApiFetch(testSendPath, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        toEmail,
        subject: metadata.subject || metadata.name,
        preheader: metadata.preheader || undefined,
        builder: exportResult.builder,
        builderVersion: exportResult.builderVersion,
        designJson: exportResult.design,
        html: exportResult.html,
        text: exportResult.text,
      }),
    }),
  );

  return { messageId: answer.messageId };
}
