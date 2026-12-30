"use client";

import { publicSiteGenerationTag } from "@asym/api/cms/public";

export default function Page() {
  return <main>{publicSiteGenerationTag("site", 1)}</main>;
}
