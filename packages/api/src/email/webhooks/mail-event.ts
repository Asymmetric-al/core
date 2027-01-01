import type { Json, JsonObject } from "@asym/database/types";
import type { ResendWebhookEnvelope } from "@asym/email/types";

import { isRecord, isText } from "../../shared/json-coerce";
import { withoutAddress } from "../address";
import { MAIL_RECORD_MARK } from "../gateway-core";

const textOf = (value: Json | undefined): string | null =>
  isText(value) ? value : null;

export function tagValue(data: JsonObject, name: string): string | null {
  const { tags } = data;

  if (Array.isArray(tags)) {
    for (const tag of tags) {
      if (isRecord(tag) && tag.name === name) {
        return textOf(tag.value);
      }
    }

    return null;
  }

  return isRecord(tags) ? textOf(tags[name]) : null;
}

export const isRecordMarked = (data: JsonObject): boolean =>
  tagValue(data, MAIL_RECORD_MARK.name) === MAIL_RECORD_MARK.value;

export const messageIdOf = (data: JsonObject): string | null =>
  textOf(data.resend_message_id) ??
  textOf(data.email_id) ??
  textOf(data.message_id);

function recipientsOf(data: JsonObject): string[] {
  if (Array.isArray(data.to) && data.to.length > 0) {
    return data.to.map((entry) => textOf(entry) ?? "");
  }

  const email = textOf(data.email);

  return email ? [email] : [];
}

function reasonOf(data: JsonObject, bounce: JsonObject): string | null {
  const said = Array.isArray(bounce.diagnosticCode)
    ? bounce.diagnosticCode.filter(isText).join(" ")
    : null;

  return withoutAddress(textOf(bounce.message) ?? said ?? textOf(data.reason));
}

export function deliveryEventOf({
  type,
  data,
}: ResendWebhookEnvelope): JsonObject {
  const bounce = isRecord(data.bounce) ? data.bounce : {};
  const rfcMessageId = textOf(data.message_id);

  return {
    message_id: messageIdOf(data),
    type,
    recipients: recipientsOf(data),
    bounce_type: textOf(bounce.type) ?? textOf(data.type),
    bounce_sub_type: textOf(bounce.subType),
    reason: reasonOf(data, bounce),
    ...(rfcMessageId ? { rfc_message_id: rfcMessageId } : undefined),
    ...(type === "email.failed" && isRecord(data.failed)
      ? { failure_reason: textOf(data.failed.reason) }
      : undefined),
  };
}
