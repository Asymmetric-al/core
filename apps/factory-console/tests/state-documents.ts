import { z } from "zod";

import { fixtureDocument } from "./fixtures/state-fixture";
import type { FixtureDocument, FixtureState } from "./fixtures/state-fixture";

export const documentList = z.array(fixtureDocument);

export function storedDocument(
  state: FixtureState,
  name: string,
): FixtureDocument {
  return fixtureDocument.parse(state.value(name));
}

export function editDocument(
  state: FixtureState,
  name: string,
  change: (value: FixtureDocument) => FixtureDocument,
) {
  state.set(name, change(fixtureDocument.parse(state.value(name) ?? {})));
}
