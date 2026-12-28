import { beforeEach, describe, expect, it } from "vitest";

import { PART_BYTES } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import type { UploadResult } from "../../../../packages/api/src/admin/imports-migration/import-file-commands";
import { createFileRecords } from "../../../../packages/api/src/admin/imports-migration/import-file-records";
import type { ImportOwners } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { change } from "../issue-2552/harness";
import {
  MATCHES,
  saved,
  sendFile,
  sendRest,
  stage,
  start,
  target,
  toColumns,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";

type Custody = ImportOwners["custody"];

const refused = (code: string) => ({ outcome: "refused", code });

const CONTENT = new Uint8Array(2 * PART_BYTES + 1000).map(
  (_value, index) => 97 + (index % 26),
);

const FIRST = CONTENT.slice(0, PART_BYTES);
const SECOND = CONTENT.slice(PART_BYTES, 2 * PART_BYTES);

function uploadIn(result: UploadResult) {
  if (result.outcome === "refused") {
    throw new Error(result.code);
  }

  return result.upload;
}

const placeIn = (result: UploadResult) => {
  const { nextPart } = uploadIn(result);

  if (nextPart === undefined) {
    throw new Error("No place was given");
  }

  return nextPart;
};

const pathOf = (address: string) => new URL(address).pathname;

const holds = (bytes: Uint8Array | undefined, content: Uint8Array) =>
  bytes !== undefined && Buffer.compare(bytes, content) === 0;

export function describeDirectUpload(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;
    let s: Stage;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      await turnOn(world, world.B);
      s = stage(world);
    });

    const begin = async (
      content = CONTENT,
      existing?: Awaited<ReturnType<typeof start>>,
    ) => {
      const draft = existing ?? (await start(s));

      const request = {
        ...target(draft),
        fileName: "people.csv",
        fileType: "csv",
        sizeBytes: content.length,
      };

      const repeatStart = async () =>
        await s.commands.startUpload(s.caller(), request);

      const begun = uploadIn(await repeatStart());

      const place = { importId: draft.id, uploadId: begun.id };
      const held = { tenantId: world.A, fileId: begun.id };

      const askNext = async (custody: Partial<Custody> = {}) =>
        await createImportCommands({
          ...s.ports,
          owners: {
            ...s.owners,
            custody: { ...s.owners.custody, ...custody },
          },
        }).nextPart(s.caller(), place);

      const cancel = async () =>
        await s.commands.cancelUpload(s.caller(), place);

      const fileIn = async () => {
        const view = await s.queries.readImport(s.caller(), draft.id);

        if (view.outcome === "refused") {
          throw new Error(view.code);
        }

        return view.prepared?.file?.id;
      };

      return {
        begun,
        place,
        held,
        repeatStart,
        progress: async () =>
          await createFileRecords(s.caller().client, world.A).recordPart(
            draft.id,
            begun.id,
            0,
            0,
          ),
        askNext,
        cancel,
        fileIn,
        stored: () => s.files.get(`${world.A}/${begun.id}`),
      };
    };

    describe("current permission after a wait", () => {
      it("counts nothing after losing Prepare during take, then reconciles on an authorized request", async () => {
        const { askNext, progress } = await begin();
        await expect(
          s.put(placeIn(await askNext()).address, FIRST),
        ).resolves.toBe(200);
        s.calls.length = 0;

        const answer = await askNext({
          take: async (file) => {
            const taken = await s.owners.custody.take(file);
            s.take("imports.prepare");

            return taken;
          },
        });

        expect(answer).toEqual(refused("access_refused"));
        expect(s.calls).toEqual(["take"]);
        await expect(progress()).resolves.toMatchObject({
          upload: { state: "receiving", receivedBytes: 0 },
        });
        s.permissions.grant(world.personOf(world.A), "imports.prepare", {
          tenantId: world.A,
        });
        expect(uploadIn(await askNext()).receivedBytes).toBe(PART_BYTES);
      });

      it.each([
        ["revoked", "access_refused"],
        ["unavailable", "temporarily_unavailable"],
        ["switched off", "not_switched_on"],
      ])(
        "withholds a signed address when access is %s during signing",
        async (reason, code) => {
          const { askNext } = await begin();

          const answer = await askNext({
            place: async (asked) => {
              const signed = await s.owners.custody.place(asked);
              expect(signed.state).toBe("open");

              if (reason === "revoked") {
                s.take("imports.prepare");
              } else if (reason === "unavailable") {
                s.permissions.setState("unavailable");
              } else {
                await change(world, world.A, "people_import", false);
              }

              return signed;
            },
          });

          expect(answer).toEqual(refused(code));
          expect(s.calls).toEqual(["take", "place"]);
        },
      );

      it("does not attach or request a read when Prepare expires during sealing", async () => {
        const { askNext, fileIn, progress } = await begin(FIRST);
        await expect(
          s.put(placeIn(await askNext()).address, FIRST),
        ).resolves.toBe(200);
        s.take("imports.prepare");
        const end = new Date(s.permissions.ports.now().getTime() + 1000);
        s.permissions.grant(world.personOf(world.A), "imports.prepare", {
          tenantId: world.A,
          endsAt: end,
        });

        const answer = await askNext({
          finish: async (file) => {
            const sealed = await s.owners.custody.finish(file);
            s.permissions.moveClockTo(end);

            return sealed;
          },
        });

        expect(answer).toEqual(refused("access_refused"));
        await expect(progress()).resolves.toMatchObject({
          upload: { state: "receiving", receivedBytes: PART_BYTES },
        });
        await expect(fileIn()).resolves.toBeUndefined();
        await expect(world.work.requests()).resolves.toHaveLength(0);
        s.permissions.grant(world.personOf(world.A), "imports.prepare", {
          tenantId: world.A,
        });
        expect(uploadIn(await askNext()).finished).toBe(true);
        await expect(world.work.requests()).resolves.toHaveLength(1);
      });
    });

    describe("a replacement of a file another tab is editing", () => {
      it.each(["before take", "during take", "during signing"])(
        "ends the replacement when the mapping changes %s",
        async (when) => {
          const draft = await toColumns(s);
          const { askNext } = await begin(CONTENT, draft);
          await expect(
            s.put(placeIn(await askNext()).address, FIRST),
          ).resolves.toBe(200);

          const edit = async () => {
            const next = saved(
              await s.commands.confirmColumns(s.caller(), {
                ...target(draft),
                columns: MATCHES,
              }),
            );

            expect(next.revision).toBeGreaterThan(draft.revision);
          };

          if (when === "before take") {
            await edit();
          }

          s.calls.length = 0;

          const answer = await askNext({
            take: async (file) => {
              const taken = await s.owners.custody.take(file);

              if (when === "during take") {
                await edit();
              }

              return taken;
            },
            place: async (asked) => {
              const signed = await s.owners.custody.place(asked);

              if (when === "during signing") {
                await edit();
              }

              return signed;
            },
          });

          expect(answer).toEqual(refused("changed_elsewhere"));
          expect(s.calls.filter((call) => call === "take")).toHaveLength(
            when === "before take" ? 0 : 1,
          );
          expect(s.calls.filter((call) => call === "place")).toHaveLength(
            when === "during signing" ? 1 : 0,
          );
          expect(s.calls).toContain("discard");
        },
      );

      it("refuses a restarted stale replacement and preserves completed recovery", async () => {
        const draft = await toColumns(s);
        const { repeatStart } = await begin(CONTENT, draft);

        const edited = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(draft),
            columns: MATCHES,
          }),
        );

        await expect(repeatStart()).resolves.toEqual(
          refused("changed_elsewhere"),
        );
        const replacement = await begin(FIRST, edited);
        await expect(
          s.put(placeIn(await replacement.askNext()).address, FIRST),
        ).resolves.toBe(200);
        const whole = uploadIn(await replacement.askNext());
        expect(whole.finished).toBe(true);
        const jobs = await world.work.requests();
        s.calls.length = 0;
        expect(uploadIn(await replacement.repeatStart())).toEqual(whole);
        expect(uploadIn(await replacement.askNext())).toEqual(whole);
        expect(s.calls).toHaveLength(0);
        await expect(world.work.requests()).resolves.toEqual(jobs);
      });
    });

    describe("the places it gives", () => {
      it("sends each part to a place of its own, and gives the file to the import only when it is whole", async () => {
        const { begun, askNext, fileIn, stored } = await begin();
        const lengths: number[] = [];
        const paths = new Set<string>();
        let sent = uploadIn(await askNext());

        expect(begun.nextPart).toBeUndefined();

        while (sent.nextPart !== undefined) {
          const { receivedBytes: from, nextPart } = sent;
          await expect(fileIn()).resolves.toBeUndefined();
          lengths.push(nextPart.byteLength);
          paths.add(pathOf(nextPart.address));

          await expect(
            s.put(
              nextPart.address,
              CONTENT.slice(from, from + nextPart.byteLength),
            ),
          ).resolves.toBe(200);
          sent = uploadIn(await askNext());
        }

        expect(lengths).toEqual([4_194_304, 4_194_304, 1000]);
        expect(paths.size).toBe(3);
        expect(sent).toEqual({
          id: begun.id,
          receivedBytes: CONTENT.length,
          finished: true,
        });
        expect(holds(stored()?.bytes, CONTENT)).toBe(true);
        await expect(fileIn()).resolves.toBe(begun.id);
      });

      it("gives the same place again until its bytes are there", async () => {
        const { askNext } = await begin();
        const first = placeIn(await askNext());
        const [again, atOnce] = await Promise.all([askNext(), askNext()]);

        for (const answer of [again, atOnce]) {
          expect(uploadIn(answer).receivedBytes).toBe(0);
          expect(pathOf(placeIn(answer).address)).toBe(pathOf(first.address));
        }

        await expect(s.put(first.address, FIRST)).resolves.toBe(200);
        const [one, two] = await Promise.all([askNext(), askNext()]);

        expect(uploadIn(one).receivedBytes).toBe(PART_BYTES);
        expect(uploadIn(two).receivedBytes).toBe(PART_BYTES);
        expect(pathOf(placeIn(one).address)).toBe(pathOf(placeIn(two).address));
      });

      it("gives no place while the import is another ministry's or its upload is unknown", async () => {
        const { place } = await begin();
        s.calls.length = 0;

        await expect(
          s.commands.nextPart(s.caller(world.B), place),
        ).resolves.toEqual(refused("import_not_found"));
        await expect(
          s.commands.nextPart(s.caller(), {
            ...place,
            uploadId: place.importId,
          }),
        ).resolves.toEqual(refused("import_not_found"));
        expect(s.calls).toEqual([]);
      });

      it("seals an empty file without a place", async () => {
        const { askNext } = await begin(new Uint8Array());

        expect(uploadIn(await askNext())).toMatchObject({
          receivedBytes: 0,
          finished: true,
        });
        expect(s.calls).not.toContain("place");
      });
    });

    describe("what it counts", () => {
      it("counts a part whose answer was lost, and never takes other bytes for it", async () => {
        const { askNext, stored } = await begin();
        const { address } = placeIn(await askNext());

        await s.put(address, FIRST);
        await expect(s.put(address, SECOND)).resolves.toBe(409);

        const { receivedBytes, nextPart } = uploadIn(await askNext());

        expect(receivedBytes).toBe(PART_BYTES);
        expect(nextPart?.address).not.toBe(address);
        await expect(s.put(address, SECOND)).resolves.toBe(403);
        expect(holds(stored()?.bytes, FIRST)).toBe(true);
      });

      it.each([
        ["shorter", PART_BYTES - 1],
        ["longer", PART_BYTES + 1],
      ])("refuses a part that is %s than its place", async (_, length) => {
        const { askNext } = await begin();
        const { address } = placeIn(await askNext());

        await expect(s.put(address, CONTENT.slice(0, length))).resolves.toBe(
          403,
        );

        const again = await askNext();

        expect(uploadIn(again).receivedBytes).toBe(0);
        expect(pathOf(placeIn(again).address)).toBe(pathOf(address));
      });

      it("counts no part that was stored in another length, and gives a new place for it", async () => {
        const { askNext, stored } = await begin();
        const { address } = placeIn(await askNext());
        s.storeUnchecked(address, CONTENT.slice(0, 10));

        const again = await askNext();

        expect(uploadIn(again).receivedBytes).toBe(0);
        expect(pathOf(placeIn(again).address)).not.toBe(pathOf(address));
        await expect(s.put(address, FIRST)).resolves.toBe(403);
        expect(stored()?.bytes).toHaveLength(0);
      });

      it("counts what its store had taken before Core stopped", async () => {
        const { held, askNext } = await begin();
        await s.put(placeIn(await askNext()).address, FIRST);

        await expect(
          askNext({
            take: async (file) => {
              await s.owners.custody.take(file);
              throw new Error("the answer was lost");
            },
          }),
        ).rejects.toThrow("the answer was lost");
        await expect(s.owners.custody.take(held)).resolves.toEqual({
          receivedBytes: PART_BYTES,
        });
        expect(uploadIn(await askNext())).toMatchObject({
          receivedBytes: PART_BYTES,
          nextPart: { byteLength: PART_BYTES },
        });
      });

      it("ends an upload whose store lost counted bytes", async () => {
        const { askNext, stored } = await begin();
        await s.put(placeIn(await askNext()).address, FIRST);
        await askNext();
        s.calls.length = 0;

        await expect(
          askNext({
            take: async () => await Promise.resolve({ receivedBytes: 0 }),
          }),
        ).resolves.toEqual(refused("file_incomplete"));
        expect(s.calls).toEqual(["discard"]);
        expect(stored()).toBeUndefined();
        await expect(askNext()).resolves.toEqual(refused("changed_elsewhere"));
      });
    });

    describe("a race for a place", () => {
      it("takes a part that arrived while its place was asked for", async () => {
        const { askNext } = await begin();
        s.calls.length = 0;
        let isFirst = true;

        const answer = await askNext({
          place: async (asked) => {
            const given = await s.owners.custody.place(asked);

            if (!isFirst || given.state !== "open") {
              return given;
            }

            isFirst = false;
            await s.put(given.address, FIRST);

            return { state: "arrived" };
          },
        });

        expect(uploadIn(answer)).toMatchObject({
          receivedBytes: PART_BYTES,
          nextPart: { byteLength: PART_BYTES },
        });
        expect(s.calls).toEqual(["take", "place", "take", "place"]);
      });

      it("looks a second time only, and then answers without a place", async () => {
        const { begun, askNext } = await begin();
        let asked = 0;

        const answer = await askNext({
          place: async () => {
            asked += 1;

            return await Promise.resolve({ state: "arrived" });
          },
        });

        expect(uploadIn(answer)).toEqual({
          id: begun.id,
          receivedBytes: 0,
          finished: false,
        });
        expect(asked).toBe(2);
      });

      it("ends an upload that its store had closed", async () => {
        const { held, askNext } = await begin();
        await s.owners.custody.discard(held);

        await expect(askNext()).resolves.toEqual(refused("file_incomplete"));
        await expect(askNext()).resolves.toEqual(refused("changed_elsewhere"));
      });
    });

    describe("the seal", () => {
      it("is asked for again when its answer was lost, and no place follows it", async () => {
        const { begun, held, place, askNext, fileIn } = await begin();

        await expect(
          sendRest(
            {
              ...s,
              commands: createImportCommands({
                ...s.ports,
                owners: {
                  ...s.owners,
                  custody: {
                    ...s.owners.custody,
                    finish: async (file) => {
                      await s.owners.custody.finish(file);
                      throw new Error("the answer was lost");
                    },
                  },
                },
              }),
            },
            place,
            CONTENT,
          ),
        ).rejects.toThrow("the answer was lost");
        await expect(fileIn()).resolves.toBeUndefined();
        await expect(
          s.owners.custody.place({
            ...held,
            importId: place.importId,
            from: CONTENT.length,
            byteLength: 1,
          }),
        ).resolves.toEqual({ state: "closed" });

        s.calls.length = 0;
        expect(uploadIn(await askNext())).toEqual({
          id: begun.id,
          receivedBytes: CONTENT.length,
          finished: true,
        });
        expect(s.calls).toEqual(["take", "finish"]);
        await expect(fileIn()).resolves.toBe(begun.id);
      });
    });

    describe("an upload that ends while a place is open", () => {
      it("keeps nothing of a part that is sent after Cancel", async () => {
        const { askNext, cancel } = await begin();
        const { address } = placeIn(await askNext());
        await cancel();

        await expect(s.put(address, FIRST)).resolves.toBe(403);
        expect(s.files.size).toBe(0);
        await expect(askNext()).resolves.toEqual(refused("changed_elsewhere"));
      });

      it.each(["empty", "stored"])(
        "refuses late bytes before retrying a failed discard of an %s place",
        async (state) => {
          const { place, askNext, stored } = await begin();
          const { address } = placeIn(await askNext());

          if (state === "stored") {
            await s.put(address, FIRST);
          }

          const commands = createImportCommands({
            ...s.ports,
            owners: {
              ...s.owners,
              custody: {
                ...s.owners.custody,
                discard: async () => {
                  await Promise.reject(new Error("no store"));
                },
              },
            },
          });

          await expect(
            commands.cancelUpload(s.caller(), place),
          ).rejects.toThrow("no store");
          await expect(s.put(address, FIRST)).resolves.toBe(403);
          expect(stored()?.open?.stored?.length ?? 0).toBe(
            state === "stored" ? PART_BYTES : 0,
          );
          s.calls.length = 0;

          await expect(askNext()).resolves.toEqual(
            refused("changed_elsewhere"),
          );
          expect(s.calls).toEqual(["discard"]);
          expect(s.files.size).toBe(0);
          await expect(s.put(address, FIRST)).resolves.toBe(403);
        },
      );

      it.each(["confirmed", "replaced"])(
        "refuses the outstanding PUT as soon as the import is %s",
        async (end) => {
          const draft = await toReview(s);
          const { askNext } = await begin(CONTENT, draft);
          const { address } = placeIn(await askNext());

          const result =
            end === "confirmed"
              ? await s.commands.confirm(s.caller(), {
                  operationId: crypto.randomUUID(),
                  importId: draft.id,
                  planRevision: 1,
                })
              : await sendFile(s, target(draft), "Name\nAna");

          expect(result.outcome).toBe("recorded");
          await expect(s.put(address, FIRST)).resolves.toBe(403);
        },
      );

      it.each(["take", "place"] as const)(
        "gives no place when Cancel comes just before %s",
        async (step) => {
          const { askNext, cancel } = await begin();
          const { address } = placeIn(await askNext());
          await s.put(address, FIRST);
          const { take, place } = s.owners.custody;

          const custody: Partial<Custody> =
            step === "take"
              ? {
                  take: async (file) => {
                    await cancel();

                    return await take(file);
                  },
                }
              : {
                  place: async (asked) => {
                    await cancel();

                    return await place(asked);
                  },
                };

          await expect(askNext(custody)).resolves.toEqual(
            refused("changed_elsewhere"),
          );
          expect(s.files.size).toBe(0);
        },
      );

      it("counts nothing and gives no place after the right was lost, though one part may still arrive", async () => {
        const { askNext, stored, fileIn } = await begin();
        const { address } = placeIn(await askNext());
        s.take("imports.prepare");
        s.calls.length = 0;

        await expect(s.put(address, FIRST)).resolves.toBe(200);
        await expect(askNext()).resolves.toEqual(refused("access_refused"));
        await expect(askNext()).resolves.toEqual(refused("access_refused"));
        expect(s.calls).toEqual([]);
        expect(stored()?.bytes).toHaveLength(0);
        await expect(fileIn()).resolves.toBeUndefined();
      });
    });
  });
}
