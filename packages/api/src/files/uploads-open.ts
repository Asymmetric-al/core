import { serverEnv } from "@asym/env";

import { fileRefusal } from "./commands";

export const fileUploadsOpen = () =>
  String(serverEnv.UNSCANNED_FILE_UPLOADS_ENABLED) === "true";

export function requireFileUploadsOpen(): void {
  if (!fileUploadsOpen()) {
    throw fileRefusal({ code: "55000", message: "file_uploads_closed" });
  }
}
