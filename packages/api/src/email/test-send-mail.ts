import { rpcArgs } from "@asym/database/types";
import { RESEND_ERROR_CODES } from "@asym/email";
import { NextResponse } from "next/server";

import { isBareMailbox } from "./address";
import { consentDecisionOf } from "./consent";
import type {
  EmailConsentDecision,
  EvaluateEmailConsentInput,
} from "./consent";
import {
  buildMailDependencies,
  deliverMail,
  mailClient,
  unaddressableMail,
} from "./gateway-core";
import type {
  MailContent,
  MailDependencies,
  MailOutcome,
  MailSender,
  MailSubmission,
} from "./gateway-core";
import type { ResendTestSendAnswer } from "./resend-answers";
import { reportOperationFailure } from "../shared/http-errors";
import { isRecord } from "../shared/json-coerce";
import { listTenantMembers } from "../shared/tenant-members";

import type { DeliverabilityWarning } from "@asym/email/types";

export function statusFromErrorCode(errorCode?: string | null): number {
  if (!errorCode) {
    return 500;
  }

  switch (errorCode) {
    case RESEND_ERROR_CODES.UNAUTHORIZED: {
      return 401;
    }

    case RESEND_ERROR_CODES.FORBIDDEN: {
      return 403;
    }

    case RESEND_ERROR_CODES.RATE_LIMITED: {
      return 429;
    }

    case RESEND_ERROR_CODES.CONFLICT: {
      return 409;
    }

    case RESEND_ERROR_CODES.INVALID_EMAIL:
    case RESEND_ERROR_CODES.VALIDATION_ERROR:
    case RESEND_ERROR_CODES.INVALID_API_KEY: {
      return 400;
    }

    case RESEND_ERROR_CODES.DOMAIN_NOT_AUTHENTICATED:
    case RESEND_ERROR_CODES.SENDER_NOT_VERIFIED: {
      return 422;
    }

    case RESEND_ERROR_CODES.SERVER_ERROR: {
      return 502;
    }

    default: {
      return 500;
    }
  }
}

export function testSendConsentMessage(
  decision: Extract<EmailConsentDecision, { allowed: false }>,
): string {
  switch (decision.reason) {
    case "do_not_contact": {
      return "This recipient has opted out of all contact and cannot be emailed.";
    }

    case "do_not_email": {
      return "This recipient has opted out of marketing email, so this campaign-type test cannot be sent to them.";
    }

    case "suppressed": {
      return `This address is on the suppression list (${
        decision.suppressionType ?? "suppressed"
      }) and cannot be emailed.`;
    }

    default: {
      return "This recipient cannot be emailed.";
    }
  }
}

function answer(body: ResendTestSendAnswer, status: number) {
  return NextResponse.json(body, { status });
}

function recordsUnavailable() {
  return answer(
    {
      success: false,
      error:
        "Test emails cannot be sent here because their delivery record cannot be kept.",
      code: "delivery_records_unavailable",
      auditLogged: false,
    },
    503,
  );
}

function mayStillArrive() {
  return answer(
    {
      success: false,
      error:
        "The mail provider did not answer. The test email may still arrive; if it does not, send another test.",
      code: "provider_unanswered",
      auditLogged: true,
    },
    502,
  );
}

function notSentAnswer(outcome: MailOutcome) {
  return answer(
    {
      success: false,
      error: "The test email was not sent.",
      code: outcome.errorCode ?? undefined,
      auditLogged: true,
    },
    500,
  );
}

