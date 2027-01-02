import { act, fireEvent, screen, within } from "@testing-library/react";
import { vi } from "vitest";

import { runDetached } from "../../../../apps/admin/lib/detached";
import { EDITING_PATH } from "../../../../apps/admin/src/cms/editor-calls";
import { startEditingServer } from "./web-studio-editing-server";
import {
  asksBeforeUnload,
  connectStudio,
  DOC,
  formStateServer,
  openStudioEditor,
  OPENED,
  PageLink,
  pass,
  payloadForm,
  PERSON,
  router,
  saved,
  SITE,
} from "./web-studio-payload-editor";
import {
  answerOpenEditor,
  realConfig,
  realFields,
  richText,
} from "./web-studio-real-fields";

import type {
  EditedCollection,
  EditingServer,
  Values,
} from "./web-studio-editing-server";

const NOW = "2026-12-02T08:00:05.000Z";
const REFRESH_MS = 300;
export const LOCK_MS = 300_000;

export const ME = { id: PERSON, email: "editor@example.org" };

export const RIVER = {
  id: "00000000-0000-4000-8000-0000000000c2",
  email: "river@example.org",
};

export const SAM = {
  id: "00000000-0000-4000-8000-0000000000c3",
  email: "sam@example.org",
};

export const OTHER = "22222222-2222-4222-8222-222222222222";

export const KINDS = ["pages", "navigation", "media", "forms"] as const;
export const KEPT_IN_TURNS = ["pages", "navigation"] as const;

export const KIND: Record<EditedCollection, { name: string; text: string }> = {
  forms: { name: "form", text: "title" },
  media: { name: "image", text: "alt" },
  navigation: { name: "menu", text: "label" },
  pages: { name: "page", text: "title" },
};

export const DOCUMENTS: Record<EditedCollection, Values> = {
  forms: { title: "The title", site: SITE },
  media: { alt: "The alt", credit: "The credit", site: SITE },
  navigation: {
    items: [{ id: "link-1", kind: "link", label: "Home", sitePath: "/" }],
    label: "The label",
    purpose: "primary",
    site: SITE,
  },
  pages: {
    content: richText("The body"),
    family: "standard",
    layout: [{ id: "hero-1", blockType: "hero", headline: "The hero" }],
    site: SITE,
    slug: "about",
    title: "The title",
  },
};

type Connected = {
  editing: EditingServer;
  network: ReturnType<typeof connectStudio>;
};

let connected: Connected | null = null;

function server(): EditingServer {
  if (!connected) {
    throw new Error("Connect the studio first");
  }

  return connected.editing;
}

export function connectEditing(): Connected {
  const network = connectStudio();
  vi.setSystemTime(NOW);
  const editing = startEditingServer(ME);
  network.otherwise = async (request) =>
    (await editing.answer(request)) ?? (await saved(request));
  formStateServer.answer = answerOpenEditor(editing.hasNewer);
  formStateServer.config = realConfig;
  formStateServer.editing = editing;
  formStateServer.load = async (collection, id) => {
    const { updatedAt, values } = editing.read(collection, id);

    return {
      fields: await realFields(collection, id, values),
      otherEditor: editing.knownWhenOpened(collection, id),
      pageData: { updatedAt, values },
    };
  };

  connected = { editing, network };

  return connected;
}

type Opening = {
  before?: () => void;
  canSave?: boolean;
  inside?: { collection: EditedCollection; id?: string };
  values?: Values;
};

