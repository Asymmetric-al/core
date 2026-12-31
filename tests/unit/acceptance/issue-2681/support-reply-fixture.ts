import { z } from "zod";
import type { ReplyMailPorts } from "../../../../packages/api/src/admin/support-hub/reply-mail";
import type { MailSide } from "./wp8b-3-p3-harness";

export const API_KEY = "re_fixture_not_a_key";

export const WRITER = "jane@writer.example.test";

export const ANSWERS = "answers@home.example.test";

export const SUBJECT = "Question about my gift";

export const OURS = "<111-222-333@mail.example.test>";

export const sentSchema = z.looseObject({
  from: z.string(),
  to: z.string(),
  reply_to: z.string(),
  subject: z.string(),
  html: z.string(),
  text: z.string(),
  headers: z.record(z.string(), z.string()),
  tags: z.array(z.object({ name: z.string(), value: z.string() })),
});

export type Person = {
  login: string;
  assignment: string;
  agent: string;
  answer: typeof fetch;
  ports: ReplyMailPorts;
};

export type Desk = MailSide & {
  domain: string;
  inbox: string;
  first: Person;
  second: Person;
};

export type Incoming = {
  answersTo?: string[] | null;
  from?: string;
  to?: string[];
  cc?: string[];
  header?: string;
  thread?: string;
  earlier?: string[];
  subject?: string;
  kind?: "human" | "automatic" | "delivery_report";
};

export const words = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
