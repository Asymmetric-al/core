import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { shownText } from "@asym/lib/cms/public-menu";
import type { MenuPurpose, PublicMenuItem } from "@asym/lib/cms/public-menu";
import { z } from "zod";

import { NAME_MAX_CODE_POINTS } from "../../admin/sites/contract";
import { menuOf } from "../public/menu";
import type { PublishReadClient } from "./reads";

const previewAnswer = z.object({
  data: z.object({
    name: z.string().nullable(),
    host: z.string().nullable(),
    menu: z.json(),
  }),
  error: z.null(),
});

export async function readMenuPreview(
  client: PublishReadClient,
  input: {
    tenantId: string;
    siteId: string;
    body: unknown;
    purpose: MenuPurpose;
  },
): Promise<{
  items: readonly PublicMenuItem[];
  siteName: string | null;
} | null> {
  const body = z.json().safeParse(input.body);

  if (
    !body.success ||
    new TextEncoder().encode(JSON.stringify(body.data)).byteLength >
      budgetLimit("menu.previewBytes")
  ) {
    return null;
  }

  const answer = previewAnswer.safeParse(
    await client.rpc("web_studio_menu_preview", {
      p_tenant_id: input.tenantId,
      p_site_id: input.siteId,
      p_body: body.data,
    }),
  );

  if (!answer.success) {
    return null;
  }

  const { name, host, menu } = answer.data.data;
  const items = menuOf(menu, host ?? "", input.purpose);

  return items && { items, siteName: shownText(name, NAME_MAX_CODE_POINTS) };
}
