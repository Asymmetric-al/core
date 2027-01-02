import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

import { canonicalUpstreamOrigin } from "./front-origin";
import { isValidOperationsNamesEnv } from "./operations-names";
import {
  isProtectedDeployment,
  resolvePublicVercelClientSignals,
} from "./target-env";
import { turnstileTestingKeyProblem } from "./turnstile-keys";

const optionalBoolean = z
  .enum(["true", "false"])
  .optional()
  .transform((value) => value === "true");

const optionalBooleanDefaultTrue = z
  .enum(["true", "false"])
  .optional()
  .transform((value) => value === undefined || value === "true");

const optionalPositiveInteger = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.coerce.number().int().positive().optional(),
);

const nodeEnvSchema = z
  .enum(["development", "test", "production"])
  .optional()
  .default("development");

const vercelEnvSchema = z
  .enum(["production", "preview", "development"])
  .optional();

const pdfStudioNativeBuilderRolloutSchema = z
  .enum([
    "legacy_only",
    "native_preview",
    "native_render_test",
    "native_publish",
    "native_batch",
    "native_default",
  ])
  .optional()
  .default("legacy_only");

const publicVercelClientSignals = resolvePublicVercelClientSignals({
  NEXT_PUBLIC_VERCEL_ENV: process.env.NEXT_PUBLIC_VERCEL_ENV,
  NEXT_PUBLIC_VERCEL_TARGET_ENV: process.env.NEXT_PUBLIC_VERCEL_TARGET_ENV,
  VERCEL_ENV: process.env.VERCEL_ENV,
  VERCEL_TARGET_ENV: process.env.VERCEL_TARGET_ENV,
});

const runtimeContext = {
  NODE_ENV: nodeEnvSchema.parse(process.env.NODE_ENV),
  VERCEL_ENV: process.env.VERCEL_ENV,
  VERCEL_TARGET_ENV: process.env.VERCEL_TARGET_ENV,
};

const isProtectedRuntimeDeployment = isProtectedDeployment(runtimeContext);

const requireInProtectedDeployments = (variableName: string) =>
  z
    .string()
    .optional()
    .superRefine((value, ctx) => {
      if (isProtectedRuntimeDeployment && !value) {
        ctx.addIssue({
          code: "custom",
          message: `${variableName} is required for protected deployments.`,
        });
      }
    });

const requireCloudinaryWhenEnabled = (variableName: string) =>
  z
    .string()
    .optional()
    .superRefine((value, ctx) => {
      const cloudinaryEnabled =
        process.env.NEXT_PUBLIC_CLOUDINARY_ENABLED === "true";

      if (isProtectedRuntimeDeployment && cloudinaryEnabled && !value) {
        ctx.addIssue({
          code: "custom",
          message: `${variableName} is required when Cloudinary is enabled in protected deployments.`,
        });
      }
    });

const resendApiKeySchema = requireInProtectedDeployments(
  "RESEND_API_KEY",
).refine(
  (value) => !value || value.startsWith("re_"),
  "RESEND_API_KEY must start with re_",
);

const resendWebhookSecretSchema = requireInProtectedDeployments(
  "RESEND_WEBHOOK_SECRET",
).refine(
  (value) => !value || value.startsWith("whsec_"),
  "RESEND_WEBHOOK_SECRET must start with whsec_",
);

const resendEncryptionKeySchema = requireInProtectedDeployments(
  "RESEND_ENCRYPTION_KEY",
).refine(
  (value) => !value || value.length >= 32,
  "RESEND_ENCRYPTION_KEY must be at least 32 characters",
);

const resendEncryptionKeyPreviousSchema = z
  .string()
  .optional()
  .refine(
    (value) => !value || value.length >= 32,
    "RESEND_ENCRYPTION_KEY_PREVIOUS must be at least 32 characters",
  );

const accountingCredentialKeySchema = (name: string) =>
  z
    .string()
    .optional()
    .refine(
      (value) => !value || value.length >= 32,
      `${name} must be at least 32 characters`,
    );

const skipValidation =
  process.env.SKIP_ENV_VALIDATION === "1" ||
  process.env.SKIP_ENV_VALIDATION === "true";

const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

