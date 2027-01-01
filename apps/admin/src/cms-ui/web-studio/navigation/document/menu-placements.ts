import { useConfig } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";
import { formatAdminURL } from "payload/shared";
import { z } from "zod";

export const MENU_PLACEMENTS_QUERY_KEY = [
  "web-studio",
  "menu-placements",
] as const;

export const FROM_MENU = "fromMenu";

const place = z.object({
  group: z.string().nullable(),
  label: z.string(),
  home: z.boolean().optional(),
});

const menu = z.object({
  id: z.guid(),
  label: z.string(),
  purpose: z.enum(["primary", "footer"]),
  updatedAt: z.string(),
  draft: z.boolean().nullable(),
  draftUnchecked: z.boolean().optional(),
  live: z.boolean().nullable(),
  draftPlaces: z.array(place.extend({ id: z.string() })),
  livePlaces: z.array(place).nullable(),
});

export type MenuPlace = z.output<typeof place>;

export type MenuPosition = z.output<typeof menu>;

const placements = z.object({
  page: z.object({ id: z.guid(), title: z.string() }),
  menus: z.array(menu),
});

export function useMenuPlacements(
  siteId: string | null,
  pageId: string | null,
  menuId?: string,
) {
  const {
    config: {
      routes: { api },
    },
  } = useConfig();

  return useQuery({
    queryKey: [...MENU_PLACEMENTS_QUERY_KEY, api, siteId, pageId, menuId],
    enabled: Boolean(siteId && pageId),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: !menuId,
    queryFn: async ({ signal }) => {
      if (!siteId || !pageId) {
        throw new Error("Choose a page on this website.");
      }

      const params = new URLSearchParams({ siteId, pageId });

      if (menuId) {
        params.set("menuId", menuId);
      }

      const url = formatAdminURL({
        apiRoute: api,
        path: `/web-studio/menu-placements?${params}`,
      });

      const response = await fetch(url, {
        signal,
        cache: "no-store",
        credentials: "include",
      });

      if (!response.ok) {
        throw new Error("We couldn’t check the menus.");
      }

      const data = placements.parse(await response.json());

      if (data.page.id !== pageId || (menuId && data.menus[0]?.id !== menuId)) {
        throw new Error("We couldn’t find this page in this website’s menus.");
      }

      return data;
    },
  });
}
