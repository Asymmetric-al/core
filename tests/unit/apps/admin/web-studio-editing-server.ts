import {
  EDITOR_CALL_HEADER,
  EDITOR_LEFT_HEADER,
  LOCK_GENERATION_HEADER,
} from "../../../../apps/admin/src/cms/editor-calls";
import {
  EDITING_MOVED_CODE,
  STALE_DOCUMENT_CODE,
  WEB_STUDIO_LOADED_AT_HEADER,
} from "../../../../apps/admin/src/cms/stale-document";

import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";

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
  readonly actor: string;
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
  readonly values: Values;
};

export const LOCKS_PATH = "/payload-locked-documents";

const LOCK_MS = 300_000;
const THIS_TAB = "this-tab";

const keyOf = (collection: string, id: string) => `${collection}/${id}`;

const keepsSessions = (key: string) => /^(?:navigation|pages)\//.test(key);

const instant = (time: number) => new Date(time).toISOString();

const refused = (status: number, name: string, data?: Values) =>
  Response.json({ errors: [{ data, message: name, name }] }, { status });

function askedFor(url: URL, field: string): string | null {
  const name = [...url.searchParams.keys()].find((key) =>
    key.endsWith(`[${field}][equals]`),
  );

  return name ? url.searchParams.get(name) : null;
}

export function startEditingServer(me: Person) {
  const documents = new Map<string, StoredDocument>();
  const rows = new Map<string, LockRow>();
  const leases = new Map<string, Lease>();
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

  function checkForm(key: string, { person, session }: Session, renews = true) {
    const active = activeRow(key);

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
          actor: person.id,
          generation: 0,
          lock: own.id,
          session,
          until,
        });
      } else if (lease.session === session) {
        leases.set(key, { ...lease, lock: own.id, until });
      }
    }

    const shown = activeRow(key);

    return shown
      ? {
          isLocked: true,
          lastEditedAt: instant(shown.updatedAt),
          user: { ...shown.holder, collection: "users" },
        }
      : undefined;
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
      lease?.actor === person.id &&
      lease.session === session &&
      (lease.generation === 0 || generation === String(lease.generation));

    const moved = lease && !isMine;

    if (moved && (collection === "navigation" || !stale)) {
      return lease.actor === person.id
        ? refused(409, "APIError", { ...details, code: EDITING_MOVED_CODE })
        : refused(423, "Locked");
    }

    return stale;
  }

  function save(key: string, by: Session, request: SaveRequest): Response {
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

    return Response.json({
      doc: {
        ...stored.values,
        id: key.split("/")[1],
        updatedAt: instant(stored.savedAt),
      },
      message: "Updated successfully.",
    });
  }

  const shownRow = (row: LockRow, { person, session }: Session) => {
    const lease = leases.get(row.key);
    const own = lease?.lock === row.id ? lease : undefined;
    const [relationTo, value] = row.key.split("/");

    return {
      id: row.id,
      document: { relationTo, value },
      updatedAt: instant(row.updatedAt),
      user: { relationTo: "users", value: row.holder.id },
      ...(keepsSessions(row.key) && {
        anotherTab: Boolean(
          own &&
          own.until > now() &&
          own.actor === person.id &&
          own.session !== session,
        ),
        editorGeneration: own?.generation ?? 0,
      }),
    };
  };

  function transfer(
    row: LockRow | undefined,
    by: Session,
    { generation, loadedAt }: Pick<SaveRequest, "generation" | "loadedAt">,
  ): Response {
    if (!row) {
      return refused(404, "NotFound");
    }

    const lease = leases.get(row.key);
    const current = lease?.lock === row.id ? lease : undefined;

    if (keepsSessions(row.key)) {
      if (
        activeRow(row.key)?.id !== row.id ||
        loadedAt !== instant(document(row.key).savedAt) ||
        generation !== String(current?.generation ?? 0) ||
        (current?.actor === by.person.id && current.session === by.session)
      ) {
        return refused(409, "APIError");
      }

      leases.set(row.key, {
        actor: by.person.id,
        generation: (lease?.generation ?? 0) + 1,
        lock: row.id,
        session: by.session,
        until: now() + LOCK_MS,
      });
    }

    const taken = { ...row, holder: by.person, updatedAt: now() };
    rows.set(row.id, taken);

    return Response.json({ doc: shownRow(taken, by), message: "Updated." });
  }

  function release(key: string, { person, session }: Session) {
    const lease = liveLease(key);

    if (lease?.actor === person.id) {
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

  function serveLocks({ headers, method, url }: EditorRequest): Response {
    const address = new URL(url, "http://localhost");
    const by = calledFrom(headers);
    const lock = address.pathname.split(`${LOCKS_PATH}/`)[1];

    if (method === "PATCH" && lock) {
      return transfer(rows.get(lock), by, {
        generation: headers.get(LOCK_GENERATION_HEADER),
        loadedAt: headers.get(WEB_STUDIO_LOADED_AT_HEADER),
      });
    }

    const collection = askedFor(address, "document.relationTo");
    const id = askedFor(address, "document.value");

    if (lock || !collection || !id) {
      return refused(404, "NotFound");
    }

    const key = keyOf(collection, id);

    if (method === "DELETE") {
      if (headers.has(EDITOR_LEFT_HEADER)) {
        release(key, { person: me, session: THIS_TAB });
      }

      return Response.json({ docs: [], errors: [] });
    }

    const docs = rowsOf(key).map((row) => shownRow(row, by));

    return Response.json({ docs, totalDocs: docs.length });
  }

  function serveDocument(request: EditorRequest): Response | null {
    const address = new URL(request.url, "http://localhost");
    const key = address.pathname.split("/api/")[1] ?? "";
    const stored = documents.get(key);

    if (!stored) {
      return null;
    }

    if (request.method === "GET") {
      return Response.json({
        ...stored.values,
        id: key.split("/")[1],
        updatedAt: instant(stored.savedAt),
      });
    }

    return request.method === "PATCH"
      ? save(key, calledFrom(request.headers), {
          autosave: address.searchParams.get("autosave") === "true",
          generation: request.headers.get(LOCK_GENERATION_HEADER),
          loadedAt: request.headers.get(WEB_STUDIO_LOADED_AT_HEADER),
          values: request.body,
        })
      : null;
  }

  async function answer(request: EditorRequest): Promise<Response | null> {
    const isLock = request.url.includes(LOCKS_PATH);

    const serve = () => (isLock ? serveLocks(request) : serveDocument(request));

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
      takesOver: () => {
        const row = activeRow(key);

        return transfer(row, by, {
          generation: String(
            row && leases.get(key)?.lock === row.id
              ? leases.get(key)?.generation
              : 0,
          ),
          loadedAt: instant(document(key).savedAt),
        });
      },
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
    holder: (collection: EditedCollection, id: string) =>
      activeRow(keyOf(collection, id))?.holder,
    lockOnOpen: (collection: EditedCollection, id: string) => {
      const row = activeRow(keyOf(collection, id));

      return row && row.holder.id !== me.id
        ? { currentEditor: row.holder, lastUpdateTime: row.updatedAt }
        : null;
    },
    meet: (method: string, path: string, meeting: Meeting) => {
      meetings.push({ answer: meeting, method, path });
    },
    read: (collection: EditedCollection, id: string) => {
      const { savedAt, values } = document(keyOf(collection, id));

      return { updatedAt: instant(savedAt), values };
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
