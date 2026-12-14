import {
  Settings,
  LayoutDashboard,
  Globe,
  Users,
  DollarSign,
  Mail,
  FileText,
  PenTool,
  Rocket,
  BarChart3,
  HelpCircle,
  Zap,
  Heart,
  CalendarDays,
  Plus,
  ChevronRight,
  ChevronLeft,
  ChevronDown,
  Menu,
  Bell,
  Command,
  LogOut,
  Building2,
  ChevronsUpDown,
  Check,
  Search,
  User,
  ArrowRight,
  CheckSquare,
  Compass,
  Megaphone,
  Send,
} from "lucide-react";
import type { LucideIcon, LucideProps } from "lucide-react";

import type React from "react";

export function isLucideIconComponent(
  name: string | LucideIcon,
): name is LucideIcon {
  if (name === null || name === undefined) {
    return false;
  }

  return typeof name !== "string";
}

const iconMap = new Map<string, React.ComponentType<LucideProps>>(
  Object.entries({
    LayoutDashboard,
    Globe,
    Users,
    DollarSign,
    Mail,
    FileText,
    PenTool,
    Rocket,
    BarChart3,
    HelpCircle,
    Zap,
    Settings,
    Heart,
    CalendarDays,
    Plus,
    ChevronRight,
    ChevronLeft,
    ChevronDown,
    Menu,
    Bell,
    Command,
    LogOut,
    Building2,
    ChevronsUpDown,
    Check,
    Search,
    User,
    ArrowRight,
    CheckSquare,
    Compass,
    Megaphone,
    Send,
  }),
);

export function getIcon(
  name: string | LucideIcon,
): React.ComponentType<LucideProps> {
  if (isLucideIconComponent(name)) {
    return name;
  }

  return iconMap.get(name) ?? Settings;
}
