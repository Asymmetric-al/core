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
  Database,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

export function isLucideIconComponent(
  name: string | LucideIcon,
): name is LucideIcon {
  if (name === null || name === undefined) {
    return false;
  }

  return typeof name !== "string";
}

const iconMap = new Map<string, LucideIcon>(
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
    Database,
  }),
);

export function getIcon(name: string | LucideIcon): LucideIcon {
  if (isLucideIconComponent(name)) {
    return name;
  }

  return iconMap.get(name) ?? Settings;
}
