// Telling the person of a failure (RFC 5321 6.1, form 01a19de8, Notices): the rules of a notice's text.
import { describe, expect, test } from "vite-plus/test";
import { noticeSubject, providerText } from "../../src/submit/notice.ts";

describe("providerText", () => {
  test("it is cut at the first control character, so a line break cannot supply a reply", () => {
    expect(providerText("no such user\r\n250 Ok")).toBe("no such user");
    expect(providerText("a\tb")).toBe("a");
  });

  test("it is limited to 400 octets, and a character the limit splits is dropped whole", () => {
    expect(providerText("x".repeat(500))).toBe("x".repeat(400));
    expect(providerText(`${"x".repeat(399)}é`)).toBe("x".repeat(399));
  });
});

describe("noticeSubject", () => {
  test("encoded words are decoded, and every control character becomes a space", () => {
    expect(noticeSubject(`=?UTF-8?B?${btoa("one\r\ntwo")}?=`)).toBe("one  two");
    expect(noticeSubject("one\ttwo")).toBe("one two");
  });
});
