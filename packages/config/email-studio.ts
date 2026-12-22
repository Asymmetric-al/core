import {
  DEFAULT_MERGE_TAG_REGISTRY,
  toLegacyUnlayerMergeTags,
} from "@asym/email/merge-tags";
import type { MergeTagRegistry } from "@asym/email/merge-tags";
import { clientEnv } from "@asym/env";

import { resolveStudioEnvironment } from "./studio-environment";

import type {
  UnlayerAppearance,
  UnlayerMergeTags,
} from "@asym/email/email-studio-types";

export interface EmailStudioBuilderConfig {
  requestedBuilder: "react_email";
  defaultBuilder: "react_email";
  legacyUnlayerEnabled: false;
}

export interface UnlayerAccountConfig {
  projectId: number | null;
  isConfigured: boolean;
  isWhiteLabel: boolean;
  allowedDomains: string[];
  environment: "development" | "production";
}

export interface EmailStudioBrandConfig {
  companyName: string;
  logoUrl?: string;
  primaryColor: string;
  accentColor: string;
  footerText?: string;
}

export interface EmailStudioFullConfig {
  account: UnlayerAccountConfig;
  builder: EmailStudioBuilderConfig;
  brand: EmailStudioBrandConfig;
  appearance: UnlayerAppearance;
  mergeTagRegistry: MergeTagRegistry;
  mergeTags: UnlayerMergeTags;
  features: {
    preview: boolean;
    imageEditor: boolean;
    stockImages: boolean;
    userUploads: boolean;
    audit: boolean;
    undoRedo: boolean;
    aiAssistant: boolean;
    customFonts: boolean;
    customBlocks: boolean;
  };
  export: {
    minifyHtml: boolean;
    cleanupCss: boolean;
    inlineCss: boolean;
  };
}

function getEnvironment(): "development" | "production" {
  return resolveStudioEnvironment(clientEnv);
}

function parseHostname(siteUrl: string): string | null {
  try {
    return new URL(siteUrl).hostname;
  } catch {
    return null;
  }
}

function getAllowedDomains(): string[] {
  const domains: string[] = [];

  domains.push("localhost", "127.0.0.1");

  const customDomains = clientEnv.NEXT_PUBLIC_UNLAYER_ALLOWED_DOMAINS;

  if (customDomains) {
    domains.push(...customDomains.split(",").map((d: string) => d.trim()));
  }

  const siteUrl = clientEnv.NEXT_PUBLIC_SITE_URL;

  if (siteUrl) {
    const hostname = parseHostname(siteUrl);

    if (hostname) {
      domains.push(hostname);
    }
  }

  return [...new Set(domains)];
}

export function getUnlayerAccountConfig(): UnlayerAccountConfig {
  const projectIdStr = clientEnv.NEXT_PUBLIC_UNLAYER_PROJECT_ID;
  const projectId = projectIdStr ? Number.parseInt(projectIdStr, 10) : null;

  const isValidProjectId =
    projectId !== null && !Number.isNaN(projectId) && projectId > 0;

  return {
    projectId: isValidProjectId ? projectId : null,
    isConfigured: isValidProjectId,
    isWhiteLabel: isValidProjectId && clientEnv.NEXT_PUBLIC_UNLAYER_WHITE_LABEL,
    allowedDomains: getAllowedDomains(),
    environment: getEnvironment(),
  };
}

export function getEmailStudioBrandConfig(): EmailStudioBrandConfig {
  return {
    companyName: clientEnv.NEXT_PUBLIC_BRAND_NAME || "GiveHope",
    logoUrl: clientEnv.NEXT_PUBLIC_BRAND_LOGO_URL,
    primaryColor: clientEnv.NEXT_PUBLIC_BRAND_PRIMARY_COLOR || "#0f172a",
    accentColor: clientEnv.NEXT_PUBLIC_BRAND_ACCENT_COLOR || "#2563eb",
    footerText: clientEnv.NEXT_PUBLIC_EMAIL_FOOTER_TEXT,
  };
}

export const DEFAULT_APPEARANCE: UnlayerAppearance = {
  theme: "modern_light",
  panels: {
    tools: {
      dock: "right",
      collapsible: true,
      defaultUncollapsed: true,
    },
  },
  features: {
    preview: true,
    imageEditor: true,
    stockImages: true,
    userUploads: true,
    audit: true,
    undoRedo: true,
    textEditor: {
      spellChecker: true,
      tables: true,
      cleanPaste: true,
      emojis: true,
    },
  },
};

export const DEFAULT_MERGE_TAGS: UnlayerMergeTags = toLegacyUnlayerMergeTags(
  DEFAULT_MERGE_TAG_REGISTRY,
);

export function getEmailStudioBuilderConfig(): EmailStudioBuilderConfig {
  // Email Studio uses React Email exclusively. Unlayer is retained only for
  // PDF Studio and for reading legacy templates already stored as "unlayer";
  // it is never offered as an Email Studio editing surface.
  return {
    requestedBuilder: "react_email",
    defaultBuilder: "react_email",
    legacyUnlayerEnabled: false,
  };
}

export function getEmailStudioConfig(): EmailStudioFullConfig {
  const account = getUnlayerAccountConfig();
  const builder = getEmailStudioBuilderConfig();
  const brand = getEmailStudioBrandConfig();

  return {
    account,
    builder,
    brand,
    appearance: DEFAULT_APPEARANCE,
    mergeTagRegistry: DEFAULT_MERGE_TAG_REGISTRY,
    mergeTags: DEFAULT_MERGE_TAGS,
    features: {
      preview: true,
      imageEditor: true,
      stockImages: account.isConfigured,
      userUploads: true,
      audit: true,
      undoRedo: true,
      aiAssistant: account.isWhiteLabel,
      customFonts: account.isWhiteLabel,
      customBlocks: account.isConfigured,
    },
    export: {
      minifyHtml: true,
      cleanupCss: true,
      inlineCss: true,
    },
  };
}
