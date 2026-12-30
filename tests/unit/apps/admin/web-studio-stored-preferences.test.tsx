// @vitest-environment jsdom

import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useDocumentInfo } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import { createPreferenceSender } from "../../../../apps/admin/src/cms-ui/web-studio/preferences/stored-preferences";
import {
  closeStudio,
  connectStudio,
  DOC,
  openStudioEditor,
  pass,
  typeUntilSaved,
} from "./web-studio-payload-editor";

const LAYOUT = `collection-pages-${DOC}`;
const WORKSPACE = "web-studio.pages.documentWorkspace";

let network: ReturnType<typeof connectStudio>;

beforeEach(() => {
  network = connectStudio();
});

afterEach(closeStudio);

function Sections() {
  const { setDocFieldPreferences } = useDocumentInfo();

  return ["intro", "story", "team"].map((name) => (
    <button
      key={name}
      type="button"
      onClick={() => setDocFieldPreferences(name, { collapsed: ["1"] })}
    >
      Collapse {name}
    </button>
  ));
}

async function press(name: string, place = within(document.body)) {
  fireEvent.click(place.getByRole("button", { name }));
  await pass(500);
}

const collapsed = (...names: string[]) => ({
  fields: Object.fromEntries(names.map((name) => [name, { collapsed: ["1"] }])),
});

describe("choices Payload stores for a person", () => {
  it("keeps the others when the first read of them was lost", async () => {
    network.preferences.set(LAYOUT, collapsed("hero"));
    network.losesPreferences = true;
    await openStudioEditor({ summaryField: <Sections /> });
    await typeUntilSaved(network, "One");
    expect(network.saves).toHaveLength(1);

    network.losesPreferences = false;
    await press("Collapse intro");
    expect(network.preferences.get(LAYOUT)).toEqual(collapsed("hero", "intro"));
  });

  it("adds a choice made without a connection to the others with the next ones", async () => {
    network.preferences.set(LAYOUT, collapsed("hero"));
    network.losesPreferences = true;
    await openStudioEditor({ summaryField: <Sections /> });
    await press("Collapse intro");
    expect(network.preferences.get(LAYOUT)).toEqual(collapsed("hero"));

    network.losesPreferences = false;
    fireEvent.click(screen.getByRole("button", { name: "Collapse story" }));
    await press("Collapse team");
    expect(network.preferences.get(LAYOUT)).toEqual(
      collapsed("hero", "intro", "story", "team"),
    );
  });

  it("never reports a choice as stored that could not be added", async () => {
    const sent: string[] = [];
    const answers = [Response.error(), new Response("<html></html>")];
    const choose = createPreferenceSender();

    const send = async ({ body, method = "GET" }: RequestInit = {}) => {
      sent.push(`${method} ${await new Response(body).text()}`.trim());

      return answers.shift() ?? Response.json({ value: { hero: true } });
    };

    const add = async () =>
      await choose("nav", "POST", send, {
        body: JSON.stringify({ value: { intro: true } }),
        method: "POST",
      });

    await choose("nav", "GET", send);
    await expect(add()).rejects.toThrow("could not be read");
    expect(sent).toEqual(["GET", "GET"]);

    expect((await add()).ok).toBe(true);
    expect(sent.slice(2)).toEqual([
      "GET",
      'POST {"value":{"hero":true,"intro":true}}',
    ]);
  });

  it("asks again before the workspace settings can be changed", async () => {
    network.preferences.set(WORKSPACE, {
      inspectorOpen: false,
      showSlugChip: true,
    });
    network.losesPreferences = true;
    await openStudioEditor();
    await press("Workspace settings");
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("alert").textContent).toBe(
      "Your preferences couldn’t load. Check your connection and try again.",
    );
    expect(dialog.queryByRole("switch")).toBeNull();

    network.losesPreferences = false;
    await press("Try again", dialog);
    expect(dialog.getByRole("switch", { name: "Inspector" }).ariaChecked).toBe(
      "false",
    );
    fireEvent.click(dialog.getByRole("switch", { name: "Slug" }));
    await press("Save preferences", dialog);
    expect(network.preferences.get(WORKSPACE)).toEqual({
      inspectorOpen: false,
      showSlugChip: false,
    });
  });
});
