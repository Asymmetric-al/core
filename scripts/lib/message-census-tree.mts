export type SourceTree = {
  files: readonly string[];
  read: (file: string) => string;
};

export type FindKind =
  | "provider"
  | "address"
  | "gateway"
  | "auth-mail"
  | "table"
  | "table-writer"
  | "mail-request"
  | "webhook"
  | "auth-setting";

export type Find = { file: string; symbol: string; kinds: FindKind[] };

export type SendFunction = { file: string; symbol: string };

export const TABLES = [
  "email_send_logs",
  "email_events",
  "email_templates",
  "email_template_versions",
  "email_template_system_bindings",
  "email_suppressions",
  "notification_queue",
];

export const TABLE_NAME = new RegExp(String.raw`\b(?:${TABLES.join("|")})\b`);

export function byText(left: string, right: string) {
  return left < right ? -1 : Number(left > right);
}

export function escaped(text: string) {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}
