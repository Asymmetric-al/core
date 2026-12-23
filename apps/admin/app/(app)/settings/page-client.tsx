"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import {
  BookOpen,
  ChevronRight,
  CreditCard,
  Landmark,
  LayoutTemplate,
  Mail,
  Users,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useId } from "react";

import type { Role } from "@asym/config/navigation";

type AdminDestination = {
  title: string;
  description: string;
  href: string;
  icon: LucideIcon;
  roles?: Role[];
  requiredCapability?: string;
};

const SECTIONS: { title: string; items: AdminDestination[] }[] = [
  {
    title: "People and access",
    items: [
      {
        title: "Members",
        description:
          "Staff and missionaries in this organization, their roles and invitations.",
        href: "/settings/teams",
        icon: Users,
      },
      {
        title: "Starting guide",
        description:
          "One short guide missionaries can read under Resources, when you offer it.",
        href: "/settings/starting-guide",
        icon: BookOpen,
        requiredCapability: "workspace_guide.manage",
      },
    ],
  },
  {
    title: "Services",
    items: [
      {
        title: "Email delivery",
        description:
          "Connect Resend, set the sender and check domain authentication.",
        href: "/settings/integrations/resend",
        icon: Mail,
      },
      {
        title: "Payment accounts",
        description:
          "Connect Stripe accounts per legal entity and inspect binding status.",
        href: "/settings/payments",
        icon: CreditCard,
        roles: ["admin"],
      },
    ],
  },
  {
    title: "Giving",
    items: [
      {
        title: "Funds",
        description:
          "Your organization's own funds, what donors see about each, and the shortcuts staff use.",
        href: "/settings/funds",
        icon: Landmark,
        requiredCapability: "contributions.manage_settings",
      },
    ],
  },
  {
    title: "Public identity",
    items: [
      {
        title: "Sites",
        description:
          "Your organization's Sites and the name donors see on their account.",
        href: "/settings/sites",
        icon: LayoutTemplate,
        requiredCapability: "sites.manage",
      },
    ],
  },
];

function AdminSection({
  title,
  items,
}: {
  title: string;
  items: AdminDestination[];
}) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-sm font-medium text-muted-foreground">
        {title}
      </h2>
      <ul className="flex flex-col gap-3">
        {items.map((item) => (
          <li key={item.href}>
            <Item variant="outline" render={<Link href={item.href} />}>
              <ItemMedia variant="icon">
                <item.icon aria-hidden="true" />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{item.title}</ItemTitle>
                <ItemDescription>{item.description}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <ChevronRight
                  aria-hidden="true"
                  className="size-4 text-muted-foreground"
                />
              </ItemActions>
            </Item>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function AdminPage() {
  const { role, capabilities } = useMC();

  const sections = SECTIONS.flatMap((section) => {
    const items = section.items.filter(
      (item) =>
        (!item.roles || item.roles.includes(role)) &&
        (!item.requiredCapability ||
          capabilities.includes(item.requiredCapability)),
    );

    return items.length > 0 ? [{ ...section, items }] : [];
  });

  return (
    <PageShell
      title="Administration"
      description="Manage who can use Mission Control and how its services are set up."
      density="compact"
    >
      <div className="grid gap-8 max-xl:max-w-3xl xl:grid-cols-2 xl:items-start">
        {sections.map((section) => (
          <AdminSection
            key={section.title}
            title={section.title}
            items={section.items}
          />
        ))}
      </div>
    </PageShell>
  );
}
