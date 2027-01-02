import { z } from "zod";

import {
  EDITING_PATH,
  editingAnswer,
  EDITOR_CALL_HEADER,
  EDITOR_LEFT_HEADER,
  LOCK_GENERATION_HEADER,
} from "../../../../apps/admin/src/cms/editor-calls";
import { WEB_STUDIO_SAVE_KEY_HEADER } from "../../../../apps/admin/src/cms/save-key";
import {
  DOCUMENT_NAMES,
  EDITING_MOVED_CODE,
  heldByAnother,
  isSaveCheckedCollection,
  STALE_DOCUMENT_CODE,
  WEB_STUDIO_LOADED_AT_HEADER,
} from "../../../../apps/admin/src/cms/stale-document";

import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";
import type { Editing } from "../../../../apps/admin/src/cms/editor-calls";

export type EditedCollection = "forms" | "media" | "navigation" | "pages";

export type Person = { readonly id: string; readonly email: string };

export type Values = JsonBodyObject;

export type EditorRequest = {
  readonly body: Values;
  readonly headers: Headers;
  readonly method: string;
  readonly url: string;
};

type Serve = () => Response;

type Meeting = (serve: Serve) => Promise<Response> | Response;

type StoredDocument = { readonly savedAt: number; readonly values: Values };

type LockRow = {
  readonly id: string;
  readonly holder: Person;
  readonly key: string;
  readonly updatedAt: number;
};

type Lease = {
  readonly actor: Person;
  readonly generation: number;
  readonly lock: string;
  readonly session: string;
  readonly until: number;
};

type Session = { readonly person: Person; readonly session: string };

type SaveRequest = {
  readonly autosave?: boolean;
  readonly generation: string | null;
  readonly loadedAt: string | null;
  readonly saveKey?: string | null;
  readonly values: Values;
};

export const LOCKS_PATH = "/payload-locked-documents";

const LOCK_MS = 300_000;
const THIS_TAB = "this-tab";

const takeoverRequest = editingAnswer
  .pick({ generation: true, holder: true, savedAt: true })
  .extend({ collection: z.string(), id: z.string() });

const keyOf = (collection: string, id: string) => `${collection}/${id}`;

const keepsSessions = (key: string) => /^(?:navigation|pages)\//.test(key);

const instant = (time: number) => new Date(time).toISOString();

const refused = (status: number, name: string, data?: Values) =>
  Response.json({ errors: [{ data, message: name, name }] }, { status });

const unavailable = () =>
  Response.json({ error: "This document is unavailable." }, { status: 404 });

function noLongerHere(key: string): Response {
  const [collection] = key.split("/");

  const message = isSaveCheckedCollection(collection)
    ? `This ${DOCUMENT_NAMES[collection]} is no longer here.`
    : "Not Found";

  return Response.json({ errors: [{ message }] }, { status: 404 });
}

function askedFor(url: URL, field: string): string | null {
  const name = [...url.searchParams.keys()].find((key) =>
    key.endsWith(`[${field}][equals]`),
  );

  return name ? url.searchParams.get(name) : null;
}

