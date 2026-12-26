import { getWebStudioCollectionConfig } from "../../config";

import type {
  WebStudioCollectionConfig,
  WebStudioCollectionSlug,
} from "../../config";

export type StudioListCollectionSlug = WebStudioCollectionSlug;

type StudioListConfig = Pick<
  WebStudioCollectionConfig,
  | "createLabel"
  | "createHref"
  | "description"
  | "hasDrafts"
  | "listPath"
  | "sectionLabel"
  | "titlePlural"
  | "titleSingular"
>;

export const getStudioListConfig: (
  slug: StudioListCollectionSlug,
) => StudioListConfig = getWebStudioCollectionConfig;
