import type { Capability } from "@asym/auth/context";

import type { FileContentType } from "./content-type";

export interface FileKindRule {
  readonly bucket: string;
  readonly addBy: readonly Capability[];
  readonly readBy: readonly Capability[];
  readonly removeBy: readonly Capability[];
  readonly maxBytes: number;
  readonly contentTypes: readonly FileContentType[];
  readonly commands: {
    readonly start: string;
    readonly pending: string;
    readonly open: string;
  };
}

export const FILE_KINDS = {
  staff_document: {
    bucket: "private-files",
    addBy: ["people.manage_members"],
    readBy: ["admin.dashboard.access"],
    removeBy: ["people.manage_members"],
    maxBytes: 15 * 1024 * 1024,
    contentTypes: ["application/pdf", "image/jpeg", "image/png"],
    commands: {
      start: "start_staff_document",
      pending: "pending_staff_document",
      open: "open_staff_document",
    },
  },
} as const satisfies Readonly<Record<string, FileKindRule>>;

export type FileKind = keyof typeof FILE_KINDS;
