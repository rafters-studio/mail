// The masker's rules (RFC 5322 3.4.1) that the scenario does not show: the fair draw and a
// taken candidate.
import { expect, test } from "vite-plus/test";
import { createMasker, type MaskStyle } from "../../src/masked/index.ts";
import { type Directory, domainSchema } from "../../src/receive/index.ts";
import { createRandom, now } from "../env.ts";
import goldens from "../fixtures/masked.json" with { type: "json" };

const domain = domainSchema.parse({
  name: "rafters.studio",
  postmaster: "mbx-ops",
  catchAll: null,
  masking: true,
});
const period: MaskStyle = { form: "words-digits", separator: "period" };
const words: MaskStyle = { form: "words", separator: "period" };

/** A directory where the given locals are taken. */
const taking = (taken: (local: string) => boolean): Directory => ({
  domain: async () => domain,
  address: async (local) =>
    taken(local) ? { local, domain: domain.name, mailbox: "m", enabled: true, mask: null } : null,
});

/** One address made in a style from this environment. */
function make(env: Parameters<typeof createMasker>[0], style: MaskStyle) {
  return createMasker(env)({ mailbox: "m", domain, style, label: "x" });
}

test("a draw at or above the fair limit is drawn again", async () => {
  let calls = 0;
  const random = (into: Uint8Array<ArrayBuffer>) => into.fill(calls++ % 2 === 0 ? 0xff : 0x00);
  const made = await make({ directory: taking(() => false), random, now }, words);
  expect(made.mask?.shown.split(".")[0]).toBe("acid");
});

test("a candidate already taken is skipped", async () => {
  const [first] = goldens["words-digits/period"];
  const directory = taking((local) => local === first?.local);
  const made = await make({ directory, random: createRandom(), now }, period);
  expect(made.mask).toEqual({ ...goldens["collision-retries"], createdAt: now() });
});
