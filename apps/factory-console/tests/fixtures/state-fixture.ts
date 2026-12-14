import { z } from "zod";

import { StateUnavailableError } from "../../src/server/state";
import type { StateDocument, StateReader } from "../../src/server/state";

export const fixtureDocument = z.record(z.string(), z.json());

export type FixtureDocument = z.infer<typeof fixtureDocument>;

type Stored = {
  revision: number;
  value: FixtureDocument;
  lease: { runId: string; live: boolean } | null;
};

export class FixtureState implements StateReader {
  docs = new Map<string, Stored>();
  reads: string[] = [];
  failure: string | null = null;

  set(name: string, value: unknown, lease: Stored["lease"] = null) {
    const previous = this.docs.get(name);
    const revision = (previous?.revision ?? 0) + 1;

    this.docs.set(name, {
      revision,
      value: fixtureDocument.parse(value),
      lease: lease ?? previous?.lease ?? null,
    });

    return revision;
  }

  value(name: string) {
    return this.docs.get(name)?.value ?? null;
  }

  async get(name: string): Promise<StateDocument> {
    this.reads.push(`get ${name}`);

    if (this.failure) {
      throw new StateUnavailableError(this.failure);
    }

    const stored = this.docs.get(name);

    return {
      name,
      revision: stored?.revision ?? 0,
      value: stored ? structuredClone(stored.value) : null,
      lease: stored?.lease ?? null,
    };
  }

  async list(prefix: string): Promise<StateDocument[]> {
    this.reads.push(`list ${prefix}`);

    if (this.failure) {
      throw new StateUnavailableError(this.failure);
    }

    return [...this.docs.entries()]
      .filter(([name]) => name.startsWith(prefix))
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, stored]) => ({
        name,
        revision: stored.revision,
        value: structuredClone(stored.value),
        lease: stored.lease,
      }));
  }
}
