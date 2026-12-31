// The page around a document's HTML (research 01a194af).
import { expect, test } from "vite-plus/test";
import { toHtml } from "../../src/document/render.ts";

test("the HTML declares its language, direction and colour schemes, its title escaped", () => {
  const page = { lang: "he", dir: "rtl", title: 'A "title" & more' } as const;
  const html = toHtml([{ p: ["One."] }], page);
  expect(html).toContain('<html lang="he" dir="rtl">');
  expect(html).toMatch(
    /<div role="article" aria-label="A &quot;title&quot; &amp; more" lang="he" dir="rtl"/,
  );
  expect(html).toContain('<meta name="color-scheme" content="light dark">');
  expect(html).toContain("<title>A &quot;title&quot; &amp; more</title>");
});
