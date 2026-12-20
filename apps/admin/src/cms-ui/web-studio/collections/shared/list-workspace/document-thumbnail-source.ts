import { createContext } from "react";

import { resolveDocumentThumbnail } from "./payload-list-grid";

import type { JsonBodyObject } from "../../../../../../lib/value-guards";

export const DocumentThumbnailSource = createContext<
  (doc: JsonBodyObject) => string | null
>(resolveDocumentThumbnail);
