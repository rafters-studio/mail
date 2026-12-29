// What a log line says of a failure (FR-MAIL-054): its class, or "unknown" for a value that has none.
import { describe, expect, test } from "vite-plus/test";
import { errorName } from "../src/octets.ts";

describe("errorName", () => {
  test("an Error is named by its class, and its message is left out", () => {
    expect(errorName(new RangeError("jane@example.net"))).toBe("RangeError");
    expect(errorName(new Error("jane@example.net"))).toBe("Error");
  });

  test("a thrown value that is not an Error is unknown", () => {
    for (const thrown of ["jane@example.net", { name: "jane@example.net" }, undefined, null]) {
      expect(errorName(thrown)).toBe("unknown");
    }
  });
});
