// The word list a masked address draws from.
import { createHash } from "node:crypto";
import { expect, test } from "vite-plus/test";
import { WORDS } from "../../src/masked/words.ts";

test("the word list is the EFF short wordlist 1", () => {
  expect(WORDS).toHaveLength(1296);
  expect(WORDS.filter((word) => !/^[a-z]+(-[a-z]+)?$/.test(word))).toEqual([]);
  expect(createHash("sha256").update(WORDS.join("\n")).digest("hex")).toBe(
    "3680fb8483e03eab3067f20ef8b8848a086006b25981b0df6c8bdc603c4ed55e",
  );
});