export const env = createEnv({
  server: {
    NODE_ENV: nodeEnvSchema,
    VERCEL_ENV: vercelEnvSchema,
    VERCEL_TARGET_ENV: z.string().optional(),
    VERCEL_URL: z.string().optional(),
    VERCEL_GIT_COMMIT_SHA: z.string().optional(),
    SUPABASE_SERVICE_ROLE_KEY: requireInProtectedDeployments(
      "SUPABASE_SERVICE_ROLE_KEY",
    ),
    DEMO_ADMIN_EMAIL: z.email().optional(),
    DEMO_MISSIONARY_EMAIL: z.email().optional(),
    DEMO_DONOR_EMAIL: z.email().optional(),
    DEMO_DELIVERY_EMAIL: z.email().optional(),
    DEMO_TICKETING_EMAIL: z.email().optional(),
    DEMO_MACHINERY_EMAIL: z.email().optional(),
    DEMO_PASSWORD: z.string().optional(),
    DEMO_ONLY_LOGIN: optionalBoolean,
    CRON_SECRET: z.string().optional(),
    STRIPE_SECRET_KEY: requireInProtectedDeployments(
      "STRIPE_SECRET_KEY",
    ).refine(
      (value) => !value || value.startsWith("sk_"),
      "STRIPE_SECRET_KEY must start with sk_",
    ),
    STRIPE_CONNECT_WEBHOOK_SECRET: z
      .string()
      .optional()
      .refine(
        (value) => !value || value.startsWith("whsec_"),
        "STRIPE_CONNECT_WEBHOOK_SECRET must start with whsec_",
      ),
    STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET: z
      .string()
      .optional()
      .refine(
        (value) => !value || value.startsWith("whsec_"),
        "STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET must start with whsec_",
      ),
    TURNSTILE_SECRET_KEY: z.string().optional(),
    GUEST_GIVING_ENABLED: optionalBoolean,
    ACCOUNT_CLOSURE_ENABLED: optionalBoolean,
    PUBLIC_RELEASES_ENABLED: optionalBoolean,
    RECEIPT_FILE_RENDERING_ENABLED: optionalBoolean,
    REPLY_CHECK_SENDING_ENABLED: optionalBoolean,
    RESEND_RECEIVING_ENABLED: optionalBoolean,
    SETTLEMENT_EVIDENCE_ENABLED: optionalBoolean,
    AGENT_CONNECTIONS_ENABLED: optionalBoolean,
    AGENT_CONNECTIONS_ISSUER: z.string().optional(),
    SUPPORT_ADDRESS_SETUP_ENABLED: optionalBoolean,
    SUPPORT_REPLY_SENDING_ENABLED: optionalBoolean,
    SUPPORT_REQUESTS_ENABLED: optionalBoolean,
    UNSCANNED_FILE_UPLOADS_ENABLED: optionalBoolean,
    CRM_DUPLICATE_SCAN_ENABLED: optionalBoolean,
    // Required in protected deployments: a keyless deploy would store and
    // ACK provider events whose workflow dispatch can never succeed.
    INNGEST_EVENT_KEY: requireInProtectedDeployments("INNGEST_EVENT_KEY"),
    INNGEST_SIGNING_KEY: requireInProtectedDeployments(
      "INNGEST_SIGNING_KEY",
    ).refine(
      (value) => !value || value.startsWith("signkey-"),
      "INNGEST_SIGNING_KEY must start with signkey-",
    ),
    INNGEST_SIGNING_KEY_FALLBACK: z
      .string()
      .optional()
      .refine(
        (value) => !value || value.startsWith("signkey-"),
        "INNGEST_SIGNING_KEY_FALLBACK must start with signkey-",
      ),
    INNGEST_DEV: z.enum(["0", "1"]).optional(),
    INNGEST_BASE_URL: z.url().optional(),
    DOCRAPTOR_API_KEY: z.string().optional(),
    PDF_STUDIO_NATIVE_BUILDER_ENABLED: optionalBoolean,
    PDF_STUDIO_NATIVE_BUILDER_ROLLOUT: pdfStudioNativeBuilderRolloutSchema,
    PDF_STUDIO_NATIVE_BUILDER_TENANTS: z.string().optional(),
    PDF_STUDIO_NATIVE_BUILDER_CATEGORIES: z.string().optional(),
    PDF_STUDIO_LEGACY_UNLAYER_FALLBACK_ENABLED: optionalBooleanDefaultTrue,
    PDF_STUDIO_DOCRAPTOR_MODE: z
      .enum(["test", "production"])
      .optional()
      .default("test"),
    PDF_STUDIO_DOCRAPTOR_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .positive()
      .optional(),
    PDF_STUDIO_RENDER_BASE_URL: z.url().optional(),
    PDF_STUDIO_RENDER_ASSET_URL_TTL_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .optional(),
    PDF_STUDIO_NATIVE_RENDER_CALLBACK_SECRET: z.string().min(1).optional(),
    PDF_STUDIO_NATIVE_RENDER_CALLBACK_URL: z.url().optional(),
    RESEND_API_KEY: resendApiKeySchema,
    RESEND_WEBHOOK_SECRET: resendWebhookSecretSchema,
    RESEND_ENCRYPTION_KEY: resendEncryptionKeySchema,
    RESEND_ENCRYPTION_KEY_PREVIOUS: resendEncryptionKeyPreviousSchema,
    QUICKBOOKS_CONNECT_ENABLED: optionalBoolean,
    QUICKBOOKS_ENVIRONMENT: z.enum(["production", "sandbox"]).optional(),
    QUICKBOOKS_CLIENT_ID: z.string().min(1).optional(),
    QUICKBOOKS_CLIENT_SECRET: z.string().min(1).optional(),
    XERO_CONNECT_ENABLED: optionalBoolean,
    XERO_ENVIRONMENT: z.enum(["production", "sandbox"]).optional(),
    XERO_CLIENT_ID: z.string().min(1).optional(),
    XERO_CLIENT_SECRET: z.string().min(1).optional(),
    ACCOUNTING_CREDENTIAL_KEY: accountingCredentialKeySchema(
      "ACCOUNTING_CREDENTIAL_KEY",
    ),
    ACCOUNTING_CREDENTIAL_KEY_PREVIOUS: accountingCredentialKeySchema(
      "ACCOUNTING_CREDENTIAL_KEY_PREVIOUS",
    ),
    SENTRY_DSN: z
      .url()
      .optional()
      .superRefine((value, ctx) => {
        if (isProtectedRuntimeDeployment && !value) {
          ctx.addIssue({
            code: "custom",
            message: "SENTRY_DSN is required for protected deployments.",
          });
        }
      }),
    CLOUDINARY_API_SECRET: requireCloudinaryWhenEnabled(
      "CLOUDINARY_API_SECRET",
    ),
    ALLOW_DEMO_ACCOUNTS: optionalBoolean,
    E2E_AUTH_BYPASS: optionalBoolean,
    E2E_AUTH_TENANT_ID: z.string().optional(),
    /** HMAC secret used to sign/verify E2E bypass cookies. Non-production only. */
    E2E_AUTH_SECRET: z
      .string()
      .min(16, "E2E_AUTH_SECRET must be at least 16 characters")
      .optional(),
    /**
     * Comma-separated Supabase project refs (or datasource hostnames) that the
     * E2E bypass may run against. Binds the bypass to datasource identity so it
     * cannot grant access against a production project.
     */
    E2E_AUTH_ALLOWED_SUPABASE_REFS: z.string().optional(),
    PLAYWRIGHT_BASE_URL: z.url().optional(),
    PLAYWRIGHT_PORT: z.string().optional(),
    VERIFY_E2E_PROJECTS: z.string().optional(),
    GOOGLE_SITE_VERIFICATION: z.string().optional(),
    BING_SITE_VERIFICATION: z.string().optional(),
    PAYLOAD_SECRET: z.string().optional(),
    PAYLOAD_DATABASE_URI: z.string().optional(),
    PAYLOAD_DATABASE_SSL_CA: z.string().optional(),
    PAYLOAD_DATABASE_POOL_MAX: optionalPositiveInteger.refine(
      (value) => value === undefined || value >= 2,
      "PAYLOAD_DATABASE_POOL_MAX must be at least 2",
    ),
    /** Server-only donor origin for CMS preview links (fallback after `NEXT_PUBLIC_DONOR_URL`). */
    DONOR_APP_URL: z.url().optional(),
    DONOR_ACCOUNT_ZONE: z
      .string()
      .regex(
        /^(?:[a-z0-9-]+\.)+(?:asymmetric\.al|asymmetrical\.org|localhost(?::[0-9]{1,5})?)$/,
        "DONOR_ACCOUNT_ZONE must be a bare lower-case host below asymmetric.al or asymmetrical.org without a port, such as donor.asymmetric.al, or a local one such as account.localhost:3000.",
      )
      .optional(),
    APP_VERSION: z.string().optional(),
    GIT_REF: z.string().optional(),
    GIT_SHA: z.string().optional(),
    GITHUB_SHA: z.string().optional(),
    RENDER_GIT_COMMIT: z.string().optional(),
    FLY_IMAGE_REF: z.string().optional(),
    BUILD_DATE: z.string().optional(),
    SOURCE_DATE_EPOCH: z.string().optional(),
    PAYOUTS_ENABLED: optionalBoolean,
    PAYOUTS_MANUAL_PROVIDER_ENABLED: optionalBoolean,
    PAYOUTS_WISE_ENABLED: optionalBoolean,
    PAYOUTS_AIRWALLEX_ENABLED: optionalBoolean,
    PAYOUTS_CURRENCYCLOUD_ENABLED: optionalBoolean,
    PAYOUTS_CORPAY_ENABLED: optionalBoolean,
    PAYOUTS_STRIPE_GLOBAL_PAYOUTS_ENABLED: optionalBoolean,
    PAYOUTS_EXECUTION_ENABLED: optionalBoolean,
    PAYOUTS_SANDBOX_ONLY: optionalBoolean,
    FRONT_STAMP_KEY_ADMIN: z.string().optional(),
    FRONT_STAMP_KEY_MISSIONARY: z.string().optional(),
    FRONT_STAMP_KEY: z.string().optional(),
    FRONT_STAMP_KEY_PREVIOUS: z.string().optional(),
    FRONT_ADMIN_ORIGIN: z
      .string()
      .refine(
        (value) => canonicalUpstreamOrigin(value) !== null,
        "FRONT_ADMIN_ORIGIN must be a canonical https:// origin or a loopback http:// origin.",
      )
      .optional(),
    FRONT_MISSIONARY_ORIGIN: z
      .string()
      .refine(
        (value) => canonicalUpstreamOrigin(value) !== null,
        "FRONT_MISSIONARY_ORIGIN must be a canonical https:// origin or a loopback http:// origin.",
      )
      .optional(),
    OPERATIONS_NAMES: z
      .string()
      .refine(
        isValidOperationsNamesEnv,
        "OPERATIONS_NAMES must be a comma-separated list of bare host[:port] entries.",
      )
      .optional(),
  },
  client: {
    NEXT_PUBLIC_SUPABASE_URL: z.url(),
    NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1).optional(),
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1).optional(),
    NEXT_PUBLIC_VERCEL_ENV: vercelEnvSchema,
    NEXT_PUBLIC_VERCEL_TARGET_ENV: z.string().optional(),
    NEXT_PUBLIC_SITE_URL: z.url().optional(),
    NEXT_PUBLIC_APP_URL: z.url().optional(),
    NEXT_PUBLIC_MAIN_DOMAIN: z.string().optional(),
    NEXT_PUBLIC_APP_VERSION: z.string().optional(),
    NEXT_PUBLIC_GIT_REF: z.string().optional(),
    NEXT_PUBLIC_GIT_SHA: z.string().optional(),
    NEXT_PUBLIC_BUILD_DATE: z.string().optional(),
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: z.string().startsWith("pk_").optional(),
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: z.string().optional(),
    NEXT_PUBLIC_EMAIL_STUDIO_BUILDER: z
      .enum(["react_email", "unlayer", "auto"])
      .optional()
      .default("react_email"),
    NEXT_PUBLIC_EMAIL_STUDIO_LEGACY_UNLAYER_ENABLED: optionalBoolean,
    NEXT_PUBLIC_UNLAYER_PROJECT_ID: z.string().optional(),
    NEXT_PUBLIC_UNLAYER_WHITE_LABEL: optionalBoolean,
    NEXT_PUBLIC_UNLAYER_ALLOWED_DOMAINS: z.string().optional(),
    NEXT_PUBLIC_BRAND_NAME: z.string().optional().default("GiveHope"),
    NEXT_PUBLIC_BRAND_LOGO_URL: z.string().optional(),
    NEXT_PUBLIC_BRAND_PRIMARY_COLOR: z.string().optional().default("#0f172a"),
    NEXT_PUBLIC_BRAND_ACCENT_COLOR: z.string().optional().default("#2563eb"),
    NEXT_PUBLIC_EMAIL_FOOTER_TEXT: z.string().optional(),
    NEXT_PUBLIC_PDF_FOOTER_TEXT: z.string().optional(),
    NEXT_PUBLIC_PDF_STUDIO_NATIVE_BUILDER_ENABLED: optionalBoolean,
    NEXT_PUBLIC_CLOUDINARY_ENABLED: optionalBoolean,
    NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME: requireCloudinaryWhenEnabled(
      "NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME",
    ),
    NEXT_PUBLIC_CLOUDINARY_API_KEY: requireCloudinaryWhenEnabled(
      "NEXT_PUBLIC_CLOUDINARY_API_KEY",
    ),
    NEXT_PUBLIC_SENTRY_DSN: z.url().optional(),
    /** Opt-in React View Transitions (App Router, Next.js 16.3.3+; no config flag). */
    NEXT_PUBLIC_VIEW_TRANSITIONS_ENABLED: optionalBoolean,
    /** Donor app origin for CMS page preview links from admin Web Studio (default dev: http://127.0.0.1:3000). */
    NEXT_PUBLIC_DONOR_URL: z.url().optional(),
  },
  runtimeEnv: {
    NODE_ENV: process.env.NODE_ENV,
    VERCEL_ENV: process.env.VERCEL_ENV,
    VERCEL_TARGET_ENV: process.env.VERCEL_TARGET_ENV,
    VERCEL_URL: process.env.VERCEL_URL,
    VERCEL_GIT_COMMIT_SHA: process.env.VERCEL_GIT_COMMIT_SHA,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    NEXT_PUBLIC_VERCEL_ENV: publicVercelClientSignals.NEXT_PUBLIC_VERCEL_ENV,
    NEXT_PUBLIC_VERCEL_TARGET_ENV:
      publicVercelClientSignals.NEXT_PUBLIC_VERCEL_TARGET_ENV,
    SUPABASE_SERVICE_ROLE_KEY: supabaseServiceKey,
    DEMO_ADMIN_EMAIL: process.env.DEMO_ADMIN_EMAIL,
    DEMO_MISSIONARY_EMAIL: process.env.DEMO_MISSIONARY_EMAIL,
    DEMO_DONOR_EMAIL: process.env.DEMO_DONOR_EMAIL,
    DEMO_DELIVERY_EMAIL: process.env.DEMO_DELIVERY_EMAIL,
    DEMO_TICKETING_EMAIL: process.env.DEMO_TICKETING_EMAIL,
    DEMO_MACHINERY_EMAIL: process.env.DEMO_MACHINERY_EMAIL,
    DEMO_PASSWORD: process.env.DEMO_PASSWORD,
    DEMO_ONLY_LOGIN: process.env.DEMO_ONLY_LOGIN,
    CRON_SECRET: process.env.CRON_SECRET,
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
    STRIPE_CONNECT_WEBHOOK_SECRET: process.env.STRIPE_CONNECT_WEBHOOK_SECRET,
    STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET:
      process.env.STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET,
    TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY,
    GUEST_GIVING_ENABLED: process.env.GUEST_GIVING_ENABLED,
    ACCOUNT_CLOSURE_ENABLED: process.env.ACCOUNT_CLOSURE_ENABLED,
    PUBLIC_RELEASES_ENABLED: process.env.PUBLIC_RELEASES_ENABLED,
    RECEIPT_FILE_RENDERING_ENABLED: process.env.RECEIPT_FILE_RENDERING_ENABLED,
    REPLY_CHECK_SENDING_ENABLED: process.env.REPLY_CHECK_SENDING_ENABLED,
    RESEND_RECEIVING_ENABLED: process.env.RESEND_RECEIVING_ENABLED,
    SETTLEMENT_EVIDENCE_ENABLED: process.env.SETTLEMENT_EVIDENCE_ENABLED,
    AGENT_CONNECTIONS_ENABLED: process.env.AGENT_CONNECTIONS_ENABLED,
    AGENT_CONNECTIONS_ISSUER: process.env.AGENT_CONNECTIONS_ISSUER,
    SUPPORT_ADDRESS_SETUP_ENABLED: process.env.SUPPORT_ADDRESS_SETUP_ENABLED,
    SUPPORT_REPLY_SENDING_ENABLED: process.env.SUPPORT_REPLY_SENDING_ENABLED,
    SUPPORT_REQUESTS_ENABLED: process.env.SUPPORT_REQUESTS_ENABLED,
    UNSCANNED_FILE_UPLOADS_ENABLED: process.env.UNSCANNED_FILE_UPLOADS_ENABLED,
    CRM_DUPLICATE_SCAN_ENABLED: process.env.CRM_DUPLICATE_SCAN_ENABLED,
    DOCRAPTOR_API_KEY: process.env.DOCRAPTOR_API_KEY,
    PDF_STUDIO_NATIVE_BUILDER_ENABLED:
      process.env.PDF_STUDIO_NATIVE_BUILDER_ENABLED,
    PDF_STUDIO_NATIVE_BUILDER_ROLLOUT:
      process.env.PDF_STUDIO_NATIVE_BUILDER_ROLLOUT,
    PDF_STUDIO_NATIVE_BUILDER_TENANTS:
      process.env.PDF_STUDIO_NATIVE_BUILDER_TENANTS,
    PDF_STUDIO_NATIVE_BUILDER_CATEGORIES:
      process.env.PDF_STUDIO_NATIVE_BUILDER_CATEGORIES,
    PDF_STUDIO_LEGACY_UNLAYER_FALLBACK_ENABLED:
      process.env.PDF_STUDIO_LEGACY_UNLAYER_FALLBACK_ENABLED,
    PDF_STUDIO_DOCRAPTOR_MODE: process.env.PDF_STUDIO_DOCRAPTOR_MODE,
    PDF_STUDIO_DOCRAPTOR_TIMEOUT_MS:
      process.env.PDF_STUDIO_DOCRAPTOR_TIMEOUT_MS,
    PDF_STUDIO_RENDER_BASE_URL: process.env.PDF_STUDIO_RENDER_BASE_URL,
    PDF_STUDIO_RENDER_ASSET_URL_TTL_SECONDS:
      process.env.PDF_STUDIO_RENDER_ASSET_URL_TTL_SECONDS,
    PDF_STUDIO_NATIVE_RENDER_CALLBACK_SECRET:
      process.env.PDF_STUDIO_NATIVE_RENDER_CALLBACK_SECRET,
    PDF_STUDIO_NATIVE_RENDER_CALLBACK_URL:
      process.env.PDF_STUDIO_NATIVE_RENDER_CALLBACK_URL,
    INNGEST_EVENT_KEY: process.env.INNGEST_EVENT_KEY,
    INNGEST_SIGNING_KEY: process.env.INNGEST_SIGNING_KEY,
    INNGEST_SIGNING_KEY_FALLBACK: process.env.INNGEST_SIGNING_KEY_FALLBACK,
    INNGEST_DEV: process.env.INNGEST_DEV,
    INNGEST_BASE_URL: process.env.INNGEST_BASE_URL,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    RESEND_WEBHOOK_SECRET: process.env.RESEND_WEBHOOK_SECRET,
    RESEND_ENCRYPTION_KEY: process.env.RESEND_ENCRYPTION_KEY,
    RESEND_ENCRYPTION_KEY_PREVIOUS: process.env.RESEND_ENCRYPTION_KEY_PREVIOUS,
    QUICKBOOKS_CONNECT_ENABLED: process.env.QUICKBOOKS_CONNECT_ENABLED,
    QUICKBOOKS_ENVIRONMENT: process.env.QUICKBOOKS_ENVIRONMENT,
    QUICKBOOKS_CLIENT_ID: process.env.QUICKBOOKS_CLIENT_ID,
    QUICKBOOKS_CLIENT_SECRET: process.env.QUICKBOOKS_CLIENT_SECRET,
    XERO_CONNECT_ENABLED: process.env.XERO_CONNECT_ENABLED,
    XERO_ENVIRONMENT: process.env.XERO_ENVIRONMENT,
    XERO_CLIENT_ID: process.env.XERO_CLIENT_ID,
    XERO_CLIENT_SECRET: process.env.XERO_CLIENT_SECRET,
    ACCOUNTING_CREDENTIAL_KEY: process.env.ACCOUNTING_CREDENTIAL_KEY,
    ACCOUNTING_CREDENTIAL_KEY_PREVIOUS:
      process.env.ACCOUNTING_CREDENTIAL_KEY_PREVIOUS,
    SENTRY_DSN: process.env.SENTRY_DSN,
    CLOUDINARY_API_SECRET: process.env.CLOUDINARY_API_SECRET,
    ALLOW_DEMO_ACCOUNTS: process.env.ALLOW_DEMO_ACCOUNTS,
    E2E_AUTH_BYPASS: process.env.E2E_AUTH_BYPASS,
    E2E_AUTH_TENANT_ID: process.env.E2E_AUTH_TENANT_ID,
    E2E_AUTH_SECRET: process.env.E2E_AUTH_SECRET,
    E2E_AUTH_ALLOWED_SUPABASE_REFS: process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS,
    PLAYWRIGHT_BASE_URL: process.env.PLAYWRIGHT_BASE_URL,
    PLAYWRIGHT_PORT: process.env.PLAYWRIGHT_PORT,
    VERIFY_E2E_PROJECTS: process.env.VERIFY_E2E_PROJECTS,
    GOOGLE_SITE_VERIFICATION: process.env.GOOGLE_SITE_VERIFICATION,
    BING_SITE_VERIFICATION: process.env.BING_SITE_VERIFICATION,
    PAYLOAD_SECRET: process.env.PAYLOAD_SECRET,
    PAYLOAD_DATABASE_URI: process.env.PAYLOAD_DATABASE_URI,
    PAYLOAD_DATABASE_SSL_CA: process.env.PAYLOAD_DATABASE_SSL_CA,
    PAYLOAD_DATABASE_POOL_MAX: process.env.PAYLOAD_DATABASE_POOL_MAX,
    DONOR_APP_URL: process.env.DONOR_APP_URL,
    DONOR_ACCOUNT_ZONE: process.env.DONOR_ACCOUNT_ZONE,
    APP_VERSION: process.env.APP_VERSION,
    GIT_REF: process.env.GIT_REF,
    GIT_SHA: process.env.GIT_SHA,
    GITHUB_SHA: process.env.GITHUB_SHA,
    RENDER_GIT_COMMIT: process.env.RENDER_GIT_COMMIT,
    FLY_IMAGE_REF: process.env.FLY_IMAGE_REF,
    BUILD_DATE: process.env.BUILD_DATE,
    SOURCE_DATE_EPOCH: process.env.SOURCE_DATE_EPOCH,
    PAYOUTS_ENABLED: process.env.PAYOUTS_ENABLED,
    PAYOUTS_MANUAL_PROVIDER_ENABLED:
      process.env.PAYOUTS_MANUAL_PROVIDER_ENABLED,
    PAYOUTS_WISE_ENABLED: process.env.PAYOUTS_WISE_ENABLED,
    PAYOUTS_AIRWALLEX_ENABLED: process.env.PAYOUTS_AIRWALLEX_ENABLED,
    PAYOUTS_CURRENCYCLOUD_ENABLED: process.env.PAYOUTS_CURRENCYCLOUD_ENABLED,
    PAYOUTS_CORPAY_ENABLED: process.env.PAYOUTS_CORPAY_ENABLED,
    PAYOUTS_STRIPE_GLOBAL_PAYOUTS_ENABLED:
      process.env.PAYOUTS_STRIPE_GLOBAL_PAYOUTS_ENABLED,
    PAYOUTS_EXECUTION_ENABLED: process.env.PAYOUTS_EXECUTION_ENABLED,
    PAYOUTS_SANDBOX_ONLY: process.env.PAYOUTS_SANDBOX_ONLY,
    FRONT_STAMP_KEY_ADMIN: process.env.FRONT_STAMP_KEY_ADMIN,
    FRONT_STAMP_KEY_MISSIONARY: process.env.FRONT_STAMP_KEY_MISSIONARY,
    FRONT_STAMP_KEY: process.env.FRONT_STAMP_KEY,
    FRONT_STAMP_KEY_PREVIOUS: process.env.FRONT_STAMP_KEY_PREVIOUS,
    FRONT_ADMIN_ORIGIN: process.env.FRONT_ADMIN_ORIGIN,
    FRONT_MISSIONARY_ORIGIN: process.env.FRONT_MISSIONARY_ORIGIN,
    OPERATIONS_NAMES: process.env.OPERATIONS_NAMES,
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_MAIN_DOMAIN: process.env.NEXT_PUBLIC_MAIN_DOMAIN,
    NEXT_PUBLIC_APP_VERSION: process.env.NEXT_PUBLIC_APP_VERSION,
    NEXT_PUBLIC_GIT_REF: process.env.NEXT_PUBLIC_GIT_REF,
    NEXT_PUBLIC_GIT_SHA: process.env.NEXT_PUBLIC_GIT_SHA,
    NEXT_PUBLIC_BUILD_DATE: process.env.NEXT_PUBLIC_BUILD_DATE,
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY:
      process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
    NEXT_PUBLIC_EMAIL_STUDIO_BUILDER:
      process.env.NEXT_PUBLIC_EMAIL_STUDIO_BUILDER,
    NEXT_PUBLIC_EMAIL_STUDIO_LEGACY_UNLAYER_ENABLED:
      process.env.NEXT_PUBLIC_EMAIL_STUDIO_LEGACY_UNLAYER_ENABLED,
    NEXT_PUBLIC_UNLAYER_PROJECT_ID: process.env.NEXT_PUBLIC_UNLAYER_PROJECT_ID,
    NEXT_PUBLIC_UNLAYER_WHITE_LABEL:
      process.env.NEXT_PUBLIC_UNLAYER_WHITE_LABEL,
    NEXT_PUBLIC_UNLAYER_ALLOWED_DOMAINS:
      process.env.NEXT_PUBLIC_UNLAYER_ALLOWED_DOMAINS,
    NEXT_PUBLIC_BRAND_NAME: process.env.NEXT_PUBLIC_BRAND_NAME,
    NEXT_PUBLIC_BRAND_LOGO_URL: process.env.NEXT_PUBLIC_BRAND_LOGO_URL,
    NEXT_PUBLIC_BRAND_PRIMARY_COLOR:
      process.env.NEXT_PUBLIC_BRAND_PRIMARY_COLOR,
    NEXT_PUBLIC_BRAND_ACCENT_COLOR: process.env.NEXT_PUBLIC_BRAND_ACCENT_COLOR,
    NEXT_PUBLIC_EMAIL_FOOTER_TEXT: process.env.NEXT_PUBLIC_EMAIL_FOOTER_TEXT,
    NEXT_PUBLIC_PDF_FOOTER_TEXT: process.env.NEXT_PUBLIC_PDF_FOOTER_TEXT,
    NEXT_PUBLIC_PDF_STUDIO_NATIVE_BUILDER_ENABLED:
      process.env.NEXT_PUBLIC_PDF_STUDIO_NATIVE_BUILDER_ENABLED,
    NEXT_PUBLIC_CLOUDINARY_ENABLED: process.env.NEXT_PUBLIC_CLOUDINARY_ENABLED,
    NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME:
      process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME,
    NEXT_PUBLIC_CLOUDINARY_API_KEY: process.env.NEXT_PUBLIC_CLOUDINARY_API_KEY,
    NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN,
    NEXT_PUBLIC_VIEW_TRANSITIONS_ENABLED:
      process.env.NEXT_PUBLIC_VIEW_TRANSITIONS_ENABLED,
    NEXT_PUBLIC_DONOR_URL: process.env.NEXT_PUBLIC_DONOR_URL,
  },
  skipValidation,
  emptyStringAsUndefined: true,
});

