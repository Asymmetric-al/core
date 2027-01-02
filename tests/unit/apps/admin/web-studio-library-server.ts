import { z } from "zod";

import { validateFolderName } from "../../../../apps/admin/src/cms/folders/name-rules";
import {
  buildRemovalPlan,
  canPlaceFolderUnder,
  findSiblingCollision,
} from "../../../../apps/admin/src/cms/folders/rules";

type FolderRow = {
  id: string;
  name: string;
  parentId: string | null;
  revision: number;
  site: string;
};

export type LibraryPage = {
  id: string;
  title: string;
  slug: string;
  parentPage?: string;
  family: string;
  site: string;
  folder: string | null;
};

const target = { siteId: z.string(), folderId: z.string() };

const keyed = {
  siteId: z.string(),
  requestKey: z.string(),
  expectedGeneration: z.guid(),
};

const commandSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    ...keyed,
    name: z.string(),
    parentId: z.string().nullable(),
  }),
  z.object({
    action: z.literal("rename"),
    ...keyed,
    ...target,
    name: z.string(),
    expectedRevision: z.number(),
  }),
  z.object({
    action: z.literal("moveFolder"),
    ...keyed,
    ...target,
    targetParentId: z.string().nullable(),
    expectedRevision: z.number(),
  }),
  z.object({
    action: z.literal("moveItems"),
    ...keyed,
    targetFolderId: z.string().nullable(),
    items: z.array(
      z.object({
        pageId: z.string(),
        expectedFolderId: z.string().nullable(),
      }),
    ),
  }),
  z.object({ action: z.literal("previewRemove"), ...target }),
  z.object({
    action: z.literal("remove"),
    ...keyed,
    ...target,
    expectedRevision: z.number(),
    expectedConsequenceDigest: z.string(),
  }),
]);

type Command = z.infer<typeof commandSchema>;

type CommandOf<A extends Command["action"]> = Extract<Command, { action: A }>;

type Answer = { status: number; body: object };

const refuse = (status: number, code: string, error: string): Answer => ({
  status,
  body: { code, error },
});

const FOLDER_GONE = refuse(
  404,
  "not_found",
  "That folder isn’t available on this website.",
);

const isOrdinary = ({ family }: LibraryPage) =>
  family === "standard" || family === "article";

export type LibraryRequest = {
  siteId: string | null;
  pageIds: string[];
  command: Command | null;
};

type Interceptor = (
  request: LibraryRequest,
  answer: () => Response,
) => Promise<Response> | Response;

type Control = { intercept: Interceptor | null };

export const lostAnswer = (): never => {
  throw new TypeError("Failed to fetch");
};

