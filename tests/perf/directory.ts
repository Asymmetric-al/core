import { aboutBody } from "../e2e/helpers/public-release";

export const directoryPath = "/tp3-directory";

export function directoryBody(assets: string[]) {
  return {
    ...aboutBody(assets[0]!),
    title: "Directory",
    slug: directoryPath.slice(1),
    path: directoryPath,
    blocks: assets.slice(1).map((mediaId, index) => ({
      blockType: "media-feature",
      title: `Field team ${index + 1}`,
      mediaAlt: `Field team ${index + 1}`,
      mediaId,
    })),
  };
}
