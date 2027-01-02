import { describe, expect, it } from "vitest";

import { memoryWorld } from "../issue-2557/memory-world";
import { replaceStage } from "../issue-2575/replace-stage";

describe("#2594 correcting values on people whom an import created", () => {
  it("matches them by source ID from a corrected file and updates them under Fill empty only, Replace and Ignore", async () => {
    const r = await replaceStage(memoryWorld(), { bound: true });
    r.s.answers.revision = (recordId) =>
      `r${r.s.crm.personOf(recordId).version}`;
    r.s.answers.find = () => ({ found: "nobody" });

    const source = { source: { name: "Sitestacker" } };

    const first = await r.plan(
      [
        {
          donor: "D-1",
          first_name: "Ana",
          employer: "WrongCo",
          job: "",
          custom_note: "Keep",
        },
        {
          donor: "D-2",
          first_name: "Ben",
          employer: "OldCo",
          job: "Teacher",
          custom_note: "Stay",
        },
      ],
      source,
    );

    await expect(r.groupsOf(first.id)).resolves.toEqual({ new: 2 });
    await r.run(first.id);

    const anaId = r.s.people.get(`${r.world.A}/import/${first.id}/row/2`);
    const benId = r.s.people.get(`${r.world.A}/import/${first.id}/row/3`);

    expect(anaId).toBeDefined();
    expect(benId).toBeDefined();

    if (anaId === undefined || benId === undefined) {
      throw new Error("Created people were not recorded");
    }

    const second = await r.plan(
      [
        {
          donor: "D-1",
          first_name: "Ana-Maria",
          employer: "RightCo",
          job: "Nurse",
          custom_note: "Ignored",
        },
        {
          donor: "D-2",
          first_name: "Ben",
          employer: "NewCo",
          job: "Doctor",
          custom_note: "Ignored",
        },
      ],
      source,
    );

    await r.choose(second.id, "employer", "replace");
    await r.choose(second.id, "custom_note", "ignore");
    await r.checkAgain(second.id);

    await expect(r.groupsOf(second.id)).resolves.toEqual({
      fill_in: 1,
      kept: 1,
    });
    await r.run(second.id);

    const ana = r.s.crm.personOf(anaId);
    const ben = r.s.crm.personOf(benId);

    expect(ana.fields.get("first_name")?.value).toBe("Ana");
    expect(ana.fields.get("employer")?.value).toBe("RightCo");
    expect(ana.fields.get("job")?.value).toBe("Nurse");
    expect(ana.fields.get("custom_note")?.value).toBe("Keep");

    expect(ben.fields.get("first_name")?.value).toBe("Ben");
    expect(ben.fields.get("employer")?.value).toBe("NewCo");
    expect(ben.fields.get("job")?.value).toBe("Teacher");
    expect(ben.fields.get("custom_note")?.value).toBe("Stay");

    expect(r.s.crm.people.size).toBe(2);
    expect(
      r.bindings?.saved().map(({ sourceId, target }) => [sourceId, target.id]),
    ).toEqual([
      ["D-1", anaId],
      ["D-2", benId],
    ]);
  });

  it("does not match a created person when the corrected file names another source", async () => {
    const r = await replaceStage(memoryWorld(), { bound: true });
    r.s.answers.revision = (recordId) =>
      `r${r.s.crm.personOf(recordId).version}`;
    r.s.answers.find = () => ({ found: "nobody" });

    const first = await r.plan(
      [{ donor: "D-1", first_name: "Ana", employer: "WrongCo" }],
      { source: { name: "Sitestacker" } },
    );

    await r.run(first.id);

    const anaId = r.s.people.get(`${r.world.A}/import/${first.id}/row/2`);
    expect(anaId).toBeDefined();

    if (anaId === undefined) {
      throw new Error("Created person was not recorded");
    }

    const other = await r.plan(
      [{ donor: "D-1", first_name: "Ana-Maria", employer: "RightCo" }],
      { source: { name: "Other CRM" } },
    );

    await expect(r.groupsOf(other.id)).resolves.toEqual({ new: 1 });
    expect(r.s.crm.personOf(anaId).fields.get("employer")?.value).toBe(
      "WrongCo",
    );
  });
});
