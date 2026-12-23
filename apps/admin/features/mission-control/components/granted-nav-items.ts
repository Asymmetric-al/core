"use client";

import type { NavItem } from "@asym/config/navigation";
import { useMC } from "@asym/lib/mission-control/context";

import { getIcon } from "./icon-map";

export function useGrantedNavItems(): NavItem[] {
  const { granted } = useMC();

  return granted.map(({ navigation }) => ({
    ...navigation,
    icon: getIcon(navigation.icon),
  }));
}
