import { createElement, Fragment } from "react";

import type { ReactNode } from "react";

export const withOwnEditor =
  <
    Args extends { docID?: number | string },
    Result extends { Document: ReactNode },
  >(
    render: (args: Args) => Promise<Result>,
  ) =>
  async (args: Args): Promise<Result> => {
    const rendered = await render(args);

    return {
      ...rendered,
      Document: createElement(
        Fragment,
        { key: args.docID ?? "new" },
        rendered.Document,
      ),
    };
  };
