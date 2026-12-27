import { spawnSync } from "node:child_process";

import { expect } from "vitest";
import { z } from "zod";

const CREDENTIALS = [
  "STRIPE_SECRET_KEY",
  "STRIPE_API_KEY",
  "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "STRIPE_CONNECT_WEBHOOK_SECRET",
  "STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET",
  "RESEND_API_KEY",
  "RESEND_WEBHOOK_SECRET",
  "INNGEST_EVENT_KEY",
  "INNGEST_SIGNING_KEY",
  "SUPABASE_ACCESS_TOKEN",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_SECRET_KEY",
  "VERCEL_TOKEN",
  "PAYLOAD_DATABASE_URI",
  "DATABASE_URL",
  "CRON_SECRET",
  "SENTRY_DSN",
  "SENTRY_AUTH_TOKEN",
  "DOCRAPTOR_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GITHUB_TOKEN",
  "UNKNOWN_PROVIDER_SECRET",
];

export const HOSTED_SUPABASE = "https://abcdefghijklmnopqrst.supabase.co";
export const LOCAL_SUPABASE = "http://127.0.0.1:54321";

export const planted: Readonly<Record<string, string>> = Object.fromEntries(
  CREDENTIALS.map((name) => [name, `planted.${name.toLowerCase()}`]),
);

export function plantedNames(env: Readonly<Record<string, string>>) {
  return Object.entries(env)
    .filter(([, value]) => value.includes("planted."))
    .map(([name]) => name)
    .sort();
}

export const environment = z.record(z.string(), z.string());

export function startedWith(env: NodeJS.ProcessEnv) {
  const child = spawnSync(
    process.execPath,
    ["-e", "process.stdout.write(JSON.stringify(process.env))"],
    { encoding: "utf-8", env },
  );

  expect(child.status, child.stderr).toBe(0);

  return environment.parse(JSON.parse(child.stdout));
}
