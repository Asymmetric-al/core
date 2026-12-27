import { z } from "zod";

import type { DashboardDocument } from "../../../../apps/admin/src/cms-ui/web-studio/dashboard/dashboard-documents";

const pinnedPreference = z.looseObject({
  value: z.looseObject({
    items: z.array(
      z.looseObject({
        id: z.union([z.string(), z.number()]),
        collectionSlug: z.string(),
      }),
    ),
  }),
});

export function readPinnedPost(init: RequestInit) {
  return pinnedPreference.parse(JSON.parse(z.string().parse(init.body)));
}

export function holdDocumentUpdate() {
  let finish: () => void;

  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });

  return { promise, resolve: () => finish() };
}

export const PINNED: [DashboardDocument, DashboardDocument] = [
  {
    id: 7,
    collectionSlug: "pages",
    title: "Year-End Giving",
    href: "/web-studio/collections/pages/7",
    typeLabel: "Pages",
    dateLabel: "2 hours ago",
    dateTime: "2026-11-07T21:06:00.000Z",
    isChanged: true,
    isDraft: false,
    statusLabel: "Changed",
  },
  {
    id: 3,
    collectionSlug: "navigation",
    title: "Grace Okafor - Give",
    href: "/web-studio/collections/navigation/3",
    typeLabel: "Navigations",
    statusLabel: "Published",
  },
];

export const VIEWED: DashboardDocument[] = [
  {
    id: "m1",
    collectionSlug: "media",
    title: "Clinic photo",
    href: "/web-studio/collections/media/m1",
    typeLabel: "Media",
    dateLabel: "5 minutes ago",
    dateTime: "2026-11-07T22:56:00.000Z",
  },
];

export const DOCUMENT_PAGES = {
  pinned: { items: PINNED, page: 1, totalDocs: PINNED.length },
  recents: { items: VIEWED, page: 1, totalDocs: VIEWED.length },
};
