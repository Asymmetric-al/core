import { setImmediate } from "node:timers/promises";
import { queryObjects } from "node:v8";

import { describe, expect, it } from "vitest";

import { sendDocumentSave } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document-save";
import { afterPendingSave } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-loaded-save";
import {
  openForm,
  readForm,
  readSavedForm,
} from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-sent-form";

const updatedAt = "2026-12-01T09:00:00.000Z";

function startAutosave(key: string) {
  const sent = Promise.withResolvers<undefined>();
  const reply = Promise.withResolvers<Response>();

  const answer = sendDocumentSave(
    { autosave: true, key },
    null,
    new Headers(),
    () => {
      sent.resolve(undefined);

      return reply.promise;
    },
    (response) => response,
  );

  return { answer, reply, sent: sent.promise };
}

describe("the lifetime of a document save", () => {
  it("releases the last answer and failure of idle documents", async () => {
    class SaveResponse extends Response {}

    await Promise.allSettled([
      afterPendingSave("pages/saved", async () => new SaveResponse()),
      afterPendingSave("pages/failed", async () => {
        throw new Error("Save failed", { cause: new SaveResponse() });
      }),
    ]);
    await setImmediate();

    expect(queryObjects(SaveResponse)).toBe(0);
  });

  it("queues saves behind a rejected save's successor without blocking other pages", async () => {
    const key = "pages/queued";
    const failure = new Error("Save failed");
    const second = Promise.withResolvers<string>();
    const started: string[] = [];

    const first = afterPendingSave(key, () => {
      started.push("first");
      throw failure;
    });

    const next = afterPendingSave(key, () => {
      started.push("second");

      return second.promise;
    });

    await setImmediate();

    const last = afterPendingSave(key, async () => {
      started.push("third");

      return "third";
    });

    await expect(
      afterPendingSave("pages/other", async () => "other"),
    ).resolves.toBe("other");
    expect(started).toEqual(["first", "second"]);
    await expect(first).rejects.toBe(failure);
    second.resolve("second");
    await expect(Promise.all([next, last])).resolves.toEqual([
      "second",
      "third",
    ]);
    expect(started).toEqual(["first", "second", "third"]);
  });

  it("does not restore a closed form when its save succeeds", async () => {
    const key = "pages/left";
    const close = openForm(key, () => ({ title: { value: "Old draft" } }));
    const save = startAutosave(key);
    await save.sent;
    close();

    save.reply.resolve(Response.json({ doc: { updatedAt } }));
    await expect(save.answer).resolves.toMatchObject({ status: 200 });
    expect(readSavedForm(key, { updatedAt })).toEqual({});
  });

  it("saves without a snapshot when the editor has no field reader", async () => {
    const key = "pages/no-reader";
    const close = openForm(key, undefined);

    try {
      expect(readForm(key)).toBeNull();
      const save = startAutosave(key);
      await save.sent;
      save.reply.resolve(Response.json({ doc: { updatedAt } }));
      await expect(save.answer).resolves.toMatchObject({ status: 200 });
      expect(readSavedForm(key, { updatedAt })).toEqual({});
    } finally {
      close();
    }
  });

  it("keeps a late answer out of a reopened form even if it reuses the reader", async () => {
    const key = "pages/reopened";
    let fields = { title: { value: "Old draft" } };
    const read = () => fields;
    const close = openForm(key, read);
    const save = startAutosave(key);
    await save.sent;
    const queued = startAutosave(key);
    close();
    fields = { title: { value: "New draft" } };
    const closeAgain = openForm(key, read);

    try {
      save.reply.resolve(Response.json({ doc: { updatedAt } }));
      await expect(save.answer).resolves.toMatchObject({ status: 200 });
      expect(readSavedForm(key, { updatedAt })).toEqual({});

      await queued.sent;
      queued.reply.resolve(Response.json({ doc: { updatedAt } }));
      await expect(queued.answer).resolves.toMatchObject({ status: 200 });
      expect(readSavedForm(key, { updatedAt })).toEqual({});
    } finally {
      closeAgain();
    }
  });

  it("keeps the fields sent by the current form through later typing and a dropped save", async () => {
    const key = "pages/current";
    const submitted = { title: { value: "Submitted" } };
    let fields = submitted;
    const read = () => fields;
    const closePrevious = openForm(key, read);
    const close = openForm(key, read);
    closePrevious();

    try {
      const save = startAutosave(key);
      fields = { title: { value: "Typed since" } };
      await save.sent;
      save.reply.resolve(Response.json({ doc: { updatedAt } }));
      await expect(save.answer).resolves.toMatchObject({ status: 200 });
      expect(readForm(key)).toBe(fields);
      expect(readSavedForm(key, { updatedAt })).toBe(submitted);

      const dropped = startAutosave(key);
      await dropped.sent;
      dropped.reply.reject(new Error("Connection lost"));
      await expect(dropped.answer).resolves.toMatchObject({ status: 503 });
      expect(readSavedForm(key, { updatedAt })).toBe(submitted);
    } finally {
      close();
    }

    expect(readSavedForm(key, { updatedAt })).toEqual({});
  });
});
