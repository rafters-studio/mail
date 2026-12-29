// The template plugin's rules (form 01a18fda, The template plugin) that the scenario does not show.
import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { expectWithin78, testMail, text } from "../../core/tests/cases.ts";
import { mary, sean } from "../../core/tests/fixtures/people.ts";
import { renderTemplate } from "../src/render.ts";
import { OtpEmail } from "../src/templates/otp-email.tsx";

// The template case: "compose from sean to mary, subject `Verify your email`, content
// `renderTemplate(OtpEmail, { code: "482913", brandName: "Rafters", year: 2026 })`".
const PROPS = { code: "482913", brandName: "Rafters", year: 2026 };
const GOLDEN = readFileSync(new URL("./fixtures/template.expected.eml", import.meta.url), "latin1");

/** The template rendered, which is HTML and text and never a document. */
async function render(props: Parameters<typeof OtpEmail>[0]) {
  const content = await renderTemplate(OtpEmail, props);
  if (!("html" in content)) throw new Error("renderTemplate returned a document");
  return content;
}

test("the template's one-line HTML is written as its golden, in lines of at most 78, CRLF and 7-bit", async () => {
  const content = await render(PROPS);
  expect(content.html).not.toMatch(/[\r\n]/);
  expect(content.html.length).toBeGreaterThan(998);
  const compose = testMail().compose({ from: sean, to: [mary], subject: "Verify your email" });
  const message = text(compose(content));
  expect(message).toBe(GOLDEN);
  expectWithin78(message);
});

test("a template renders the same on any day", async () => {
  const later = await render({ ...PROPS, now: () => new Date("2031-06-15T12:00:00Z") });
  expect(later).toEqual(await render(PROPS));
  expect(later.html).toContain("© 2026");
});

test("the plugin removes React's server-rendering comments", async () => {
  const { html } = await render(PROPS);
  expect(html).not.toMatch(/<!--(\$[?!]?|\/\$|[a-z]+|\s*)-->/);
});