export async function openDocument(
  collection: EditedCollection = "pages",
  { before, canSave, inside, values }: Opening = {},
) {
  const load = async () => {
    const { fields, otherEditor, pageData } =
      (await formStateServer.load?.(collection, DOC)) ?? {};

    const link = fields?.[collection === "pages" ? "summary" : "credit"];

    if (inside && link) {
      link.customComponents = {
        Field: <PageLink {...inside} name="Open the other one" />,
      };
    }

    return { fields, otherEditor, pageData };
  };

  server().store(
    collection,
    DOC,
    { ...DOCUMENTS[collection], ...values },
    OPENED,
  );
  before?.();

  const editor = await openStudioEditor({
    ...(await load()),
    canSave,
    collection,
  });

  let asked = 0;

  const refresh = async (order: number) => {
    const next = await load();
    await new Promise((resolve) => {
      setTimeout(resolve, REFRESH_MS);
    });

    if (order === asked && editor.container.isConnected) {
      editor.arrives(next);
    }
  };

  router.refresh.mockImplementation(() => {
    asked += 1;
    runDetached(refresh(asked));
  });

  return { ...editor, load };
}

export async function openInside(
  below: EditedCollection,
  above: EditedCollection,
  before?: () => void,
  isNew = false,
) {
  server().store(above, OTHER, DOCUMENTS[above], OPENED);
  await openDocument(below, {
    before,
    inside: { collection: above, id: isNew ? undefined : OTHER },
  });
  fireEvent.click(
    screen.getByRole("button", { hidden: true, name: "Open the other one" }),
  );
  await pass(1500);
  const drawer = document.querySelector<HTMLElement>(".doc-drawer");

  if (!drawer) {
    throw new Error("No document opened above the other one");
  }

  return drawer;
}

export function fieldIn(root: ParentNode, name: string) {
  const input = root.querySelector<HTMLInputElement>(`input[name="${name}"]`);

  if (!input) {
    throw new Error(`No ${name} field here`);
  }

  return input;
}

const NOTICE =
  /is editing this|editing this .* in another tab|^Nobody else|^This \w+ is no longer here/;

export const notices = () =>
  screen.queryAllByRole("group", { hidden: true, name: NOTICE });

export const noticeText = () => notices()[0]?.textContent;

export function button(
  name: string,
  place: HTMLElement | undefined = notices()[0],
) {
  if (!place) {
    throw new Error("No notice says who is editing");
  }

  return within(place).getByRole("button", { hidden: true, name });
}

export async function press(control: Element) {
  if (control instanceof HTMLElement) {
    control.focus();
  }

  fireEvent.click(control);
  await pass(50);
}

export const clockTime = (time: number) =>
  new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
  }).format(time);

export const sentence = (collection: EditedCollection, time = Date.now()) =>
  `river@example.org is editing this ${KIND[collection].name}. Last activity: ${clockTime(time)}. You can read it here. If you take over, they can no longer save.`;

export const spoken = (collection: EditedCollection) =>
  `river@example.org is editing this ${KIND[collection].name}. You can read it here. If you take over, they can no longer save.`;

export const KEPT = "Your unsaved changes are still here, in this tab only.";

export const sent = (method: string, path: string) =>
  server().requests.filter(
    (request) => request.method === method && request.url.includes(path),
  );

export const saves = (collection: EditedCollection) =>
  sent("PATCH", `/api/${collection}/${DOC}`);

export const looks = () => sent("GET", EDITING_PATH);
export const takeovers = () => sent("POST", EDITING_PATH);

export const river = (collection: EditedCollection, id = DOC) =>
  server().somebody(RIVER, collection, id, "river-tab");

export function comeBackToTab() {
  act(() => {
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  });
}

export function changeLate(path: string, value: string) {
  act(() => {
    payloadForm().dispatchFields({ type: "UPDATE", path, value });
    payloadForm().setModified(true);
  });
}

export const saveButton = () =>
  screen.getByRole("button", { hidden: true, name: "Save" });

export async function save(collection: EditedCollection) {
  if (collection !== "pages") {
    fireEvent.click(saveButton());
  }

  await pass(4000);
}

export function watchReload() {
  const reload = vi.fn<() => boolean>(() => asksBeforeUnload());
  vi.stubGlobal(
    "location",
    Object.assign(new URL(window.location.href), { reload }),
  );

  return reload;
}
