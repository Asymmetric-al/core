import { expect, test } from "vitest";

import { fixture } from "./fixtures";
import { resolveProjection } from "../../../../../packages/api/src/projection/index";

test("includes only related split lines in the count and serialized projections", () => {
  const x = fixture();

  const lines = [
    { amount: 1250, related: true },
    { amount: 9000, related: false },
    { amount: 750, related: true },
  ];

  const admitted = lines.flatMap(({ amount, related }) => {
    const result = resolveProjection({
      ...x,
      row: { ...x.row, amount },
      scope: {
        ...x.scope,
        relationship: {
          kind: "applicable",
          viewerId: "person-a",
          recordId: "record-a",
          related,
        },
      },
    });

    return result.kind === "allowed" ? [result.projection] : [];
  });

  expect({
    count: admitted.length,
    serialized: JSON.stringify(admitted),
  }).toEqual({
    count: 2,
    serialized:
      '[{"display_name":"Ada","amount":1250},{"display_name":"Ada","amount":750}]',
  });
});
