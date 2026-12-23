import type { NavItem } from "./navigation";
import type { Tile } from "./tiles";

export interface GrantedDestination {
  readonly navigation: Omit<NavItem, "icon"> & { readonly icon: string };
  readonly tile: Tile;
}
