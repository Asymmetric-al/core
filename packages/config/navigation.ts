import {
  BarChart3,
  Calculator,
  CalendarDays,
  CheckSquare,
  DollarSign,
  FileText,
  Globe,
  Heart,
  House,
  LifeBuoy,
  Mail,
  Megaphone,
  NotebookTabs,
  Rocket,
  Shield,
  ShieldCheck,
  Users,
  Zap,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

export type Role = "staff" | "admin";

export interface AccessRule {
  roles?: readonly Role[];
  requiredCapability?: string;
  requiredAnyCapability?: readonly string[];
}

/** Sidebar group a destination belongs to. */
export type NavSection = "home" | "modules" | "tools" | "system";

/** A page inside a module (sidebar submenu and search result). */
export interface NavSubItem extends AccessRule {
  id: string;
  title: string;
  href: string;
  /** Other words staff use for this page, matched by search only. */
  keywords?: readonly string[];
}

/**
 * One Mission Control destination. The same entry names the sidebar link,
 * the search result and the page heading, so a destination is called the
 * same thing everywhere.
 */
export interface NavItem extends AccessRule {
  id: string;
  title: string;
  href: string;
  icon: LucideIcon;
  section: NavSection;
  /** Pages inside the module, first one the module's own home. */
  items?: NavSubItem[];
  /** Other words staff use for this destination, matched by search only. */
  keywords?: readonly string[];
}

const NAV_SECTION_MAP = {
  home: "home",
  modules: "modules",
  tools: "tools",
  system: "system",
} satisfies Record<NavSection, NavSection>;

const NAV_SECTIONS: readonly NavSection[] = Object.values(NAV_SECTION_MAP);

export const NAV_SECTION_LABELS: Record<NavSection, string | null> = {
  home: null,
  modules: "Modules",
  tools: "Tools",
  system: "System",
};

export const navigation: NavItem[] = [
  {
    id: "home",
    title: "Home",
    href: "/",
    icon: House,
    section: "home",
    keywords: ["dashboard", "start"],
  },
  {
    id: "crm",
    title: "CRM",
    href: "/crm",
    icon: Users,
    requiredCapability: "admin.crm.manage",
    section: "modules",
    keywords: [
      "all records",
      "records",
      "contacts",
      "donors",
      "partners",
      "people",
      "organizations",
    ],
    items: [
      {
        id: "crm-records",
        title: "All records",
        href: "/crm",
        keywords: ["contacts", "donors", "churches", "organizations"],
      },
      {
        id: "crm-people",
        title: "People",
        href: "/crm/people",
        requiredCapability: "admin.crm.manage",
        keywords: ["person", "individuals"],
      },
      {
        id: "crm-churches",
        title: "Churches",
        href: "/crm/churches",
        requiredCapability: "admin.crm.manage",
        keywords: ["church", "congregations"],
      },
      {
        id: "crm-organizations",
        title: "Organizations",
        href: "/crm/organizations",
        requiredCapability: "admin.crm.manage",
        keywords: ["organisations", "businesses"],
      },
      {
        id: "crm-households",
        title: "Households",
        href: "/crm/households",
        requiredCapability: "admin.crm.manage",
        keywords: ["family", "families"],
      },
      {
        id: "crm-tasks",
        title: "Tasks",
        href: "/crm/tasks",
        requiredCapability: "admin.crm.manage",
        keywords: ["work queue", "my tasks", "all tasks", "follow-ups"],
      },
      {
        id: "crm-notes",
        title: "Notes",
        href: "/crm/notes",
        keywords: ["contact notes", "memos"],
      },
      {
        id: "crm-relationships",
        title: "Relationships",
        href: "/crm/relationships",
        keywords: ["households", "pledges", "activity"],
      },
      {
        id: "crm-duplicates",
        title: "Duplicates",
        href: "/crm/duplicates",
        keywords: ["possible duplicates", "duplicate pairs", "compare records"],
      },
      {
        id: "crm-imports",
        title: "Import",
        href: "/crm/imports",
        requiredCapability: "imports.commit",
        keywords: ["import", "upload", "spreadsheet", "migration"],
      },
    ],
  },
  {
    id: "workers",
    title: "Workers",
    href: "/workers",
    icon: ShieldCheck,
    section: "modules",
    keywords: [
      "missionaries",
      "field workers",
      "security level",
      "restricted",
      "public alias",
      "do not publish",
    ],
  },
  {
    id: "contributions",
    title: "Contributions",
    href: "/contributions",
    icon: DollarSign,
    requiredCapability: "admin.gifts.manage",
    section: "modules",
    keywords: [
      "donations",
      "gifts",
      "giving",
      "payments",
      "receipts",
      "refunds",
    ],
  },
  {
    id: "accounting",
    title: "Accounting",
    href: "/accounting",
    icon: Calculator,
    requiredCapability: "accounting.view",
    section: "modules",
    keywords: ["books", "ready for accounting", "quickbooks", "xero"],
  },
  {
    id: "field-accounts",
    title: "Field Accounts",
    href: "/field-accounts",
    icon: NotebookTabs,
    requiredCapability: "field_accounts.view",
    section: "modules",
    keywords: ["ministry support", "missionary support", "support account"],
  },
  {
    id: "reports",
    title: "Reports",
    href: "/reports",
    icon: BarChart3,
    requiredCapability: "admin.reports.view",
    section: "modules",
    keywords: ["analytics", "giving totals", "insights"],
  },
  {
    id: "feed",
    title: "Ministry Updates",
    href: "/feed",
    icon: Megaphone,
    requiredCapability: "admin.dashboard.access",
    section: "modules",
    keywords: ["feed", "posts", "missionary updates", "news"],
    items: [
      {
        id: "feed-moderation",
        title: "Moderation",
        href: "/feed",
        keywords: ["review posts", "comments"],
      },
      {
        id: "feed-org-updates",
        title: "Org updates",
        href: "/feed/org-updates",
        keywords: [
          "organization news",
          "announcements",
          "organization updates",
        ],
      },
    ],
  },
  {
    id: "care",
    title: "Member Care",
    href: "/care",
    icon: Heart,
    requiredCapability: "care.access",
    section: "modules",
    keywords: ["pastoral care", "missionary care", "follow-up", "check-ins"],
    items: [
      {
        id: "care-overview",
        title: "Overview",
        href: "/care",
        keywords: ["care needs", "field staff"],
      },
      {
        id: "care-directory",
        title: "Directory",
        href: "/care/directory",
        keywords: ["members in care", "missionaries"],
      },
      {
        id: "care-settings",
        title: "Rules",
        href: "/care/settings",
        keywords: ["care rules", "contact schedules", "care settings"],
      },
    ],
  },
  {
    id: "mobilize",
    title: "Mobilize",
    href: "/mobilize",
    icon: Rocket,
    requiredCapability: "admin.dashboard.access",
    section: "modules",
    keywords: ["applicants", "candidates", "recruiting", "pipeline"],
    items: [
      {
        id: "mobilize-pipeline",
        title: "Pipeline",
        href: "/mobilize",
        keywords: ["applicants", "candidates", "applications"],
      },
      {
        id: "mobilize-locations",
        title: "Locations",
        href: "/mobilize/locations",
        keywords: ["map", "fields", "projects"],
      },
    ],
  },
  {
    id: "web-studio",
    title: "Web Studio",
    href: "/web-studio",
    icon: Globe,
    requiredAnyCapability: ["web_studio.edit", "web_studio.publish"],
    section: "tools",
    keywords: ["website", "cms", "pages"],
  },
  {
    id: "email",
    title: "Email Studio",
    href: "/email",
    icon: Mail,
    roles: ["admin"],
    section: "tools",
    keywords: ["email templates", "donor email", "newsletters"],
  },
  {
    id: "pdf",
    title: "PDF Studio",
    href: "/pdf",
    icon: FileText,
    roles: ["admin"],
    section: "tools",
    keywords: [
      "documents",
      "receipt templates",
      "giving statements",
      "letters",
    ],
  },
  {
    id: "tasks",
    title: "Tasks",
    href: "/tasks",
    icon: CheckSquare,
    requiredCapability: "admin.dashboard.access",
    section: "tools",
    keywords: ["follow-ups", "needs attention"],
  },
  {
    id: "support",
    title: "Support Hub",
    href: "/support",
    icon: LifeBuoy,
    requiredCapability: "admin.dashboard.access",
    section: "tools",
    keywords: ["help desk", "email support", "conversations", "tickets"],
    items: [
      {
        id: "support-inbox",
        title: "Inbox",
        href: "/support",
        keywords: ["conversations", "email", "shared inbox"],
      },
      // Same order as the Support Hub tabs (SupportSubNav).
      {
        id: "support-tickets",
        title: "Tickets",
        href: "/support/tickets",
        keywords: ["requests", "support tracks", "new ticket"],
      },
      {
        id: "support-reports",
        title: "Reports",
        href: "/support/reports",
        keywords: ["support analytics", "response time"],
      },
      {
        id: "support-settings",
        title: "Settings",
        href: "/support/settings",
        keywords: [
          "assignment rules",
          "business hours",
          "sla policies",
          "signatures",
          "labels",
        ],
      },
    ],
  },
  {
    id: "events",
    title: "Events",
    href: "/events",
    icon: CalendarDays,
    requiredCapability: "admin.dashboard.access",
    section: "tools",
    keywords: ["registrations", "speakers", "sessions", "venues"],
  },
  {
    id: "automations",
    title: "Automations",
    href: "/automations",
    icon: Zap,
    requiredCapability: "admin.dashboard.access",
    section: "tools",
    keywords: ["workflows", "rules", "background jobs"],
    items: [
      {
        id: "automations-rules",
        title: "Rules",
        href: "/automations",
        roles: ["admin"],
        keywords: ["automation rules", "triggers"],
      },
      {
        id: "automations-runs",
        title: "Workflow runs",
        href: "/workflows",
        keywords: ["workflows", "run history", "background jobs"],
      },
    ],
  },
  {
    id: "admin",
    title: "Administration",
    href: "/settings",
    icon: Shield,
    requiredAnyCapability: [
      "people.manage_members",
      "payments.manage_account",
      "contributions.manage_settings",
      "sites.manage",
      "workspace_guide.manage",
      "workspace_resources.manage",
    ],
    section: "system",
    keywords: ["settings", "access", "roles"],
    items: [
      {
        id: "admin-overview",
        title: "Overview",
        href: "/settings",
        keywords: ["administration"],
      },
      {
        id: "admin-teams",
        title: "Members",
        href: "/settings/teams",
        requiredCapability: "people.manage_members",
        keywords: [
          "members",
          "staff",
          "missionaries",
          "users",
          "roles",
          "teams",
          "people",
          "invitations",
        ],
      },
      // Same order as the Administration page: people and access, then
      // services (Email delivery, Eve).
      {
        id: "admin-starting-guide",
        title: "Starting guide",
        href: "/settings/starting-guide",
        requiredCapability: "workspace_guide.manage",
        keywords: ["getting started", "missionary resources", "onboarding"],
      },
      {
        id: "admin-resource-library",
        title: "Resource library",
        href: "/settings/resource-library",
        requiredCapability: "workspace_resources.manage",
        keywords: ["missionary resources", "links", "training material"],
      },
      {
        id: "admin-email-delivery",
        title: "Email delivery",
        href: "/settings/integrations/resend",
        roles: ["admin"],
        keywords: ["resend", "sending domain", "email settings"],
      },
      {
        id: "admin-payments",
        title: "Payment accounts",
        href: "/settings/payments",
        requiredCapability: "payments.manage_account",
        keywords: ["stripe", "connect", "onboarding", "payouts", "giving"],
      },
      {
        id: "admin-funds",
        title: "Funds",
        href: "/settings/funds",
        requiredCapability: "contributions.manage_settings",
        keywords: ["organization funds", "fund shortcuts", "restricted funds"],
      },
      {
        id: "admin-approval-policy",
        title: "Approval policy",
        href: "/settings/approval-policy",
        requiredCapability: "contributions.manage_settings",
        keywords: ["refunds", "corrections", "approver", "two people"],
      },
      {
        id: "admin-sites",
        title: "Sites",
        href: "/settings/sites",
        requiredCapability: "sites.manage",
        keywords: ["site", "websites", "brand", "donor account name"],
      },
    ],
  },
];

export function isAccessAllowed(
  rule: AccessRule,
  role: Role,
  capabilities: readonly string[] = [],
): boolean {
  return (
    (!rule.roles || rule.roles.includes(role)) &&
    (!rule.requiredCapability ||
      capabilities.includes(rule.requiredCapability)) &&
    (!rule.requiredAnyCapability ||
      rule.requiredAnyCapability.some((capability) =>
        capabilities.includes(capability),
      ))
  );
}

function hasAccessRule(rule: AccessRule): boolean {
  return Boolean(
    rule.roles ?? rule.requiredCapability ?? rule.requiredAnyCapability,
  );
}

export function getNavItemsByRole(
  role: Role,
  capabilities?: readonly string[],
  granted: readonly NavItem[] = [],
): NavItem[] {
  return [...navigation, ...granted].flatMap((item): NavItem[] => {
    if (!isAccessAllowed(item, role, capabilities)) {
      return [];
    }

    if (!item.items?.some(hasAccessRule)) {
      return [item];
    }

    const items = item.items.filter((sub) =>
      isAccessAllowed(sub, role, capabilities),
    );

    if (items.some((sub) => sub.href === item.href)) {
      return [{ ...item, items }];
    }

    return items.map((sub) => ({
      ...sub,
      icon: item.icon,
      section: item.section,
    }));
  });
}

/** The role's destinations grouped by sidebar section, in display order. */
export function getNavSectionsByRole(
  role: Role,
  capabilities?: readonly string[],
  granted?: readonly NavItem[],
): { section: NavSection; label: string | null; items: NavItem[] }[] {
  const items = getNavItemsByRole(role, capabilities, granted);

  return NAV_SECTIONS.flatMap((section) => {
    const sectionItems = items.filter((item) => item.section === section);

    return sectionItems.length > 0
      ? [{ section, label: NAV_SECTION_LABELS[section], items: sectionItems }]
      : [];
  });
}

/**
 * The destination a path belongs to: the longest href that is the path or a
 * parent of it, a module's sub-page winning over the module on a tie. Used
 * for the sidebar's current link and search.
 */
export function findNavDestination(
  pathname: string,
  granted: readonly NavItem[] = [],
): { item: NavItem; sub: NavSubItem | null } | null {
  const matches = (href: string) =>
    href === "/"
      ? pathname === "/"
      : pathname === href || pathname.startsWith(`${href}/`);

  let best: { item: NavItem; sub: NavSubItem | null; length: number } | null =
    null;

  for (const item of [...navigation, ...granted]) {
    if (matches(item.href) && item.href.length > (best?.length ?? -1)) {
      best = { item, sub: null, length: item.href.length };
    }

    for (const sub of item.items ?? []) {
      if (matches(sub.href) && sub.href.length >= (best?.length ?? -1)) {
        best = { item, sub, length: sub.href.length };
      }
    }
  }

  return best ? { item: best.item, sub: best.sub } : null;
}