export function startEditingServer(me: Person) {
  const documents = new Map<string, StoredDocument>();
  const removed = new Set<string>();
  const rows = new Map<string, LockRow>();
  const leases = new Map<string, Lease>();
  const receipts = new Map<string, number>();
  const requests: EditorRequest[] = [];
  const meetings: { method: string; path: string; answer: Meeting }[] = [];
  const clock = { ahead: 0 };

  const now = () => Date.now() + clock.ahead;
  const isActive = (row: LockRow) => row.updatedAt > now() - LOCK_MS;

  const rowsOf = (key: string) =>
    [...rows.values()]
      .filter((row) => row.key === key)
      .sort((first, second) => second.updatedAt - first.updatedAt);

  const activeRow = (key: string) => rowsOf(key).find(isActive);

  const liveLease = (key: string) => {
    const lease = leases.get(key);

    return lease && lease.until > now() ? lease : undefined;
  };

  function document(key: string): StoredDocument {
    const stored = documents.get(key);

    if (!stored) {
      throw new Error(`The server has no ${key}`);
    }

    return stored;
  }

  function addRow(key: string, holder: Person, updatedAt: number, id?: string) {
    const row = { id: id ?? crypto.randomUUID(), holder, key, updatedAt };
    rows.set(row.id, row);

    return row;
  }

  function startCheck(
    key: string,
    { person, session }: Session,
    renews = true,
  ) {
    const readable = new Set(rows.keys());

    return () => {
      const active = rowsOf(key).find(
        (row) => readable.has(row.id) && isActive(row),
      );

      if (active && renews && active.holder.id === person.id) {
        rows.set(active.id, { ...active, updatedAt: now() });
      }

      if (!active) {
        for (const row of rows.values()) {
          if (row.key.split("/")[0] === key.split("/")[0] && !isActive(row)) {
            rows.delete(row.id);
          }
        }

        addRow(key, person, now());
      }

      const own = rowsOf(key).find(({ holder }) => holder.id === person.id);

      if (own && keepsSessions(key)) {
        const lease = liveLease(key);
        const until = now() + LOCK_MS;

        if (!lease) {
          leases.set(key, {
            actor: person,
            generation: 0,
            lock: own.id,
            session,
            until,
          });
        } else if (lease.session === session) {
          leases.set(key, { ...lease, lock: own.id, until });
        }
      }
    };
  }

  function checkForm(key: string, by: Session, renews?: boolean) {
    startCheck(key, by, renews)();
  }

  function refusal(
    key: string,
    { person, session }: Session,
    { autosave, generation, loadedAt }: SaveRequest,
  ): Response | null {
    const active = activeRow(key);

    if (active && active.holder.id !== person.id) {
      return refused(423, "Locked");
    }

    const [collection, id] = key.split("/");
    const savedAt = instant(document(key).savedAt);
    const details = { collection, id, loadedAt, savedAt };

    const stale =
      (loadedAt !== null || autosave) && loadedAt !== savedAt
        ? refused(409, "APIError", { ...details, code: STALE_DOCUMENT_CODE })
        : null;

    const lease = liveLease(key);

    const isMine =
      lease?.actor.id === person.id &&
      lease.session === session &&
      (lease.generation === 0 || generation === String(lease.generation));

    const moved = lease && !isMine;

    if (moved && (collection === "navigation" || !stale)) {
      return lease.actor.id === person.id
        ? refused(409, "APIError", { ...details, code: EDITING_MOVED_CODE })
        : refused(423, "Locked");
    }

    return stale;
  }

  function savedDocument(key: string): Response {
    const { savedAt, values } = document(key);

    return Response.json({
      doc: { ...values, id: key.split("/")[1], updatedAt: instant(savedAt) },
      message: "Updated successfully.",
    });
  }

  function save(key: string, by: Session, request: SaveRequest): Response {
    const receipt = receipts.get(request.saveKey ?? "");

    if (receipt !== undefined) {
      const { savedAt } = document(key);
      const [collection, id] = key.split("/");

      return savedAt === receipt
        ? savedDocument(key)
        : refused(409, "APIError", {
            acknowledgedAt: instant(receipt),
            code: STALE_DOCUMENT_CODE,
            collection,
            id,
            loadedAt: request.loadedAt,
            savedAt: instant(savedAt),
          });
    }

    const refusedBy = refusal(key, by, request);

    if (refusedBy) {
      return refusedBy;
    }

    for (const row of rowsOf(key)) {
      rows.delete(row.id);
    }

    const lease = liveLease(key);

    if (lease) {
      addRow(key, by.person, lease.until - LOCK_MS, lease.lock);
    }

    const before = document(key);

    const stored = {
      savedAt: Math.max(before.savedAt + 1, now()),
      values: { ...before.values, ...request.values },
    };

    documents.set(key, stored);

    if (request.saveKey) {
      receipts.set(request.saveKey, stored.savedAt);
    }

    return savedDocument(key);
  }

  function takeOut(key: string) {
    documents.delete(key);
    removed.add(key);

    for (const row of rowsOf(key)) {
      rows.delete(row.id);
    }
  }

  function remove(key: string, { person }: Session): Response {
    const [collection] = key.split("/");
    const active = activeRow(key);

    if (active && active.holder.id !== person.id) {
      return Response.json(
        {
          errors: isSaveCheckedCollection(collection)
            ? [{ message: heldByAnother(DOCUMENT_NAMES[collection]) }]
            : [],
        },
        { status: 423 },
      );
    }

    const last = savedDocument(key);
    takeOut(key);

    return last;
  }

  function editingNow(key: string, { person, session }: Session): Editing {
    const lease = liveLease(key);
    const row = activeRow(key);

    const editors = [
      ...(lease ? [{ at: lease.until - LOCK_MS, person: lease.actor }] : []),
      ...(row ? [{ at: row.updatedAt, person: row.holder }] : []),
    ];

    const other = editors.find((editor) => editor.person.id !== person.id);
    const shown = other ?? editors[0];
    let state: Editing["state"] = "nobody";

    if (other) {
      state = "another";
    } else if (shown) {
      state = lease && lease.session !== session ? "another_tab" : "mine";
    }

    return {
      state,
      holder: shown?.person.id ?? null,
      email: shown?.person.email ?? null,
      generation: leases.get(key)?.generation ?? 0,
      lastActivity: shown ? instant(shown.at) : null,
      savedAt: instant(document(key).savedAt),
    };
  }

  function takeOver(
    key: string,
    by: Session,
    shown: Pick<Editing, "generation" | "holder" | "savedAt">,
  ): Response {
    const before = editingNow(key, by);

    if (
      before.state === "mine" ||
      before.state === "nobody" ||
      before.holder !== shown.holder ||
      before.generation !== shown.generation ||
      before.savedAt !== shown.savedAt
    ) {
      return refused(409, "APIError");
    }

    const [kept, ...others] = rowsOf(key);

    for (const row of others) {
      rows.delete(row.id);
    }

    const { id } = addRow(key, by.person, now(), kept?.id);

    if (keepsSessions(key)) {
      leases.set(key, {
        actor: by.person,
        generation: before.generation + 1,
        lock: id,
        session: by.session,
        until: now() + LOCK_MS,
      });
    }

    return Response.json(editingNow(key, by));
  }

  function release(key: string, { person, session }: Session) {
    const lease = liveLease(key);

    if (lease?.actor.id === person.id) {
      if (lease.session !== session) {
        return;
      }

      leases.delete(key);
    }

    for (const row of rowsOf(key)) {
      if (row.holder.id === person.id) {
        rows.delete(row.id);
      }
    }
  }

  const calledFrom = (headers: Headers): Session => ({
    person: me,
    session: headers.has(EDITOR_CALL_HEADER) ? THIS_TAB : "no-tab",
  });

  function serveRelease({ headers, method, url }: EditorRequest): Response {
    const address = new URL(url, "http://localhost");
    const collection = askedFor(address, "document.relationTo");
    const id = askedFor(address, "document.value");

    if (method !== "DELETE" || !collection || !id) {
      return refused(404, "NotFound");
    }

    if (headers.has(EDITOR_LEFT_HEADER)) {
      release(keyOf(collection, id), { person: me, session: THIS_TAB });
    }

    return Response.json({ docs: [], errors: [] });
  }

  function serveEditing({
    body,
    headers,
    method,
    url,
  }: EditorRequest): Response {
    const by = calledFrom(headers);

    if (method === "POST") {
      const shown = takeoverRequest.parse(body);
      const key = keyOf(shown.collection, shown.id);

      return removed.has(key) ? unavailable() : takeOver(key, by, shown);
    }

    const asked = new URL(url, "http://localhost").searchParams;
    const key = keyOf(asked.get("collection") ?? "", asked.get("id") ?? "");

    if (removed.has(key)) {
      return unavailable();
    }

    return documents.has(key)
      ? Response.json(editingNow(key, by))
      : refused(404, "NotFound");
  }

  function serveDocument(request: EditorRequest): Response | null {
    const address = new URL(request.url, "http://localhost");
    const key = address.pathname.split("/api/")[1] ?? "";
    const stored = documents.get(key);

    if (!stored) {
      return removed.has(key) ? noLongerHere(key) : null;
    }

    if (request.method === "GET") {
      return Response.json({
        ...stored.values,
        id: key.split("/")[1],
        updatedAt: instant(stored.savedAt),
      });
    }

    if (request.method === "DELETE") {
      return remove(key, calledFrom(request.headers));
    }

    return request.method === "PATCH"
      ? save(key, calledFrom(request.headers), {
          autosave: address.searchParams.get("autosave") === "true",
          generation: request.headers.get(LOCK_GENERATION_HEADER),
          loadedAt: request.headers.get(WEB_STUDIO_LOADED_AT_HEADER),
          saveKey: request.headers.get(WEB_STUDIO_SAVE_KEY_HEADER),
          values: request.body,
        })
      : null;
  }

  function serveList({ headers, method, url }: EditorRequest): Response | null {
    const list = `${new URL(url, "http://localhost").pathname.split("/api/")[1]}/`;

    const docs = [...documents].flatMap(([key, { savedAt, values }]) =>
      key.startsWith(list)
        ? [
            {
              ...values,
              id: key.slice(list.length),
              updatedAt: instant(savedAt),
            },
          ]
        : [],
    );

    return docs.length > 0 &&
      (method === "GET" || headers.has("x-payload-http-method-override"))
      ? Response.json({ docs, hasNextPage: false })
      : null;
  }

  async function answer(request: EditorRequest): Promise<Response | null> {
    const serve = () => {
      if (request.url.includes(LOCKS_PATH)) {
        return serveRelease(request);
      }

      return request.url.includes(EDITING_PATH)
        ? serveEditing(request)
        : (serveDocument(request) ?? serveList(request));
    };

    requests.push(request);

    const next = meetings.findIndex(
      ({ method, path }) =>
        method === request.method && request.url.includes(path),
    );

    const [meeting] = next === -1 ? [] : meetings.splice(next, 1);

    return meeting
      ? await meeting.answer(() => serve() ?? refused(404, "NotFound"))
      : serve();
  }

  const somebody = (
    person: Person,
    collection: EditedCollection,
    id: string,
    session: string = crypto.randomUUID(),
  ) => {
    const key = keyOf(collection, id);
    const by = { person, session };

    return {
      leaves: () => release(key, by),
      saves: (values: Values) => {
        checkForm(key, by);

        return save(key, by, {
          generation: String(leases.get(key)?.generation ?? 0),
          loadedAt: instant(document(key).savedAt),
          values,
        });
      },
      startsTyping: () => startCheck(key, by),
      takesOver: () => takeOver(key, by, editingNow(key, by)),
      types: () => {
        checkForm(key, by);
      },
    };
  };

  return {
    answer,
    clock,
    requests,
    somebody,
    checkForm: (collection: EditedCollection, id: string, renews: boolean) =>
      checkForm(
        keyOf(collection, id),
        { person: me, session: THIS_TAB },
        renews,
      ),
    hasNewer: (
      collection: EditedCollection,
      id: string,
      loadedAt: string,
    ): boolean => {
      const stored = documents.get(keyOf(collection, id));

      return stored !== undefined && instant(stored.savedAt) !== loadedAt;
    },
    holder: (collection: EditedCollection, id: string) =>
      activeRow(keyOf(collection, id))?.holder,
    knownWhenOpened: (
      collection: EditedCollection,
      id: string,
    ): Editing | null => {
      const editing = editingNow(keyOf(collection, id), {
        person: me,
        session: "no-tab",
      });

      return editing.state === "another" ? editing : null;
    },
    meet: (method: string, path: string, meeting: Meeting) => {
      meetings.push({ answer: meeting, method, path });
    },
    read: (collection: EditedCollection, id: string) => {
      const { savedAt, values } = document(keyOf(collection, id));

      return { updatedAt: instant(savedAt), values };
    },
    remove: (collection: EditedCollection, id: string) => {
      takeOut(keyOf(collection, id));
    },
    runsOut: (collection: EditedCollection, id: string) => {
      const key = keyOf(collection, id);
      const lease = leases.get(key);

      for (const row of rowsOf(key)) {
        rows.set(row.id, { ...row, updatedAt: now() - LOCK_MS - 1000 });
      }

      if (lease) {
        leases.set(key, { ...lease, until: now() - 1000 });
      }
    },
    store: (
      collection: EditedCollection,
      id: string,
      values: Values,
      savedAt: string,
    ) => {
      documents.set(keyOf(collection, id), {
        savedAt: Date.parse(savedAt),
        values,
      });
    },
  };
}

export type EditingServer = ReturnType<typeof startEditingServer>;
