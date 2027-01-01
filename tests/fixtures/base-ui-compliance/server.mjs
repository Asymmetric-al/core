import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import tailwind from "@tailwindcss/postcss";
import react from "@vitejs/plugin-react";

import {
  copyMaplibreWorkerAssets,
  resolveMaplibreDistDir,
} from "../../../scripts/copy-maplibre-worker-assets.mjs";

const fixtureDirectory = fileURLToPath(new URL(".", import.meta.url));
const port = Number(process.argv[2] || 5198);

if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error(`The fixture port must be 1-65535, not ${process.argv[2]}`);
}

const repositoryRoot = path.resolve(fixtureDirectory, "../../..");

// Stub ids use forward slashes so a stub aliased from a workspace import and the
// same stub imported relatively by an entry stay one module on Windows too.
const fixturePath = (file) =>
  path.resolve(fixtureDirectory, file).replaceAll("\\", "/");

const outputDirectory = path.resolve(
  repositoryRoot,
  "test-results/base-ui-compliance/assets",
);

const cssPath = path.resolve(repositoryRoot, "packages/ui/styles/globals.css");
const compiledCssPath = path.resolve(outputDirectory, "globals.css");

// Use the repository's installed dependency graph without adding another Vite or PostCSS version.
// Resolved paths become file URLs so the ESM loader accepts Windows drive paths.
const vitestRequire = createRequire(import.meta.resolve("vitest"));

const { build, preview } = await import(
  pathToFileURL(vitestRequire.resolve("vite")).href
);

const postcssRequire = createRequire(
  import.meta.resolve("@tailwindcss/postcss"),
);

const { default: postcss } = await import(
  pathToFileURL(postcssRequire.resolve("postcss")).href
);

await mkdir(outputDirectory, { recursive: true });

const compiled = await postcss([tailwind()]).process(
  await readFile(cssPath, "utf-8"),
  { from: cssPath },
);

await writeFile(compiledCssPath, compiled.css);

const buildDirectory = path.resolve(outputDirectory, "dist");

