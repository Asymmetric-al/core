import path from "node:path";

import { repositoryRoot } from "../../../../playwright.root-dir.cjs";

const port = (name: string, otherwise: number) =>
  Number(process.env[name]?.trim() || otherwise);

export const ONE_GIFT_PORTS = {
  donor: port("ONE_GIFT_DONOR_PORT", 3171),
  admin: port("ONE_GIFT_ADMIN_PORT", 3172),
  missionary: port("ONE_GIFT_MISSIONARY_PORT", 3173),
  providers: port("ONE_GIFT_PROVIDERS_PORT", 3174),
};

export const PROVIDERS_URL = `http://127.0.0.1:${ONE_GIFT_PORTS.providers}`;

export const REROUTE = path.join(
  repositoryRoot,
  "tests/e2e/helpers/one-gift/reroute-providers.mjs",
);

const fixtureKey = (...parts: string[]) => parts.join("_");

export const STRIPE_TEST_KEY = fixtureKey("sk", "test", "onegiftjourney");

export function requiredSetting(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(
      `${name} is missing. Run this journey with \`node scripts/e2e/run-one-gift.mjs\`.`,
    );
  }

  return value;
}

export const providerValues = () => ({
  ONE_GIFT_PROVIDERS_URL: PROVIDERS_URL,
  STRIPE_SECRET_KEY: STRIPE_TEST_KEY,
  STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET: requiredSetting(
    "ONE_GIFT_WEBHOOK_SECRET",
  ),
  RESEND_BASE_URL: `${PROVIDERS_URL}/resend`,
  RESEND_ENCRYPTION_KEY: requiredSetting("ONE_GIFT_SEALING_KEY"),
  RECEIPT_FILE_RENDERING_ENABLED: "true",
  DOCRAPTOR_API_KEY: "one-gift-fixture",
  PDF_STUDIO_DOCRAPTOR_MODE: "production",
});
