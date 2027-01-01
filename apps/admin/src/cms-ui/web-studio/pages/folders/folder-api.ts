import { readJsonBody } from "@asym/lib/http/fetch-result";
import { formatAdminURL } from "payload/shared";
import { z } from "zod";

import {
  MAX_BULK_MOVE_ITEMS,
  MAX_FOLDER_DEPTH,
  normalizeFolderName,
} from "../../../../cms/folders/name-rules";

export const libraryFolderSchema = z.object({
  id: z.string(),
  name: z.string(),
  parentId: z.string().nullable(),
  revision: z.number(),
});

export type LibraryFolder = z.infer<typeof libraryFolderSchema>;

export const folderSiteSchema = z.object({
  id: z.string(),
  label: z.string(),
});

export type FolderSite = z.infer<typeof folderSiteSchema>;

export const foldersStateResponseSchema = z.object({
  generation: z.guid().nullable(),
  siteId: z.string().nullable(),
  sites: z.array(folderSiteSchema).default([]),
  folders: z.array(libraryFolderSchema).default([]),
  placements: z.record(z.string(), z.string().nullable()).default({}),
});

export type FoldersStateResponse = z.infer<typeof foldersStateResponseSchema>;

export const removeCollisionSchema = z.object({
  childFolderId: z.string(),
  childName: z.string(),
  existingFolderId: z.string(),
  existingName: z.string(),
});

export type RemoveCollision = z.infer<typeof removeCollisionSchema>;

export const removePreviewResponseSchema = z.object({
  action: z.literal("previewRemove"),
  generation: z.guid(),
  siteId: z.string(),
  folder: libraryFolderSchema,
  destination: z.object({
    id: z.string().nullable(),
    name: z.string().nullable(),
  }),
  itemCount: z.number(),
  childFolderCount: z.number(),
  collisions: z.array(removeCollisionSchema),
  canRemove: z.boolean(),
  consequenceDigest: z.string(),
});

export type RemovePreviewResponse = z.infer<typeof removePreviewResponseSchema>;

const commandErrorBodySchema = z.object({
  code: z.string().optional(),
  reload: z.boolean().optional(),
  error: z.string().optional(),
  collisions: z.array(removeCollisionSchema).optional(),
  itemCount: z.number().optional(),
  childFolderCount: z.number().optional(),
  consequenceDigest: z.string().optional(),
  revision: z.number().optional(),
});

export type FolderCommandFailure = {
  ok: false;
  status: number;
  code: string;
  error: string;
  collisions: RemoveCollision[];
  retryable: boolean;
  permissionLost: boolean;
  stale: boolean;
  reload?: boolean;
};

export type FolderTreeNode = LibraryFolder & {
  depth: number;
  subtreeHeight: number;
  ancestorIds: string[];
  pathSegments: string[];
  pathLabel: string;
  hasDuplicateName: boolean;
  children: FolderTreeNode[];
};

export type FolderCommandPayload =
  | {
      action: "create";
      siteId: string;
      requestKey: string;
      expectedGeneration: string | null;
      name: string;
      parentId: string | null;
    }
  | {
      action: "rename";
      siteId: string;
      requestKey: string;
      expectedGeneration: string | null;
      folderId: string;
      name: string;
      expectedRevision: number;
    }
  | {
      action: "moveFolder";
      siteId: string;
      requestKey: string;
      expectedGeneration: string | null;
      folderId: string;
      targetParentId: string | null;
      expectedRevision: number;
    }
  | {
      action: "moveItems";
      siteId: string;
      requestKey: string;
      expectedGeneration: string | null;
      targetFolderId: string | null;
      items: { pageId: string; expectedFolderId: string | null }[];
    }
  | {
      action: "previewRemove";
      siteId: string;
      folderId: string;
    }
  | {
      action: "remove";
      siteId: string;
      requestKey: string;
      expectedGeneration: string | null;
      folderId: string;
      expectedRevision: number;
      expectedConsequenceDigest: string;
    };

export function createRequestKey(): string {
  return (
    globalThis.crypto?.randomUUID?.() ?? "00000000-0000-4000-8000-000000000000"
  );
}

function buildFoldersEndpointUrl(apiRoute: string, params?: URLSearchParams) {
  const base = formatAdminURL({
    apiRoute,
    path: "/web-studio/folders",
  });

  const query = params?.toString();

  return query ? `${base}?${query}` : base;
}

export type FolderTree = {
  roots: FolderTreeNode[];
  byId: Map<string, FolderTreeNode>;
  flat: FolderTreeNode[];
};

