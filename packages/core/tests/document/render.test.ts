// The two renderings of one document (research 01a194af): the markup every client keeps, and the
// text that says the same.
import { expect, test } from "vite-plus/test";
import type { Doc } from "../../src/document/index.ts";
import { toHtml, toText } from "../../src/document/render.ts";

const page = { lang: "he", dir: "rtl", title: 'A "title" & more' } as const;
const quoted = [{ p: ["One."] }, { p: ["Two."] }];
const doc: Doc = [
  { p: ["Three ", { em: ["things"] }, ", one ", { strong: ["important"] }, ":", { br: true }] },
  {
    ul: [
      ["the ", { a: "guide", href: "https://rafters.studio/docs?a=1&b=2" }],
      [{ a: "https://rafters.studio", href: "https://rafters.studio" }],
    ],
  },
  { quote: { attribution: "On Monday, Ann <ann@example.org> wrote:", blocks: quoted } },
  { forward: { header: ["From: Ann <ann@example.org>", "Subject: Hi"], blocks: quoted } },
];

test("the HTML declares its language, direction and colour schemes, its title escaped", () => {
  const html = toHtml(doc, page);
  expect(html).toContain('<html lang="he" dir="rtl">');
  expect(html).toMatch(
    /<div role="article" aria-label="A &quot;title&quot; &amp; more" lang="he" dir="rtl"/,
  );
  expect(html).toContain('<meta name="color-scheme" content="light dark">');
  expect(html).toContain("<title>A &quot;title&quot; &amp; more</title>");
});

test("the HTML has no style block, table or colour property, and only the closed vocabulary", () => {
  const html = toHtml(doc, page);
  expect(html).not.toMatch(/<style|<table/i);
  expect(html.replace(/border-left:[^;"]*/g, "")).not.toMatch(
    /(^|[;"\s])(color|background)(-[a-z]+)?\s*:/i,
  );
  const inside = html.replace(/^.*?<div role="article"[^>]*>/s, "");
  const tags = new Set([...inside.matchAll(/<\/?([a-z][a-z0-9]*)/g)].map(([, tag]) => tag));
  expect([...tags].sort()).toEqual(
    ["a", "blockquote", "body", "br", "div", "em", "html", "li", "p", "strong", "ul"].sort(),
  );
});

test("a list, emphasis and a link render in the HTML, the link's address escaped", () => {
  expect(toHtml(doc, page)).toContain(
    '<p style="margin:1em 0">Three <em>things</em>, one <strong>important</strong>:<br></p>' +
      '<ul style="margin:1em 0"><li>the <a href="https://rafters.studio/docs?a=1&amp;b=2">guide</a></li>' +
      '<li><a href="https://rafters.studio">https://rafters.studio</a></li></ul>',
  );
});

test("a quote is a gmail_attr line over a gmail_quote blockquote of type cite", () => {
  expect(toHtml(doc, page)).toMatch(
    /<div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Monday, Ann &lt;ann@example\.org&gt; wrote:<br><\/div><blockquote class="gmail_quote" type="cite"[^>]*><p[^>]*>One\.<\/p><p[^>]*>Two\.<\/p><\/blockquote><\/div>/,
  );
});

test("a forward is its separator and header lines in the gmail_attr, and no blockquote", () => {
  expect(toHtml(doc, page)).toMatch(
    /<div dir="ltr" class="gmail_attr">---------- Forwarded message ---------<br>From: Ann &lt;ann@example\.org&gt;<br>Subject: Hi<br><\/div><br><p[^>]*>One\.<\/p><p[^>]*>Two\.<\/p><\/div>/,
  );
});

test("the text says the same: a link's address after its text, once when the text is the address", () => {
  expect(toText(doc)).toBe(
    [
      "Three things, one important:\n",
      "- the guide (https://rafters.studio/docs?a=1&b=2)\n- https://rafters.studio",
      "On Monday, Ann <ann@example.org> wrote:\n> One.\n>\n> Two.",
      "---------- Forwarded message ---------\nFrom: Ann <ann@example.org>\nSubject: Hi\n\nOne.\n\nTwo.\n",
    ].join("\n\n"),
  );
});
