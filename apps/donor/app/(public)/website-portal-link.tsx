import {
  readWebsiteSiteId,
  websiteAccountHref,
  websiteHomeReturn,
} from "@asym/api/auth/website-hand-off";
import { isCoreName } from "@asym/auth/core-names";
import { FooterLinkSection } from "@asym/ui/components/public/footer";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { headers } from "next/headers";
import Link from "next/link";

async function portalHref(): Promise<string | null> {
  const host = (await headers()).get("host")?.trim() ?? "";

  const [siteId, returnUrl] = isCoreName(host)
    ? [null, null]
    : await Promise.all([readWebsiteSiteId(host), websiteHomeReturn(host)]);

  return websiteAccountHref({ host, siteId, to: "portal", returnUrl });
}

export async function FooterPortalSection() {
  const href = await portalHref();

  if (!href) {
    return null;
  }

  return (
    <FooterLinkSection
      title="Giving"
      links={[{ label: "Donor Portal", href }]}
    />
  );
}

export async function NotFoundPortalLink() {
  const href = await portalHref();

  if (!href) {
    return null;
  }

  return (
    <div className="flex flex-wrap justify-center gap-2">
      <Link href={href} className={buttonVariants()}>
        Go to the donor portal
      </Link>
    </div>
  );
}
