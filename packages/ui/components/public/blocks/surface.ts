import type { ReleaseImage } from "@asym/lib/cms/release-image";
import type { ReactNode } from "react";

export interface PublicBlockSurface {
  renderMedia: (input: {
    media: unknown;
    releaseImage: ReleaseImage | null;
    slot: PublicBlockMediaSlot;
  }) => ReactNode;
  renderAction: (input: PublicBlockAction) => ReactNode;
}

export type PublicBlockMediaSlot = "banner" | "feature";

export interface PublicBlockAction {
  label: string;
  href: string;
  emphasis: "primary" | "secondary";
  openInNewTab: boolean;
}
