"use client";

import { TenantLink, useRoutePathname } from "@asym/auth/tenant-navigation";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { useIsHydrated } from "@asym/lib/hooks/use-locale-format";
import { CRM_LISTS } from "./list-routes";

const links = [
  ...Object.values(CRM_LISTS),
  { title: "Tasks", href: "/crm/tasks" },
  { title: "Notes", href: "/crm/notes" },
  { title: "Relationships", href: "/crm/relationships" },
  { title: "Duplicates", href: "/crm/duplicates" },
];

export function CrmNavigation() {
  const pathname = useRoutePathname();
  const hydrated = useIsHydrated();

  return (
    <nav
      aria-label="CRM lists"
      className="flex min-w-0 flex-wrap gap-1 border-b px-4 py-2 sm:px-6 lg:px-7"
    >
      {links.map(({ href, title }) => {
        const active =
          hydrated &&
          (pathname === href ||
            (href === "/crm/duplicates" &&
              pathname.startsWith("/crm/duplicates/")));

        return (
          <TenantLink
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={buttonVariants({
              size: "sm",
              variant: active ? "secondary" : "ghost",
            })}
          >
            {title}
          </TenantLink>
        );
      })}
    </nav>
  );
}
