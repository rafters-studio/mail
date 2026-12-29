import { describe, expect, test } from "vite-plus/test";
import { canonicalLocal, domainName, recipient } from "../../src/receive/index.ts";

describe("recipient", () => {
  test.each([
    ["sean@rafters.studio", { local: "sean", tag: null, domain: "rafters.studio" }],
    ["S.e.a.n@Rafters.Studio", { local: "sean", tag: null, domain: "rafters.studio" }],
    [
      "se.an+receipts.2026@rafters.studio",
      { local: "sean", tag: "receipts.2026", domain: "rafters.studio" },
    ],
    ["sean+@rafters.studio", { local: "sean", tag: null, domain: "rafters.studio" }],
    ['"A.B+c"@rafters.studio', { local: '"a.b+c"', tag: null, domain: "rafters.studio" }],
    ['"a@b"@rafters.studio', { local: '"a@b"', tag: null, domain: "rafters.studio" }],
    ["postmaster", { local: "postmaster", tag: null, domain: null }],
    ["sean@rafters.studio:25", { local: "sean", tag: null, domain: null }],
  ])("%s", (address, expected) => {
    expect(recipient(address)).toEqual(expected);
  });
});

describe("canonicalLocal", () => {
  test.each([
    ["Sean", "sean"],
    ["S.e.a.n", "sean"],
    ["se.an+Lists.2026", "sean+lists.2026"],
    ['"A.B+c"', '"a.b+c"'],
  ])("%s is %s", (text, expected) => {
    expect(canonicalLocal(text)).toBe(expected);
  });
});

describe("domainName", () => {
  test.each(["exemplé.fr", "EXEMPLÉ.FR", "xn--exempl-gva.fr", "xn--exempl-gva.fr."])(
    "%s is one name",
    (name) => {
      expect(domainName(name)).toBe("xn--exempl-gva.fr");
    },
  );

  test.each(["rafters.studio:25", "[192.0.2.1]", "192.0.2.1", "0x7f.1", ".", "", "a b.org"])(
    "%s is no domain",
    (name) => {
      expect(domainName(name)).toBeNull();
    },
  );
});
