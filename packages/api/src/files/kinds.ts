import type { Capability } from "@asym/auth/context";
import type { Database } from "@asym/database/types";

import type { FileContentType } from "./content-type";

type CommandName = keyof Database["public"]["Functions"];

export interface FileKindRule {
  readonly bucket: string;
  readonly addBy: readonly Capability[];
  readonly readBy: readonly Capability[];
  readonly holdBy: readonly Capability[];
  readonly retentionClass: string;
  readonly maxBytes: number;
  readonly contentTypes: readonly FileContentType[];
  readonly commands: {
    readonly start: CommandName;
    readonly pending: CommandName;
    readonly open: CommandName;
  };
}

export const FILE_KINDS = {
  bank_statement: {
    bucket: "private-files",
    addBy: ["accounting.manage_setup"],
    readBy: ["accounting.manage_setup"],
    holdBy: [],
    retentionClass: "bank_statement_evidence",
    maxBytes: 15 * 1024 * 1024,
    contentTypes: ["text/csv"],
    commands: {
      start: "start_bank_statement_file",
      pending: "pending_bank_statement_file",
      open: "open_bank_statement_file",
    },
  },
  opening_evidence: {
    bucket: "private-files",
    addBy: ["accounting.manage_setup"],
    readBy: ["accounting.manage_setup"],
    holdBy: [],
    retentionClass: "opening_balance_evidence",
    maxBytes: 15 * 1024 * 1024,
    contentTypes: ["application/pdf", "image/jpeg", "image/png", "text/csv"],
    commands: {
      start: "start_opening_file",
      pending: "pending_opening_file",
      open: "open_opening_file",
    },
  },
  sealed_care_file: {
    bucket: "private-files",
    addBy: ["care.access"],
    readBy: ["care.access"],
    holdBy: [],
    retentionClass: "sealed_care_case",
    maxBytes: 15 * 1024 * 1024,
    contentTypes: ["application/pdf", "image/jpeg", "image/png"],
    commands: {
      start: "start_sealed_care_file",
      pending: "pending_sealed_care_file",
      open: "open_sealed_care_file",
    },
  },
} as const satisfies Readonly<Record<string, FileKindRule>>;

export type FileKind = keyof typeof FILE_KINDS;

export function fileKindRule(kind: FileKind): FileKindRule {
  if (!Object.hasOwn(FILE_KINDS, kind)) {
    throw new Error("Core knows no such kind of private file.");
  }

  return FILE_KINDS[kind];
}
