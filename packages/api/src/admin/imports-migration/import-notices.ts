export interface ImportNotice {
  readonly tenantId: string;
  readonly occurrence: string;
  readonly recipientUserId: string;
  readonly importId: string;
  readonly kind: "finished";
  readonly inApp: true;
  readonly email: "if_unread";
}

export interface ImportNotices {
  readonly accept: (
    notice: ImportNotice,
  ) => Promise<"accepted" | "existing" | "unavailable">;
}

export const LIVE_IMPORT_NOTICES: ImportNotices | undefined = undefined;
