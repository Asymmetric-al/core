import { HOME_BODY } from "../e2e/helpers/public-release";

export const directoryPath = "/tp3-directory";

export function directoryBody(assets: string[]) {
  return {
    ...HOME_BODY,
    title: "Directory",
    summary: null,
    seoDescription: null,
    slug: directoryPath.slice(1),
    path: directoryPath,
    blocks: assets.map((mediaId, index) => ({
      blockType: "media-feature",
      title: `Field team ${index + 1}`,
      mediaAlt: `Field team ${index + 1}`,
      mediaId,
    })),
  };
}
