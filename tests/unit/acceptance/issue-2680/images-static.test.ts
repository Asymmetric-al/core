import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const runtimeRows = (app: string, path: string) =>
  read("docs/guides/architecture/runtime-map.md")
    .split("\n")
    .filter((row) =>
      new RegExp(`^\\|\\s*${app}\\s*\\|\\s*\`${path}\`\\s*\\|`).test(row),
    );

describe("WP7 2a: the missionary's editor uploads move to custody and its update images go through custody", () => {
  it("requires the request tenant and approved audience inside both privileged read helpers", () => {
    const migration = read(
      "supabase/migrations/20261129070000_wp7_2a_images.sql",
    );
    for (const name of [
      "media_asset_candidates",
      "post_comment_author_names",
    ]) {
      const body = migration
        .split(`CREATE FUNCTION authz.${name}(`)[1]
        ?.split("$$;")[0];
      expect(body, name).toContain("authz.current_tenant_id()");
      expect(body, name).toContain("private.approved_update_audience(");
    }
    const deletion = migration
      .split("CREATE OR REPLACE FUNCTION tenant_guard.delete_media_asset(")[1]
      ?.split("$$;")[0];
    expect(deletion).toContain("public.ministry_media_uploads");
  });

  it("the missionary app retires its legacy profile photo route; the donor's photo route and Mission Control's care route stay", () => {
    expect(existsSync("apps/missionary/app/api/upload/image/route.ts")).toBe(
      false,
    );
    expect(
      existsSync("apps/missionary/app/api/upload/editor-image/route.ts"),
    ).toBe(false);
    expect(read("apps/donor/app/api/upload/image/route.ts")).toBe(
      'export { POST } from "@asym/api/upload/image";\n',
    );
    expect(read("apps/admin/app/api/upload/editor-image/route.ts")).toBe(
      'export { adminPOST as POST } from "@asym/api/upload/editor-image";\n',
    );
    const handler = read("packages/api/src/upload/editor-image.ts");
    expect(handler).not.toContain("missionaryPOST");
    expect(read("packages/api/src/editor-images/key.ts")).not.toContain(
      '"feed"',
    );
  });

  it("the missionary app mounts its own upload start and finalize as one-line re-exports of the shared handler", () => {
    expect(read("apps/missionary/app/api/updates/media/start/route.ts")).toBe(
      'export { startPOST as POST } from "@asym/api/media/own-upload";\n',
    );
    expect(
      read("apps/missionary/app/api/updates/media/finalize/route.ts"),
    ).toBe(
      'export { finalizePOST as POST } from "@asym/api/media/own-upload";\n',
    );
    expect(
      JSON.parse(read("packages/api/package.json")).exports[
        "./media/own-upload"
      ],
    ).toBe("./src/media/own-upload.ts");
  });

  it("the runtime map names only the custody routes for missionary images", () => {
    expect(runtimeRows("missionary", "/api/upload/image")).toHaveLength(0);
    expect(runtimeRows("missionary", "/api/upload/editor-image")).toHaveLength(
      0,
    );
    expect(runtimeRows("missionary", "/api/updates/media/start")).toHaveLength(
      1,
    );
    expect(
      runtimeRows("missionary", "/api/updates/media/finalize"),
    ).toHaveLength(1);
  });

  it("Mission Control shows an update's body through PostContent, which withholds every image that is not in custody", () => {
    const moderation = read(
      "apps/admin/app/(app)/feed/content-moderation-page-client.tsx",
    );
    expect(moderation).toContain("<PostContent value={post.content} />");
    expect(moderation).not.toContain("<RichTextViewer value={post.content}");
    const review = read("apps/admin/app/(app)/feed/update-review-controls.tsx");
    expect(review).toContain("<PostContent value={bound.content} />");
    expect(review).not.toContain("RichTextViewer");
  });
});
