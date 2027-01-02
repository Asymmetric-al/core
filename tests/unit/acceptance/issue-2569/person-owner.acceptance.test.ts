import { randomUUID } from "node:crypto";

import { prepareSourceBinding } from "../../../../packages/api/src/admin/imports-migration/source-bindings";
import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { ownerDoubles, PEOPLE_FIELDS } from "../issue-2557/harness";
import { boundSources, directory } from "./people";
import {
  describePersonContract,
  OTHER_SYSTEM,
  SYSTEM,
} from "./person-contract";

describePersonContract("#2569 the double of the People owner", () => {
  const bindings = boundSources();
  const doubles = ownerDoubles(bindings.owners);
  const known = directory(doubles);
  const { id: namespaceId, namespace } = bindings.addNamespace(bindings.A);
  const elsewhere = bindings.addNamespace(bindings.B);

  const systems = new Map([
    [SYSTEM, namespaceId],
    [
      OTHER_SYSTEM,
      bindings.addNamespace(bindings.A, { sourceSystem: OTHER_SYSTEM }).id,
    ],
  ]);

  const memberOf = (tenantId: string) => ({
    tenantId: identifier(tenantId),
    personId: identifier(randomUUID()),
  });

  const stranger = memberOf(bindings.B);

  doubles.offer([
    ...PEOPLE_FIELDS,
    {
      key: "list",
      label: "List",
      cardinality: "multiple",
      kind: "list",
      required: false,
    },
  ]);

  doubles.answers.mayRestore = (viewer) => viewer !== stranger.personId;
  doubles.answers.sight = (_, viewer) =>
    viewer === stranger.personId
      ? { sight: "hidden" }
      : { sight: "seen", label: "Ana", now: [] };

  const source = (sourceId: string, sourceSystem = SYSTEM) => ({
    namespace: { ...namespace, sourceSystem },
    recordFamily: "person",
    sourceId,
  });

  return {
    owner: doubles.owners,
    subject: memberOf(bindings.A),
    elsewhere: stranger,
    prepare: async (
      { tenantId, personId: actorId },
      sourceId,
      runId,
      sourceSystem = SYSTEM,
    ) => {
      const prepared = await prepareSourceBinding(
        bindings,
        { tenantId, actorId, runId },
        {
          namespaceId:
            tenantId === bindings.A
              ? (systems.get(sourceSystem) ?? "")
              : elsewhere.id,
          recordFamily: "person",
          sourceId,
          bindingRole: "person_1",
        },
      );

      if (prepared.outcome === "refused") {
        throw new Error(prepared.code);
      }

      return prepared.binding;
    },
    people: async () => await Promise.resolve(doubles.living()),
    bindings: async () =>
      await Promise.resolve(
        bindings
          .saved()
          .map(
            ({
              namespace: { sourceSystem },
              recordFamily,
              sourceId,
              bindingRole,
              target,
              actorId,
              runId,
            }) => ({
              sourceSystem,
              recordFamily,
              sourceId,
              bindingRole,
              personId: target.id,
              actorId,
              runId,
            }),
          ),
      ),
    knownOf: async (personId) => {
      const { details, restrictions } = doubles.crm.personOf(personId);

      return await Promise.resolve({
        details: details.length,
        restrictions: restrictions.size,
      });
    },
    addKnown: async (firstName, email) =>
      await Promise.resolve(known.add(firstName, email)),
    shareMailbox: async (email) => {
      await Promise.resolve();
      known.share(email);
    },
    bind: async (
      sourceId,
      personId,
      bindingRole = "person_1",
      sourceSystem = SYSTEM,
    ) => {
      await bindings.owners.bindingCommand.record({
        ...source(sourceId, sourceSystem),
        bindingRole,
        target: { kind: "person", id: personId },
        actorId: randomUUID(),
        runId: randomUUID(),
      });
    },
    merge: async (personId, survivorId) => {
      await Promise.resolve();
      bindings.merge(
        bindings.A,
        { kind: "person", id: personId },
        { kind: "person", id: survivorId },
      );
    },
    protect: async (personId, how) => {
      await Promise.resolve();
      const isThem = (id: string) => id === personId;

      if (how === "hidden") {
        doubles.answers.sight = (id) =>
          isThem(id)
            ? { sight: "hidden" }
            : { sight: "seen", label: "Ana", now: [] };
      } else {
        doubles.answers[how] = isThem;
      }
    },
    archive: async (personId, by) => {
      await Promise.resolve();
      doubles.crm.archive(personId, by);
    },
    isArchived: async (personId) =>
      await Promise.resolve(doubles.crm.archived.has(personId)),
    eraseSource: async (sourceId) => {
      await Promise.resolve();
      bindings.erase(source(sourceId));
    },
    erasePerson: async (personId) => {
      await Promise.resolve();
      doubles.erase(personId);
      bindings.eraseTarget(bindings.A, { kind: "person", id: personId });
    },
    breakNextBinding: () => {
      bindings.breakNextBinding();
    },
    breakNextPerson: () => {
      doubles.breakNextPerson();
    },
    breakNextRestriction: () => {
      doubles.breakNextRestriction();
    },
    endAuthority: async () => {
      await Promise.resolve();
      const lost = () => ({ outcome: "authority_lost" }) as const;
      doubles.answers.next = lost;
      doubles.answers.mayRestore = () => false;
      doubles.crm.hooks.answer = lost;
    },
  };
});