export function buildFolderTree(folders: readonly LibraryFolder[]): FolderTree {
  const rawById = new Map(folders.map((folder) => [folder.id, folder]));
  const nameCounts = new Map<string, number>();

  for (const folder of folders) {
    const key = normalizeFolderName(folder.name);
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  const childrenMap = new Map<string | null, LibraryFolder[]>();

  for (const folder of folders) {
    const parentKey =
      folder.parentId !== null && rawById.has(folder.parentId)
        ? folder.parentId
        : null;

    const siblings = childrenMap.get(parentKey) ?? [];
    siblings.push(folder);
    childrenMap.set(parentKey, siblings);
  }

  for (const siblings of childrenMap.values()) {
    siblings.sort((left, right) =>
      left.name.localeCompare(right.name, undefined, { sensitivity: "base" }),
    );
  }

  const byId = new Map<string, FolderTreeNode>();
  const flat: FolderTreeNode[] = [];

  function buildLevel(
    parentId: string | null,
    depth: number,
    ancestorIds: string[],
    ancestorNames: string[],
    seen: Set<string>,
  ): FolderTreeNode[] {
    const siblings = childrenMap.get(parentId) ?? [];
    const built: FolderTreeNode[] = [];

    for (const folder of siblings) {
      if (seen.has(folder.id)) {
        continue;
      }

      const nextSeen = new Set(seen);
      nextSeen.add(folder.id);

      const pathSegments = [...ancestorNames, folder.name];

      const node: FolderTreeNode = {
        ...folder,
        depth,
        subtreeHeight: 1,
        ancestorIds: [...ancestorIds],
        pathSegments,
        pathLabel: pathSegments.join(" / "),
        hasDuplicateName:
          (nameCounts.get(normalizeFolderName(folder.name)) ?? 0) > 1,
        children: [],
      };

      byId.set(folder.id, node);
      flat.push(node);

      const childNodes = buildLevel(
        folder.id,
        depth + 1,
        [...ancestorIds, folder.id],
        pathSegments,
        nextSeen,
      );

      node.children = childNodes;

      let deepestChild = 0;

      for (const child of childNodes) {
        if (child.subtreeHeight > deepestChild) {
          deepestChild = child.subtreeHeight;
        }
      }

      node.subtreeHeight = 1 + deepestChild;
      built.push(node);
    }

    return built;
  }

  const roots = buildLevel(null, 1, [], [], new Set());

  return { roots, byId, flat };
}

export type FilteredFolderTree = {
  nodes: FolderTreeNode[];
  matchedIds: Set<string>;
};

export function filterFolderNodes(
  roots: readonly FolderTreeNode[],
  rawQuery: string,
): FilteredFolderTree {
  const normalized = normalizeFolderName(rawQuery);

  if (normalized.length === 0) {
    return { nodes: [...roots], matchedIds: new Set() };
  }

  const matchedIds = new Set<string>();

  function visit(list: readonly FolderTreeNode[]): FolderTreeNode[] {
    const kept: FolderTreeNode[] = [];

    for (const node of list) {
      const childMatches = visit(node.children);

      const selfMatches =
        normalizeFolderName(node.name).includes(normalized) ||
        normalizeFolderName(node.pathLabel).includes(normalized);

      if (selfMatches) {
        matchedIds.add(node.id);
      }

      if (selfMatches || childMatches.length > 0) {
        kept.push({ ...node, children: childMatches });
      }
    }

    return kept;
  }

  return { nodes: visit(roots), matchedIds };
}

export function eligibleParentOptions(
  flat: readonly FolderTreeNode[],
  movingFolder?: FolderTreeNode | null,
): FolderTreeNode[] {
  const movingHeight = movingFolder ? movingFolder.subtreeHeight : 1;

  return flat.filter((candidate) => {
    if (
      movingFolder &&
      (candidate.id === movingFolder.id ||
        candidate.ancestorIds.includes(movingFolder.id))
    ) {
      return false;
    }

    return candidate.depth + movingHeight <= MAX_FOLDER_DEPTH;
  });
}

const REFUSALS = new Map([
  [
    401,
    {
      code: "session_ended",
      error: "Your session has ended. Sign in again to continue.",
    },
  ],
  [
    403,
    {
      code: "permission_lost",
      error: "You no longer have permission to organize folders.",
    },
  ],
]);

function failed(
  failure: Pick<FolderCommandFailure, "code" | "error" | "status"> &
    Partial<FolderCommandFailure>,
): FolderCommandFailure {
  return {
    ok: false,
    collisions: [],
    retryable: failure.status === 0 || failure.status >= 500,
    permissionLost: false,
    stale: false,
    ...failure,
  };
}

function refusedAs(
  { status, body }: Awaited<ReturnType<typeof readJsonBody>>,
  fallback: { code: string; error: string },
): FolderCommandFailure {
  const known = REFUSALS.get(status);

  if (known) {
    return failed({
      ...known,
      status,
      retryable: status === 401,
      permissionLost: status === 403,
    });
  }

  const answer = commandErrorBodySchema.safeParse(body).data;
  const code = answer?.code ?? fallback.code;

  const reload =
    status === 409 && code === "stale_state" && answer?.reload === true;

  return failed({
    status,
    code,
    error: answer?.error ?? fallback.error,
    collisions: answer?.collisions ?? [],
    reload,
    stale:
      status === 404 ||
      (code === "stale_state" && !reload) ||
      code === "consequence_changed",
  });
}

const unavailable = {
  code: "unavailable",
  error: "Folders are unavailable right now.",
};

async function requestFoldersState({
  apiRoute,
  siteId,
  pageIds,
  signal,
}: {
  apiRoute: string;
  siteId?: string | null;
  pageIds: readonly string[];
  signal?: AbortSignal;
}): Promise<{ ok: true; data: FoldersStateResponse } | FolderCommandFailure> {
  const params = new URLSearchParams();

  if (siteId) {
    params.set("siteId", siteId);
  }

  if (pageIds.length > 0) {
    params.set("pageIds", pageIds.join(","));
  }

  const response = await fetch(buildFoldersEndpointUrl(apiRoute, params), {
    method: "GET",
    credentials: "include",
    cache: "no-store",
    signal,
  }).catch(() => null);

  if (!response) {
    return failed({ ...unavailable, status: 0 });
  }

  const answer = await readJsonBody(response);

  if (!answer.ok) {
    return refusedAs(answer, unavailable);
  }

  const parsed = foldersStateResponseSchema.safeParse(answer.body);

  return parsed.success
    ? { ok: true, data: parsed.data }
    : failed({ ...unavailable, status: 500 });
}

export async function fetchFoldersState({
  pageIds = [],
  ...request
}: {
  apiRoute: string;
  siteId?: string | null;
  pageIds?: readonly string[];
  signal?: AbortSignal;
}): Promise<{ ok: true; data: FoldersStateResponse } | FolderCommandFailure> {
  if (!Number.isSafeInteger(MAX_BULK_MOVE_ITEMS) || MAX_BULK_MOVE_ITEMS < 1) {
    return failed({ ...unavailable, status: 500 });
  }

  const parts = Math.max(1, Math.ceil(pageIds.length / MAX_BULK_MOVE_ITEMS));

  const answers = await Promise.all(
    Array.from({ length: parts }, (_, part) =>
      requestFoldersState({
        ...request,
        pageIds: pageIds.slice(
          part * MAX_BULK_MOVE_ITEMS,
          (part + 1) * MAX_BULK_MOVE_ITEMS,
        ),
      }),
    ),
  );

  const failure = answers.find((answer) => !answer.ok);
  const states = answers.flatMap((answer) => (answer.ok ? [answer.data] : []));
  const [first] = states;

  if (failure || !first) {
    return failure ?? failed({ ...unavailable, status: 500 });
  }

  if (
    states.some(
      (state) =>
        state.siteId !== first.siteId || state.generation !== first.generation,
    )
  ) {
    return failed({
      code: "stale_state",
      status: 409,
      stale: true,
      error:
        "Folders changed while the list was loading. Refresh and check your choices.",
    });
  }

  return {
    ok: true,
    data: {
      ...first,
      placements: Object.fromEntries(
        states.flatMap(({ placements }) => Object.entries(placements)),
      ),
    },
  };
}

const moveReceipt = z.object({
  action: z.literal("moveItems"),
  pageIds: z.array(z.string()),
});

export async function postFolderCommand({
  apiRoute,
  payload,
  signal,
}: {
  apiRoute: string;
  payload: FolderCommandPayload;
  signal?: AbortSignal;
}): Promise<
  | { ok: true; body: z.infer<typeof z.json>; movedPageIds?: string[] }
  | FolderCommandFailure
> {
  const response = await fetch(buildFoldersEndpointUrl(apiRoute), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  }).catch(() => null);

  if (!response) {
    return failed({
      status: 0,
      code: "unavailable",
      error: "Couldn’t reach Web Studio. Check your connection and try again.",
    });
  }

  const answer = await readJsonBody(response);

  if (!answer.ok) {
    return refusedAs(answer, {
      code: "request_failed",
      error:
        answer.status >= 500
          ? "Folders are unavailable right now. Try again."
          : "Couldn’t update folders.",
    });
  }

  const body = z.json().safeParse(answer.body).data ?? null;

  if (payload.action === "moveItems") {
    const receipt = moveReceipt.safeParse(body);
    const sent = new Set(payload.items.map(({ pageId }) => pageId));

    if (!receipt.success || !receipt.data.pageIds.every((id) => sent.has(id))) {
      return failed({
        status: 500,
        code: "unavailable",
        error:
          "Couldn’t confirm which pages moved. Choose Move to check again.",
      });
    }

    return { ok: true, body, movedPageIds: receipt.data.pageIds };
  }

  return { ok: true, body };
}

export async function fetchRemovalPreview({
  apiRoute,
  siteId,
  folderId,
  signal,
}: {
  apiRoute: string;
  siteId: string;
  folderId: string;
  signal?: AbortSignal;
}): Promise<
  { ok: true; preview: RemovePreviewResponse } | FolderCommandFailure
> {
  const answer = await postFolderCommand({
    apiRoute,
    payload: { action: "previewRemove", siteId, folderId },
    signal,
  });

  if (!answer.ok) {
    return answer;
  }

  const parsed = removePreviewResponseSchema.safeParse(answer.body);

  return parsed.success
    ? { ok: true, preview: parsed.data }
    : failed({
        status: 500,
        code: "unavailable",
        error: "Couldn’t inspect this folder right now. Try again.",
      });
}
