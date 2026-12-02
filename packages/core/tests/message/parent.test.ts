// What of a parent's document is quoted (form 01a18fda, Replies and forwards).
import { expect, test } from "vite-plus/test";
import { quotable } from "../../src/message/parent.ts";

test("a link mail would not write is quoted as its text", () => {
  expect(quotable([{ p: [{ a: "Call us", href: "tel:+15551234" }] }])).toEqual([
    { p: ["Call us (tel:+15551234)"] },
  ]);
});

test("a link mail would write is quoted as a link", () => {
  const doc = [{ ul: [[{ em: [{ a: "the guide", href: "https://rafters.studio/docs" }] }]] }];
  expect(quotable(doc)).toEqual(doc);
});
