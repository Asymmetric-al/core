import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import { asServiceWithin } from "../issue-2547/database-world";
import { addBatch, callAs, codeOf } from "../issue-2557/real-world";
import type { Member, RealWorld, Step } from "../issue-2557/real-world";
import { recordIdOf } from "../issue-2561/people";
import { finishedWithHeld } from "../issue-2579/expiry-scenarios";

export const committed = async <Said>(
  client: Client,
  step: (client: Client) => Promise<Said>,
): Promise<Said> => {
  await client.query("begin");
  const answer = await step(client);
  await client.query("commit");

  return answer;
};

export const service =
  (name: string, args: JsonObject): Step =>
  async (client) =>
    await asServiceWithin(client, name, args);

export const confirm =
  (member: Member, id: string, revision: number, plan = 1): Step =>
  async (client) =>
    await callAs(client, member, "confirm_data_import", {
      p_tenant_id: member.tenant,
      p_operation_id: randomUUID(),
      p_import_id: id,
      p_plan_revision: plan,
      p_expected_revision: revision,
      p_may_wait: true,
      p_left_out_fields: [],
    });

export const firstImporter =
  (member: Member, batch?: Parameters<typeof addBatch>[2]): Step =>
  async (client) => {
    await client.query("savepoint batch");

    try {
      return { data: await addBatch(client, member, batch) };
    } catch (error) {
      await client.query("rollback to savepoint batch");

      return { code: codeOf(error), message: "" };
    }
  };

export const heldDecision = async (world: RealWorld) => {
  const { id } = await finishedWithHeld(world);
  const reviewer = world.assignmentOf(world.A);

  const who = {
    p_membership_id: reviewer.assignmentId,
    p_actor_user_id: reviewer.userId,
    p_import_id: id,
    p_plan_revision: 1,
  };

  return {
    open: service("bring_in_held_import_row", {
      ...who,
      p_operation_id: randomUUID(),
      p_probe: false,
      p_items: [
        {
          row_number: 3,
          record_id: recordIdOf("Held3x"),
          prior_request_id: null,
          changes: [],
          household_rows: 0,
          may_replace: false,
        },
      ],
    }),
    stop: (request: string) =>
      service("stop_held_review", { ...who, p_request_id: request }),
  };
};