await build({
  configFile: false,
  envDir: false,
  root: fixtureDirectory,
  cacheDir: path.resolve(outputDirectory, "vite-cache"),
  plugins: [
    {
      name: "base-ui-compliance-boundaries",
      enforce: "pre",
      resolveId(source, importer) {
        if (source === "virtual:base-ui-styles") {
          return compiledCssPath;
        }

        const workspaceFile = importer?.replaceAll("\\", "/");

        if (
          (source === "@asym/lib/mission-control/context" &&
            [
              "/admin/app/(app)/settings/page-client.tsx",
              "/mission-control/components/tiles/tile-card.tsx",
            ].some((file) => workspaceFile?.endsWith(file))) ||
          (source === "@payloadcms/ui" &&
            workspaceFile?.includes("/admin/src/cms-ui/web-studio/"))
        ) {
          return fixturePath("admin-shell-runtime-stub.tsx");
        }

        if (
          source === "next/navigation" &&
          workspaceFile?.endsWith("/admin/src/cms-ui/web-studio/routing.ts")
        ) {
          return fixturePath("admin-shell-runtime-stub.tsx");
        }

        if (
          source === "next/navigation" &&
          workspaceFile?.endsWith("/packages/auth/tenant-navigation.tsx")
        ) {
          return fixturePath("tenant-navigation-router-stub.ts");
        }

        // The fixture consumes the same public adapter as the UI workspace.
        // Resolve from that owner without adding unused root dependencies.
        if (
          source === "nuqs/adapters/react" &&
          workspaceFile?.endsWith("/ui-utilities-main.tsx")
        ) {
          return this.resolve(
            source,
            path.resolve(repositoryRoot, "packages/ui/index.ts"),
            { skipSelf: true },
          );
        }

        const usesAnalytics = workspaceFile?.endsWith(
          "/missionary/app/analytics/page-client.tsx",
        );

        if (
          source === "@asym/lib/hooks" &&
          (workspaceFile?.endsWith(
            "/donor/components/donor-portal-header.tsx",
          ) ||
            workspaceFile?.endsWith(
              "/missionary/components/sidebar-account-menu.tsx",
            ))
        ) {
          return fixturePath("donor-auth-stub.ts");
        }

        if (
          source === "@asym/lib/hooks" &&
          workspaceFile?.endsWith("/missionary/components/app-sidebar.tsx")
        ) {
          return fixturePath("donor-portal-stub.ts");
        }

        if (
          source === "@asym/lib/hooks/use-task-recovery" &&
          workspaceFile?.endsWith(
            "/missionary/app/_providers/missionary-layout-shell.tsx",
          )
        ) {
          return fixturePath("donor-portal-stub.ts");
        }

        const missionarySidebarOrSearch =
          workspaceFile?.endsWith(
            "/apps/missionary/components/app-sidebar.tsx",
          ) ||
          workspaceFile?.endsWith(
            "/apps/missionary/components/navigation-search.tsx",
          );

        if (
          ((source === "./resources-offered" ||
            source === "@asym/database/hooks/check-in") &&
            missionarySidebarOrSearch) ||
          (source === "./own-support-data" &&
            (missionarySidebarOrSearch ||
              workspaceFile?.endsWith(
                "/apps/missionary/components/app-shell.tsx",
              )))
        ) {
          return fixturePath("donor-portal-stub.ts");
        }

        if (
          source === "./starting-guide-data" &&
          workspaceFile?.endsWith("/missionary/components/app-sidebar.tsx")
        ) {
          return fixturePath("donor-portal-stub.ts");
        }

        if (
          source === "@asym/database/hooks" &&
          (workspaceFile?.endsWith(
            "/donor/components/donor-portal-header.tsx",
          ) ||
            workspaceFile?.endsWith("/missionary/components/app-sidebar.tsx"))
        ) {
          return fixturePath("donor-portal-stub.ts");
        }

        if (source === "@asym/lib/hooks" && usesAnalytics) {
          return fixturePath("analytics-metrics-stub.ts");
        }

        if (source === "next/dynamic" && usesAnalytics) {
          return fixturePath("analytics-chart-stub.ts");
        }

        if (
          source === "next/dynamic" &&
          workspaceFile?.endsWith("/reports/reports-charts.tsx")
        ) {
          return fixturePath("reports-dynamic-stub.tsx");
        }

        const usesTaskToolbarHooks =
          workspaceFile?.endsWith("/missionary/app/tasks/page-client.tsx") ||
          workspaceFile?.endsWith("/missionary/app/donors/donor-tasks.tsx") ||
          workspaceFile?.endsWith("/missionary/components/task-dialog.tsx");

        if (source === "@asym/lib/hooks" && usesTaskToolbarHooks) {
          return fixturePath("task-toolbar-hooks-stub.ts");
        }

        const usesMissionaryLayout = workspaceFile?.endsWith(
          "/missionary/app/_providers/missionary-layout-shell.tsx",
        );

        const sharedAliasPrefix = `${path.resolve(repositoryRoot, "packages/ui")}/`;

        if (
          usesMissionaryLayout &&
          (source.startsWith("@/") || source.startsWith(sharedAliasPrefix))
        ) {
          return this.resolve(
            path.resolve(
              repositoryRoot,
              "apps/missionary",
              source.startsWith("@/")
                ? source.slice(2)
                : source.slice(sharedAliasPrefix.length),
            ),
            importer,
            { skipSelf: true },
          );
        }

        const usesWorkspaceSession = [
          "/donor/components/donor-portal-header.tsx",
          "/missionary/components/app-header.tsx",
          "/missionary/components/sidebar-account-menu.tsx",
          "/ui/hooks/retained-draft.tsx",
        ].some((file) => workspaceFile?.endsWith(file));

        if (source === "@asym/auth/client-session" && usesWorkspaceSession) {
          return fixturePath("workspace-session-stub.ts");
        }

        if (
          source === "next/navigation" &&
          (workspaceFile?.endsWith(
            "/donor/components/donor-portal-header.tsx",
          ) ||
            usesMissionaryLayout ||
            workspaceFile?.endsWith("/missionary/components/app-sidebar.tsx") ||
            workspaceFile?.endsWith("/missionary/components/app-shell.tsx") ||
            workspaceFile?.endsWith(
              "/missionary/components/navigation-search.tsx",
            ))
        ) {
          return fixturePath("workspace-navigation-stub.ts");
        }

        if (
          source === "@asym/env" &&
          (workspaceFile?.endsWith("/view-transitions/flags.ts") ||
            workspaceFile?.endsWith("/config/site-client.ts"))
        ) {
          return fixturePath("view-transition-env-stub.ts");
        }

        if (
          source === "@asym/lib/view-transitions" &&
          importer?.replaceAll("\\", "/").endsWith("/primitives/page-shell.tsx")
        ) {
          return fixturePath("support-navigation-stub.ts");
        }

        if (
          source === "@asym/api/admin/support/loaders" &&
          importer?.replaceAll("\\", "/").endsWith("/support/tickets/page.tsx")
        ) {
          return fixturePath("support-loader-stub.ts");
        }

        if (
          workspaceFile?.match(
            /\/((ConversationAssigneeMenu|ReportFilters|ReportScopeSelect)\.tsx|use-report-scope\.ts)$/,
          ) &&
          /\/(use-assignable-support-agents|use-support-agents|use-support-mutations|use-support-inbox-settings|use-support-labels|current-agent|report-state)$/.test(
            source,
          )
        ) {
          return fixturePath("support-layout-stubs.ts");
        }

        if (
          workspaceFile?.endsWith("/toolbar/LabelFilter.tsx") &&
          (source === "../../hooks/use-support-labels" ||
            source === "../labels/LabelManagerDialog")
        ) {
          return fixturePath("support-layout-stubs.ts");
        }

        if (
          workspaceFile?.endsWith("/labels/LabelsSettingsPanel.tsx") &&
          (source === "../../../hooks/use-support-labels" ||
            source === "../../../hooks/use-support-mutations")
        ) {
          return fixturePath("support-layout-stubs.ts");
        }

        if (
          workspaceFile?.match(
            /\/views\/(SavedViewsBar|SaveViewDialog|DeleteSavedViewConfirm)\.tsx$/,
          ) &&
          (source === "../../hooks/use-support-saved-views" ||
            source === "../../hooks/use-support-mutations" ||
            source === "../../lib/route-state")
        ) {
          return fixturePath("support-layout-stubs.ts");
        }

        if (
          workspaceFile?.endsWith("/macros/RunMacroPopover.tsx") &&
          (source === "../../hooks/use-support-macros" ||
            source === "../../hooks/use-support-mutations" ||
            source === "../../lib/current-agent")
        ) {
          return fixturePath("support-layout-stubs.ts");
        }

        if (
          workspaceFile?.endsWith("/macros/MacroPreviewLine.tsx") &&
          (source === "../../hooks/use-support-agents" ||
            source === "../../hooks/use-support-canned-responses" ||
            source === "../../hooks/use-support-labels")
        ) {
          return fixturePath("support-layout-stubs.ts");
        }

        // The Support composer fixture signs in one user, whom the real
        // current-agent hook matches to a seeded agent by email.
        if (
          source === "@asym/lib/mission-control/context" &&
          workspaceFile?.endsWith("/support-hub/lib/current-agent.ts")
        ) {
          return fixturePath("support-composer-identity-stub.ts");
        }

        // This real form's mutation stub records the submitted
        // value for assertions without issuing a request to an application API.
        if (
          source === "../../hooks/use-support-mutations" &&
          importer?.replaceAll("\\", "/").endsWith("/labels/LabelForm.tsx")
        ) {
          return fixturePath("label-mutation-stub.ts");
        }
      },
    },
    react(),
  ],
  resolve: {
    alias: {
      "@/features/mission-control": path.resolve(
        repositoryRoot,
        "apps/admin/features/mission-control",
      ),
      "@/lib/donor-display": path.resolve(
        repositoryRoot,
        "apps/donor/lib/donor-display.ts",
      ),
      "@/lib/value-guards": path.resolve(
        repositoryRoot,
        "apps/admin/lib/value-guards",
      ),
      "@/lib/detached": path.resolve(repositoryRoot, "apps/admin/lib/detached"),
      "@/app/(app)/settings/editor-parts": path.resolve(
        repositoryRoot,
        "apps/admin/app/(app)/settings/editor-parts",
      ),
      "@": path.resolve(repositoryRoot, "packages/ui"),
    },
    dedupe: ["react", "react-dom"],
  },
  css: { postcss: { plugins: [] } },
  logLevel: "warn",
  build: {
    outDir: buildDirectory,
    emptyOutDir: true,
    target: "esnext",
    rolldownOptions: {
      input: {
        main: path.resolve(fixtureDirectory, "index.html"),
        modernization: path.resolve(fixtureDirectory, "modernization.html"),
        pdfModernization: path.resolve(
          fixtureDirectory,
          "pdf-modernization.html",
        ),
        uiUtilities: path.resolve(fixtureDirectory, "ui-utilities.html"),
        kanban: path.resolve(fixtureDirectory, "kanban.html"),
        support: path.resolve(fixtureDirectory, "support.html"),
        supportComposer: path.resolve(
          fixtureDirectory,
          "support-composer.html",
        ),
        workspace: path.resolve(fixtureDirectory, "workspace.html"),
        taskToolbar: path.resolve(fixtureDirectory, "task-toolbar.html"),
        adminAvailability: path.resolve(
          fixtureDirectory,
          "admin-availability.html",
        ),
        adminShell: path.resolve(fixtureDirectory, "admin-shell.html"),
        reports: path.resolve(fixtureDirectory, "reports.html"),
        receivingMail: path.resolve(fixtureDirectory, "receiving-mail.html"),
        supportAddress: path.resolve(fixtureDirectory, "support-address.html"),
      },
      onwarn(warning, warn) {
        // Every imported component runs in this client-only fixture. The bundler can
        // safely omit Next's module boundary directive, while other warnings remain visible.
        if (
          warning.code === "MODULE_LEVEL_DIRECTIVE" &&
          warning.message.includes('"use client"')
        ) {
          return;
        }

        warn(warning);
      },
    },
  },
});

copyMaplibreWorkerAssets({
  distDir: resolveMaplibreDistDir(
    path.resolve(repositoryRoot, "packages/ui/package.json"),
  ),
  publicDir: buildDirectory,
});

// Serve only the completed bundle: a fresh run cannot race dev dependency
// optimization or reload another test's page when a dependency is discovered.
const server = await preview({
  configFile: false,
  envDir: false,
  root: fixtureDirectory,
  build: { outDir: buildDirectory },
  preview: { host: "127.0.0.1", port, strictPort: true },
});

console.log(`Base UI compliance fixture: http://127.0.0.1:${port}`);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    server.httpServer.close(() => process.exit(0));
  });
}
