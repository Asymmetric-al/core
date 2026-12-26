import {
  createImportProfiles,
  importProfiles,
} from "@asym/lib/import/profiles";
import { expect, test } from "vitest";

import { PART_BYTES } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import type { ImportOwners } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { stage, start, target, turnOn } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { partsOf } from "./memory-custody";

const now = importProfiles.current("staff-import");

const later = createImportProfiles([
  ...importProfiles.versions,
  {
    ...now,
    version: "next",
    maxFileBytes: { ...now.maxFileBytes, csv: 10 },
  },
]);

const begun = async () => {
  const world = memoryWorld();
  await turnOn(world);
  const s = stage(world);
  const draft = await start(s);
  const content = new Uint8Array(PART_BYTES + 10).fill(120);

  const sent = await s.commands.startUpload(s.caller(), {
    ...target(draft),
    fileName: "people.csv",
    fileType: "csv",
    sizeBytes: content.length,
  });

  if (sent.outcome === "refused") {
    throw new Error(sent.code);
  }

  const { id: uploadId } = sent.upload;

  const part = async (from: number, commands = s.commands) =>
    await commands.sendPart(
      s.caller(),
      { importId: draft.id, uploadId, from },
      partsOf(content.slice(from, from + PART_BYTES)),
    );

  await part(0);

  const publish = (custody?: Partial<ImportOwners["custody"]>) => {
    const published = { ...importProfiles };

    const commands = createImportCommands({
      ...s.ports,
      owners: { ...s.owners, custody: { ...s.owners.custody, ...custody } },
      profiles: published,
    });

    return { commands, now: () => Object.assign(published, later) };
  };

  return { s, part, publish };
};

test("ends an upload when other rules for files were published in the middle of it", async () => {
  const { s, part, publish } = await begun();
  const { commands, now: publishNow } = publish();
  publishNow();

  await expect(part(PART_BYTES, commands)).resolves.toEqual({
    outcome: "refused",
    code: "upload_out_of_date",
  });
  expect(s.files.size).toBe(0);
  await expect(part(PART_BYTES)).resolves.toEqual({
    outcome: "refused",
    code: "changed_elsewhere",
  });
});

test("measures a whole file by the rules it was accepted with, also when others are published in that moment", async () => {
  const { s, part, publish } = await begun();
  const { finish } = s.owners.custody;

  const { commands, now: publishNow } = publish({
    finish: async (held) => {
      publishNow();

      return await finish(held);
    },
  });

  await expect(part(PART_BYTES, commands)).resolves.toMatchObject({
    outcome: "recorded",
    upload: { finished: true },
  });
});
