import { renderPublicCmsPageContent } from "@asym/lib/cms/public-page-renderer";
import type { PublicBlockSurface } from "./surface";
import { VideoPlayer } from "./video-player";

export function renderPageProse(
  content: Parameters<typeof renderPublicCmsPageContent>[0],
  key: string,
  renderVideo: PublicBlockSurface["renderVideo"] = (video, id) => (
    <VideoPlayer key={id} video={video} />
  ),
) {
  return renderPublicCmsPageContent(content, key, renderVideo);
}
