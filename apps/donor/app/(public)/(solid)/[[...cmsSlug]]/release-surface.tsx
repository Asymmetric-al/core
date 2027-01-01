import { TenantFragmentLink, TenantLink } from "@asym/auth/tenant-navigation";
import { renderReleaseImage } from "@asym/lib/cms/public-page-renderer";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { cn } from "@asym/ui/lib/utils";
import { ExternalLink } from "lucide-react";

import type { PublicBlockSurface } from "@asym/ui/components/public/blocks";
import type { PageTrailLinkProps } from "@asym/ui/components/public/page-trail";

export function renderReleaseTrailLink({
  href,
  className,
  children,
}: PageTrailLinkProps) {
  return (
    <TenantLink href={href} className={className}>
      {children}
    </TenantLink>
  );
}

export const releaseSurface: PublicBlockSurface = {
  renderMedia: ({ releaseImage, slot }) =>
    renderReleaseImage(releaseImage, slot),
  renderAction: ({ label, href, emphasis, openInNewTab }) => {
    let ActionLink: typeof TenantLink | typeof TenantFragmentLink | "a" = "a";

    if (href.startsWith("/")) {
      ActionLink = href.includes("#") ? TenantFragmentLink : TenantLink;
    }

    return (
      <ActionLink
        href={href}
        className={cn(
          buttonVariants({
            variant: emphasis === "secondary" ? "outline" : "default",
          }),
          "h-auto max-w-full shrink text-center whitespace-normal",
        )}
        {...(openInNewTab
          ? { target: "_blank", rel: "noopener noreferrer" }
          : {})}
      >
        {label}
        {openInNewTab ? (
          <>
            {" "}
            <ExternalLink
              aria-hidden="true"
              className="ml-1 inline-block size-4 shrink-0"
            />
            <span className="sr-only"> (opens in a new tab)</span>
          </>
        ) : null}
      </ActionLink>
    );
  },
};
