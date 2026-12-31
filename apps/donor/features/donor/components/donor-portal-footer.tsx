import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { siteConfig } from "@asym/config/site";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Suspense } from "react";

import { RequestOrganizationName } from "./request-organization-name";

export function DonorPortalFooter() {
  const links = [
    { label: "Privacy", href: "/privacy" },
    { label: "Terms", href: "/terms" },
    { label: "Help", href: "/help/about" },
  ];

  return (
    <footer className="border-t border-border pb-20 md:pb-0">
      <div className="container-responsive flex flex-col gap-2 py-6 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
        <div>
          <Suspense fallback={<Skeleton className="h-5 w-32" />}>
            <RequestOrganizationName otherwise={siteConfig.name} />
          </Suspense>
        </div>
        <ul className="flex gap-4">
          {links.map((link) => (
            <li key={link.href}>
              <Link
                href={link.href}
                className="inline-flex items-center justify-center hover:text-foreground pointer-coarse:min-w-11"
              >
                {link.label}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </footer>
  );
}
