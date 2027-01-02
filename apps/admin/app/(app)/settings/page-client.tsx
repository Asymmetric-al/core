"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { isAccessAllowed } from "@asym/config/navigation";
import type { AccessRule } from "@asym/config/navigation";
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
import { useQuery } from "@tanstack/react-query";
import {
  BookOpen,
  Bot,
  Library,
  ChevronRight,
  CreditCard,
  Landmark,
  LockKeyhole,
  LayoutTemplate,
  LifeBuoy,
  Mail,
  Receipt,
  ShieldCheck,
  Users,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useId } from "react";

import { AGENTS_QUERY_KEY, loadAgents } from "./agents/agents-api";

type AdminDestination = AccessRule & {
  title: string;
  description: string;
  href: string;
  icon: LucideIcon;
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
        title: "Security",
        description:
          "Requests, active access and emergency reviews for protected workers’ identities. You need Security Clearance to see them.",
        href: "/settings/security",
        icon: LockKeyhole,
      },
      {
        title: "Starting guide",
        description:
          "One short guide missionaries can read under Resources, when you offer it.",
        href: "/settings/starting-guide",
        icon: BookOpen,
        requiredCapability: "workspace_guide.manage",
      },
      {
        title: "Resource library",
        description:
          "Links to pages, videos and files that missionaries can find under Resources.",
        href: "/settings/resource-library",
        icon: Library,
        requiredCapability: "workspace_resources.manage",
      },
      {
        title: "Asym support access",
        description:
          "Who from Asym can look into your organization now, why and until when, and how to end it.",
        href: "/settings/support-access",
        icon: LifeBuoy,
        requiredCapability: "people.manage_members",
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
        roles: ["admin"],
      },
      {
        title: "Payment accounts",
        description:
          "Connect Stripe accounts per legal entity and inspect binding status.",
        href: "/settings/payments",
        icon: CreditCard,
        requiredCapability: "payments.manage_account",
      },
    ],
  },
  {
    title: "Giving",
    items: [
      {
        title: "Funds",
        description:
          "Every fund a gift can name, what donors see about your organization’s own funds, and the shortcuts staff use.",
        href: "/settings/funds",
        icon: Landmark,
        requiredCapability: "contributions.manage_settings",
      },
      {
        title: "Refund & Correction Approval Policy",
        description:
          "Who must approve a refund or a correction, and above which amount a second person is needed.",
        href: "/settings/approval-policy",
        icon: ShieldCheck,
        requiredCapability: "contributions.manage_settings",
      },
    ],
  },
  {
    title: "Money out",
    items: [
      {
        title: "Expenses",
        description:
          "Whether missionaries can send expenses, from which day, and who reviews them.",
        href: "/settings/expenses",
        icon: Receipt,
        requiredCapability: "expenses.manage_program",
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

const AGENTS: AdminDestination = {
  title: "Agents",
  description:
    "Programs that work for one person here: what they can do, and how to stop them.",
  href: "/settings/agents",
  icon: Bot,
  requiredCapability: "people.manage_members",
};

const AGENTS_SECTION = "People and access";

function useAgentsAreUsed(isAllowed: boolean) {
  const { data, isError } = useQuery({
    queryKey: [...AGENTS_QUERY_KEY, "used"],
    queryFn: ({ signal }) => loadAgents(null, signal),
    select: ({ canConnect, agents }) => canConnect || agents.length > 0,
    enabled: isAllowed,
    retry: false,
  });

  return isAllowed && (isError || data === true);
}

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
                <ItemDescription className="line-clamp-none">
                  {item.description}
                </ItemDescription>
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

  const showsAgents = useAgentsAreUsed(
    isAccessAllowed(AGENTS, role, capabilities),
  );

  const sections = SECTIONS.flatMap((section) => {
    const items = section.items.filter((item) =>
      isAccessAllowed(item, role, capabilities),
    );

    if (showsAgents && section.title === AGENTS_SECTION) {
      items.push(AGENTS);
    }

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
