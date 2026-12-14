import type { EmailJsonObject, EmailJsonValue } from "./types";

export const EMAIL_BUILDER_KINDS = ["unlayer", "react_email"] as const;

export type EmailBuilderKind = (typeof EMAIL_BUILDER_KINDS)[number];

export type EmailStudioTemplateStatus = "draft" | "published" | "archived";

export interface EmailDesignEnvelope<TDesign = EmailJsonObject> {
  builder: EmailBuilderKind;
  builderVersion: string;
  design: TDesign;
  html?: string | null;
  text?: string | null;
  exportedAt?: string | null;
  metadata?: {
    subject?: string;
    preheader?: string;
    schemaVersion?: number;
    migrationSource?: EmailBuilderKind;
    migratedAt?: string;
  };
}

export interface ReactEmailDesignJSON {
  type: "doc";
  content?: EmailJsonValue[];
  [key: string]: EmailJsonValue | undefined;
}

export interface EmailStudioExportOptions {
  subject?: string;
  preheader?: string;
  mergeTagSamples?: Record<string, string>;
  minify?: boolean;
}

export type EmailStudioDesignDocument =
  | EmailJsonObject
  | {
      readonly type?: unknown;
      readonly content?: unknown;
      readonly body?: unknown;
      readonly counters?: unknown;
      readonly schemaVersion?: unknown;
    };

export interface EmailStudioExportResult {
  builder: EmailBuilderKind;
  builderVersion: string;
  design: EmailStudioDesignDocument;
  html: string;
  text: string;
  subject?: string;
  preheader?: string;
}

export interface EmailStudioEditorHandle {
  getBuilderKind: () => EmailBuilderKind;
  exportEmail: (
    options?: EmailStudioExportOptions,
  ) => Promise<EmailStudioExportResult>;
  exportDesign: () => Promise<EmailStudioDesignDocument>;
  saveDesign: (
    options?: EmailStudioExportOptions,
  ) => Promise<EmailStudioDesignDocument>;
  loadDesign: (design: EmailStudioDesignDocument | string) => void;
  undo: () => void;
  redo: () => void;
  focus?: () => void;
  canUndo?: () => boolean;
  canRedo?: () => boolean;
  insertMergeTag?: (key: string) => void;
}

export const EMPTY_REACT_EMAIL_DESIGN: ReactEmailDesignJSON = {
  type: "doc",
  content: [],
};

export function isRecord(value: unknown): value is EmailJsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isEmailBuilderKind(value: unknown): value is EmailBuilderKind {
  return (
    typeof value === "string" &&
    (EMAIL_BUILDER_KINDS as readonly string[]).includes(value)
  );
}

const EMAIL_BUILDER_KIND_MAP = new Map<string, EmailBuilderKind>(
  EMAIL_BUILDER_KINDS.map((kind) => [kind, kind]),
);

export function normalizeEmailBuilderKind(
  value: string | null | undefined,
  fallback: EmailBuilderKind = "react_email",
): EmailBuilderKind {
  if (!value) {
    return fallback;
  }

  return EMAIL_BUILDER_KIND_MAP.get(value) ?? fallback;
}

export function isReactEmailDesignJSON(
  value: unknown,
): value is ReactEmailDesignJSON {
  return isRecord(value) && value.type === "doc";
}

export function isEmailDesignEnvelope(
  value: unknown,
): value is EmailDesignEnvelope {
  return (
    isRecord(value) &&
    isEmailBuilderKind(value.builder) &&
    typeof value.builderVersion === "string" &&
    isRecord(value.design)
  );
}

export function createEmailDesignEnvelope<
  TDesign extends Record<string, unknown>,
>(
  input: Omit<EmailDesignEnvelope<TDesign>, "builderVersion"> & {
    builderVersion?: string | null;
  },
): EmailDesignEnvelope<TDesign> {
  return {
    ...input,
    builderVersion: input.builderVersion || "unknown",
  };
}
