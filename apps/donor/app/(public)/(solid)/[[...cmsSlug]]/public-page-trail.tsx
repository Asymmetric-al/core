import { readPublicPageTrail } from "@asym/api/cms/public";
import { publicPageAncestorPaths } from "@asym/lib/cms/public-page";
import { PageTrail } from "@asym/ui/components/public/page-trail";

import { RELEASE_TRAIL_ID } from "./release-landmarks";
import { renderReleaseTrailLink } from "./release-surface";

export async function PublicPageTrail({
  host,
  path,
  currentTitle,
}: {
  host: string;
  path: string;
  currentTitle: string;
}) {
  if (publicPageAncestorPaths(path).length === 0) {
    return null;
  }

  const items = await readPublicPageTrail(host, path);

  if (items.length === 0) {
    return null;
  }

  return (
    <div id={RELEASE_TRAIL_ID} className="mb-4 min-h-5">
      <PageTrail
        items={items}
        currentTitle={currentTitle}
        renderLink={renderReleaseTrailLink}
      />
    </div>
  );
}