if (
  !skipValidation &&
  !env.NEXT_PUBLIC_SUPABASE_ANON_KEY &&
  !env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
) {
  throw new Error(
    "Missing Supabase public key. Set NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY or NEXT_PUBLIC_SUPABASE_ANON_KEY.",
  );
}

// Defense in depth: the E2E auth bypass must never be enabled on a protected
// deployment (production or hosted protected non-production). `isE2EAuthBypassEnabled`
// already blocks it when NODE_ENV === "production", but protected non-production
// targets report NODE_ENV !== "production", so gate on deployment identity here too.
const e2eAuthBypassRaw = process.env.E2E_AUTH_BYPASS?.trim().toLowerCase();

if (
  isProtectedRuntimeDeployment &&
  (e2eAuthBypassRaw === "true" || e2eAuthBypassRaw === "1")
) {
  throw new Error(
    "E2E_AUTH_BYPASS must not be enabled in protected deployments.",
  );
}

const turnstileKeyProblem = turnstileTestingKeyProblem({
  VERCEL_ENV: runtimeContext.VERCEL_ENV,
  VERCEL_TARGET_ENV: runtimeContext.VERCEL_TARGET_ENV,
  TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY,
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
});

if (!skipValidation && turnstileKeyProblem) {
  throw new Error(turnstileKeyProblem);
}

type ClientEnvKey = Extract<keyof typeof env, `NEXT_PUBLIC_${string}`>;

export const clientEnv: Pick<typeof env, ClientEnvKey> = env;
export const serverEnv = env;

export const runtimeEnvFlags = {
  hasSupabaseServiceKey: Boolean(supabaseServiceKey?.trim()),
  NODE_ENV: runtimeContext.NODE_ENV,
  VERCEL_ENV: runtimeContext.VERCEL_ENV,
  VERCEL_TARGET_ENV: runtimeContext.VERCEL_TARGET_ENV,
} as const;