function answerOf(outcome: MailOutcome, warnings?: DeliverabilityWarning[]) {
  switch (outcome.status) {
    case "sent": {
      const payload: ResendTestSendAnswer = {
        success: true,
        messageId: outcome.messageId ?? undefined,
        auditLogged: true,
      };

      if (warnings !== undefined) {
        payload.warnings = warnings;
      }

      return NextResponse.json(payload, { status: 200 });
    }

    case "suppressed": {
      const decision = consentDecisionOf(outcome.consent);

      if (!decision.allowed) {
        return answer(
          {
            success: false,
            error: testSendConsentMessage(decision),
            code: `consent_${decision.reason}`,
            auditLogged: true,
          },
          422,
        );
      }

      return notSentAnswer(outcome);
    }

    case "failed": {
      return answer(
        {
          success: false,
          error: outcome.errorMessage ?? "Failed to send test email",
          code: outcome.errorCode ?? undefined,
          auditLogged: true,
        },
        statusFromErrorCode(outcome.errorCode),
      );
    }

    case "pending":
    case "submitting":
    case "unknown": {
      return mayStillArrive();
    }

    case "bounced":
    case "complained":
    case "not_sent": {
      return notSentAnswer(outcome);
    }

    default: {
      return notSentAnswer(outcome);
    }
  }
}

export async function deliverTestSend(input: {
  sendEmail?: MailDependencies["sendEmail"];
  supabaseAdmin: EvaluateEmailConsentInput["supabaseAdmin"] | null;
  tenantId: string;
  askerId: string;
  settingsId?: string | null;
  toEmail: string;
  sender: MailSender;
  keyPrefix: string;
  metadata: MailSubmission["metadata"];
  templateId?: string | null;
  templateVersionId?: string | null;
  content: MailContent;
  warnings?: DeliverabilityWarning[];
}) {
  const client = input.supabaseAdmin;

  if (!client) {
    return recordsUnavailable();
  }

  if (!isBareMailbox(input.toEmail)) {
    return answerOf(unaddressableMail(), input.warnings);
  }

  const request = crypto.randomUUID();
  const dependencies = buildMailDependencies(client, async () => input.sender);
  let called = false;
  let outcome: MailOutcome;

  try {
    const [admin] = await listTenantMembers(client, input.tenantId, {
      profileIds: [input.askerId],
      role: "staff",
      tenantAdmin: true,
    });

    if (!admin) {
      return recordsUnavailable();
    }

    let settingsId = input.settingsId;

    if (settingsId === undefined) {
      const { data, error } = await client
        .from("tenant_email_settings")
        .select("id")
        .eq("tenant_id", input.tenantId)
        .single();

      if (error || !data?.id) {
        return recordsUnavailable();
      }

      settingsId = data.id;
    }

    const prepared = await mailClient(client).rpc(
      "mail_prepare_test_request",
      rpcArgs("mail_prepare_test_request", {
        p_expected_tenant_id: input.tenantId,
        p_membership_id: admin.membershipId,
        p_settings_id: settingsId,
        p_request_id: request,
      }),
    );

    if (prepared.error) {
      throw new Error(prepared.error.message);
    }

    if (!isRecord(prepared.data) || prepared.data.id !== request) {
      return recordsUnavailable();
    }

    outcome = await deliverMail(
      mailClient(client),
      {
        tenantId: input.tenantId,
        purpose: "test_send",
        source: { kind: "test_request", id: request },
        stagedGiftId: null,
        recipient: {
          kind: "typed",
          id: input.askerId,
          email: input.toEmail,
          name: null,
          donorId: null,
        },
        submissionKey: `${input.keyPrefix}/${request}`,
        followUp: false,
        templateId: input.templateId ?? null,
        templateVersionId: input.templateVersionId ?? null,
        metadata: input.metadata,
        content: () => input.content,
      },
      {
        ...dependencies,
        sendEmail: (...args) => {
          called = true;

          return (input.sendEmail ?? dependencies.sendEmail)(...args);
        },
      },
    );
  } catch (error) {
    await reportOperationFailure(
      called ? "email.test_send.settle" : "email.test_send.open",
      error,
      request,
      called ? 502 : 503,
    );

    return called ? mayStillArrive() : recordsUnavailable();
  }

  return answerOf(outcome, input.warnings);
}
