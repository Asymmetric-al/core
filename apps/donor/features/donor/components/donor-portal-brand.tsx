import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { siteConfig } from "@asym/config/site-client";

import { initials } from "@/lib/donor-display";

export function DonorPortalBrand({
  organization,
}: {
  organization: string | null;
}) {
  const name = organization ?? siteConfig.name;

  const mark =
    organization === null ? siteConfig.shortName : initials(organization);

  return (
    <Link
      href="/donor-dashboard"
      className="flex shrink-0 items-center justify-center gap-2 pointer-coarse:min-w-11"
      aria-label={`${mark} ${name} donor portal`}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground">
        {mark}
      </span>{" "}
      <span className="hidden max-w-48 truncate text-base font-semibold tracking-tight text-foreground sm:inline md:hidden xl:inline">
        {name}
      </span>
    </Link>
  );
}
