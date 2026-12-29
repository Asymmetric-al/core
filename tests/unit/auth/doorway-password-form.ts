import { JSDOM } from "jsdom";
import { assert, expect } from "vitest";
import { z } from "zod";

export async function readPasswordForm(
  response: Response,
  path: string,
  csrf: string,
  password?: string,
) {
  const { window } = new JSDOM(await response.text());

  try {
    const form = window.document.querySelector("form");
    assert.isNotNull(form);
    expect(form.method).toBe("post");
    expect(form.getAttribute("action")).toBe(path);

    const button = form.querySelector<HTMLButtonElement>(
      "button[type=submit]:enabled",
    );

    assert.isNotNull(button);

    const field = form.querySelector<HTMLInputElement>(
      'input[type="password"]:enabled',
    );

    if (password === undefined) {
      expect(field).toBeNull();
    } else {
      assert.isNotNull(field);
      field.value = password;
    }

    const fields = new URLSearchParams();
    new window.FormData(form, button).forEach((value, name) => {
      fields.append(name, z.string().parse(value));
    });
    expect(fields.get("csrf")).toBe(csrf);

    return fields;
  } finally {
    window.close();
  }
}
