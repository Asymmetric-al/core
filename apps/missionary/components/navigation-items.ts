import {
  BarChart3,
  BookOpen,
  CreditCard,
  FileText,
  Heart,
  Home,
  Info,
  ListChecks,
  Newspaper,
  NotebookPen,
  NotebookTabs,
  ReceiptText,
  Settings,
  UserRoundPen,
  Users,
} from "lucide-react";

import type { AppSurface } from "@asym/database/document-reload";

export type UserRole = "donor" | "missionary" | "admin";

export interface NavItem {
  title: string;
  href: string;
  icon: typeof Home;
  targetApp?: AppSurface;
}

export interface NavGroup {
  /** Omitted for the first, unlabelled group. */
  label?: string;
  items: NavItem[];
}

const donorNavItems: NavItem[] = [
  {
    title: "Dashboard",
    href: "/donor-dashboard",
    icon: Home,
    targetApp: "donor",
  },
  {
    title: "Ministry Updates",
    href: "/donor-dashboard/feed",
    icon: Newspaper,
    targetApp: "donor",
  },
  {
    title: "My Giving",
    href: "/donor-dashboard/pledges",
    icon: Heart,
    targetApp: "donor",
  },
  {
    title: "Wallet",
    href: "/donor-dashboard/wallet",
    icon: CreditCard,
    targetApp: "donor",
  },
  {
    title: "History",
    href: "/donor-dashboard/history",
    icon: FileText,
    targetApp: "donor",
  },
  {
    title: "Settings",
    href: "/donor-dashboard/settings",
    icon: Settings,
    targetApp: "donor",
  },
];

/**
 * The missionary workspace, grouped by job: daily work first, then insight,
 * then the public page. Names match each page's title. Settings, help and
 * sign-out live in the account menu.
 */
const missionaryNavGroups: NavGroup[] = [
  {
    items: [
      { title: "Home", href: "/", icon: Home },
      { title: "Partners", href: "/donors", icon: Users },
      { title: "Tasks", href: "/tasks", icon: ListChecks },
      { title: "Updates", href: "/feed", icon: Newspaper },
    ],
  },
  {
    label: "Insights",
    items: [{ title: "Analytics", href: "/analytics", icon: BarChart3 }],
  },
  {
    label: "Your page",
    items: [{ title: "Giving page", href: "/profile", icon: UserRoundPen }],
  },
];

export interface NavOffer {
  resources?: boolean;
  checkIn?: boolean;
  support?: boolean;
  expenses?: boolean;
}

const resourcesNavItem: NavItem = {
  title: "Resources",
  href: "/resources",
  icon: BookOpen,
};

const checkInNavItem: NavItem = {
  title: "Check-in",
  href: "/check-in",
  icon: NotebookPen,
};

const supportNavItem: NavItem = {
  title: "Support account",
  href: "/support",
  icon: NotebookTabs,
};

const expensesNavItem: NavItem = {
  title: "Expenses",
  href: "/expenses",
  icon: ReceiptText,
};

export function getNavGroups(
  role: UserRole,
  {
    resources = false,
    checkIn = false,
    support = false,
    expenses = false,
  }: NavOffer = {},
): NavGroup[] {
  if (role !== "missionary") {
    return [{ items: donorNavItems }];
  }

  const own = [
    ...(support ? [supportNavItem] : []),
    ...(expenses ? [expensesNavItem] : []),
  ];

  const help = [
    ...(resources ? [resourcesNavItem] : []),
    ...(checkIn ? [checkInNavItem] : []),
  ];

  return [
    ...missionaryNavGroups,
    ...(own.length > 0 ? [{ label: "Your support", items: own }] : []),
    ...(help.length > 0 ? [{ label: "Help", items: help }] : []),
  ];
}

/** Every destination, flat (search and the current-section label). */
export function getNavItems(role: UserRole, offer: NavOffer = {}): NavItem[] {
  const items = getNavGroups(role, offer).flatMap((group) => group.items);

  return role === "missionary"
    ? [
        ...items,
        { title: "Settings", href: "/settings", icon: Settings },
        { title: "About this app", href: "/help/about", icon: Info },
      ]
    : items;
}