export function createLibraryServer(start: {
  sites: { id: string; label: string }[];
  folders?: { id: string; name: string; parentId: string | null }[];
  pages: LibraryPage[];
}) {
  const home = start.sites[0]?.id ?? "";

  const folders: FolderRow[] = (start.folders ?? []).map((folder) => ({
    ...folder,
    revision: 1,
    site: home,
  }));

  const pages = start.pages.map((page) => ({ ...page }));
  const receipts = new Map<string, Answer>();
  let generation = crypto.randomUUID();
  const requests: LibraryRequest[] = [];
  const control: Control = { intercept: null };

  const rulesOf = (site: string) =>
    folders.flatMap((folder) => {
      const check = validateFolderName(folder.name);

      return folder.site === site && check.ok
        ? [{ ...folder, normalizedName: check.normalizedName }]
        : [];
    });

  const planOf = (siteId: string, folderId: string) =>
    buildRemovalPlan({
      siteId,
      folderId,
      folders: rulesOf(siteId),
      directPageIds: pages.flatMap((page) =>
        page.folder === folderId ? [page.id] : [],
      ),
    });

  const changed = (action: string, folder: FolderRow): Answer => ({
    status: action === "create" ? 201 : 200,
    body: { action, folder: { ...folder, siteId: folder.site } },
  });

  const nameTaken = (
    site: string,
    parentId: string | null,
    name: string,
    exceptId?: string,
  ) => {
    const check = validateFolderName(name);

    if (!check.ok) {
      return refuse(400, "invalid_name", check.error);
    }

    const taken = findSiblingCollision(
      rulesOf(site),
      parentId,
      check.normalizedName,
      exceptId,
    );

    return taken
      ? refuse(
          409,
          "duplicate_name",
          `A folder named “${taken.name}” already exists here. Choose another name.`,
        )
      : null;
  };

  function create({ siteId, name, parentId }: CommandOf<"create">): Answer {
    if (!canPlaceFolderUnder(null, parentId, rulesOf(siteId)).ok) {
      return FOLDER_GONE;
    }

    const refusal = nameTaken(siteId, parentId, name);

    if (refusal) {
      return refusal;
    }

    const folder = {
      id: `ffffffff-ffff-4fff-8fff-${String(folders.length + 1).padStart(12, "0")}`,
      name,
      parentId,
      revision: 1,
      site: siteId,
    };

    folders.push(folder);

    return changed("create", folder);
  }

  function moveItems(command: CommandOf<"moveItems">): Answer {
    const { siteId, targetFolderId, items } = command;

    if (!canPlaceFolderUnder(null, targetFolderId, rulesOf(siteId)).ok) {
      return FOLDER_GONE;
    }

    const found = items.flatMap(({ pageId }) =>
      pages.filter(
        (page) =>
          page.id === pageId && page.site === siteId && isOrdinary(page),
      ),
    );

    if (found.length !== items.length) {
      return refuse(
        404,
        "not_found",
        "One or more selected items aren’t available on this website.",
      );
    }

    if (
      items.some(
        (item, index) => found[index]?.folder !== item.expectedFolderId,
      )
    ) {
      return refuse(
        409,
        "stale_state",
        "One or more selected items moved before this change ran. Refresh and try again.",
      );
    }

    for (const page of found) {
      page.folder = targetFolderId;
    }

    return {
      status: 200,
      body: {
        action: "moveItems",
        siteId,
        targetFolderId,
        movedCount: found.length,
        pageIds: found.map(({ id }) => id),
      },
    };
  }

  function remove(command: CommandOf<"remove">, folder: FolderRow): Answer {
    const plan = planOf(command.siteId, folder.id);

    if (plan?.consequenceDigest !== command.expectedConsequenceDigest) {
      return refuse(
        409,
        "consequence_changed",
        "This folder’s contents changed since you opened this dialog. Review the updated summary before removing it.",
      );
    }

    for (const page of pages) {
      page.folder = page.folder === folder.id ? folder.parentId : page.folder;
    }

    for (const child of folders) {
      if (child.parentId === folder.id) {
        child.parentId = folder.parentId;
        child.revision += 1;
      }
    }

    folders.splice(folders.indexOf(folder), 1);

    return { status: 200, body: { action: "remove", folderId: folder.id } };
  }

  function changeFolder(
    command: CommandOf<"moveFolder"> | CommandOf<"rename">,
    folder: FolderRow,
  ): Answer {
    if (folder.revision !== command.expectedRevision) {
      return refuse(
        409,
        "stale_state",
        "This folder changed since you opened it. Refresh to see the latest version.",
      );
    }

    if (command.action === "rename") {
      const refusal = nameTaken(
        folder.site,
        folder.parentId,
        command.name,
        folder.id,
      );

      if (refusal) {
        return refusal;
      }

      folder.name = command.name;
    } else {
      const { targetParentId } = command;

      if (
        !canPlaceFolderUnder(folder.id, targetParentId, rulesOf(folder.site)).ok
      ) {
        return FOLDER_GONE;
      }

      folder.parentId = targetParentId;
    }

    folder.revision += 1;

    return changed(command.action, folder);
  }

  function change(
    command: Exclude<Command, CommandOf<"previewRemove">>,
  ): Answer {
    if (command.action === "create") {
      return create(command);
    }

    if (command.action === "moveItems") {
      return moveItems(command);
    }

    const folder = folders.find(
      ({ id, site }) => id === command.folderId && site === command.siteId,
    );

    if (!folder) {
      return FOLDER_GONE;
    }

    return command.action === "remove"
      ? remove(command, folder)
      : changeFolder(command, folder);
  }

  function run(command: Command): Answer {
    if (command.action === "previewRemove") {
      const plan = planOf(command.siteId, command.folderId);

      return plan
        ? {
            status: 200,
            body: { action: "previewRemove", generation, ...plan },
          }
        : FOLDER_GONE;
    }

    const earlier = receipts.get(command.requestKey);

    if (earlier) {
      return earlier;
    }

    const answer = change(command);

    if (answer.status < 300) {
      receipts.set(command.requestKey, answer);
      generation = crypto.randomUUID();
    }

    return answer;
  }

  function read({ siteId, pageIds }: LibraryRequest): Answer {
    const site = siteId ?? home;

    if (!start.sites.some(({ id }) => id === site)) {
      return refuse(404, "not_found", "That website isn’t available.");
    }

    const asked = new Set(pageIds.slice(0, 100));

    return {
      status: 200,
      body: {
        siteId: site,
        generation,
        folders: folders.filter((folder) => folder.site === site),
        placements: Object.fromEntries(
          pages.flatMap((page) =>
            asked.has(page.id) && page.site === site && isOrdinary(page)
              ? [[page.id, page.folder]]
              : [],
          ),
        ),
      },
    };
  }

  async function respond(url: URL, init?: RequestInit): Promise<Response> {
    const sent = z.string().safeParse(init?.body);

    const command = sent.success
      ? commandSchema.parse(JSON.parse(sent.data))
      : null;

    const request: LibraryRequest = {
      siteId: url.searchParams.get("siteId"),
      pageIds: url.searchParams.get("pageIds")?.split(",") ?? [],
      command,
    };

    requests.push(request);

    const answer = () => {
      const { status, body } = command ? run(command) : read(request);

      return Response.json(body, { status });
    };

    return control.intercept
      ? await control.intercept(request, answer)
      : answer();
  }

  const commands = () =>
    requests.flatMap(({ command }) => (command ? [command] : []));

  return {
    control,
    folders,
    pages,
    requests,
    sites: start.sites,
    commands,
    generation: () => generation,
    respond,
  };
}

export type LibraryServer = ReturnType<typeof createLibraryServer>;
