import { StudioDrawerDocument } from "../cms-ui/web-studio/shell/studio-drawer-document";

import type { ReactNode } from "react";

export const withOwnEditor =
  <
    Args extends { docID?: number | string; drawerSlug?: string },
    Result extends { Document: ReactNode },
  >(
    render: (args: Args) => Promise<Result>,
  ) =>
  async (args: Args): Promise<Result> => {
    const rendered = await render(args);

    return {
      ...rendered,
      Document: (
        <StudioDrawerDocument drawer={args.drawerSlug} id={args.docID}>
          {rendered.Document}
        </StudioDrawerDocument>
      ),
    };
  };
