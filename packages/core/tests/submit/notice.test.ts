// Telling the person of a failure (RFC 5321 6.1, form 01a19de8, Notices): the rules of a notice's text.
import { describe, expect, test } from "vite-plus/test";
import { messageIdSchema } from "../../src/message-id/index.ts";
import { binary, readMessage } from "../../src/read/index.ts";
import { noticeSubject, providerText, writeNotice } from "../../src/submit/notice.ts";
import { createRandom, now } from "../env.ts";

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

  test("it is cut to 200 characters", () => {
    expect(noticeSubject("x".repeat(2000))).toBe("x".repeat(200));
    expect(noticeSubject("é".repeat(300))).toBe("é".repeat(200));
  });
});

describe("writeNotice", () => {
  const write = (over: { key?: string; from?: string; what?: string } = {}) =>
    writeNotice({
      key: over.key ?? "hold jane@example.net",
      from: over.from ?? "sean@rafters.studio",
      to: over.from ?? "sean@rafters.studio",
      recipients: ["jane@example.net"],
      what: over.what ?? "550 no such user",
      subject: "Hello",
      random: createRandom(),
      now,
    });

  test("it is from postmaster at the sender's domain, to the sender, naming the recipients and the subject", async () => {
    const read = readMessage(await write());
    expect(read.from).toMatchObject([{ local: "postmaster", domain: "rafters.studio" }]);
    expect(read.to).toMatchObject([{ local: "sean", domain: "rafters.studio" }]);
    expect(read.subject).toBe("Not delivered: Hello");
    const text = binary(await write());
    expect(text).toContain("jane@example.net");
    expect(text).toContain("550 no such user");
  });

  test("a domain's trailing dot is not written", async () => {
    const read = readMessage(await write({ from: "sean@rafters.studio." }));
    expect(read.from).toMatchObject([{ local: "postmaster", domain: "rafters.studio" }]);
    expect(read.to).toMatchObject([{ local: "sean", domain: "rafters.studio" }]);
  });

  test("provider text in it is cut at a line break", async () => {
    const text = binary(await write({ what: "550 first\r\n250 Ok" }));
    expect(text).toContain("550 first");
    expect(text).not.toContain("250 Ok");
  });

  test("its one Message-ID hashes the key, so a retry's notice is the same message and another failure's is not", async () => {
    const read = readMessage(await write());
    expect(read.fields.filter((f) => f.name === "Message-ID")).toHaveLength(1);
    expect(read.messageId).toMatch(/^[0-9a-f]{64}@rafters\.studio$/);
    expect(messageIdSchema.safeParse(read.messageId).success).toBe(true);
    expect(readMessage(await write()).messageId).toBe(read.messageId);
    expect(readMessage(await write({ key: "hold john@example.net" })).messageId).not.toBe(
      read.messageId,
    );
  });

  test("a sender it cannot write to throws, for the caller to log", async () => {
    await expect(write({ from: '"sean"@rafters.studio' })).rejects.toThrow();
  });
});
