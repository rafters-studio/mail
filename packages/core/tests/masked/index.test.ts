// The masker's rules (RFC 5322 3.4.1) that the scenario does not show: every golden address, the
// fair draw, a taken candidate, a full domain and a domain with masking off.
import { expect, test } from "vite-plus/test";
import { createMasker, type MaskStyle } from "../../src/masked/index.ts";
import { type Directory, domainSchema, mailboxAddressSchema } from "../../src/receive/index.ts";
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

/** A directory where the given locals are taken, counting how often it is asked. */
function taking(taken: (local: string) => boolean): Directory & { asked: number } {
  const directory = {
    asked: 0,
    domain: async () => domain,
    address: async (local: string) => {
      directory.asked++;
      return taken(local)
        ? { local, domain: domain.name, mailbox: "m", enabled: true, mask: null }
        : null;
    },
  };
  return directory;
}

/** One address made in a style from this environment. */
function make(env: Parameters<typeof createMasker>[0], style: MaskStyle, masking = true) {
  return createMasker(env)({ mailbox: "m", domain: { ...domain, masking }, style, label: "x" });
}

test.each(
  (["words", "words-digits"] as const).flatMap((form) =>
    (["camel", "underscore", "period"] as const).map((separator) => ({ form, separator })),
  ),
)("three $form/$separator addresses are the goldens", async (style) => {
  const mask = createMasker({ directory: taking(() => false), random: createRandom(), now });
  const made = [];
  for (let i = 0; i < 3; i++) {
    const a = await mask({ mailbox: "m", domain, style, label: `site ${i}` });
    made.push({ local: a.local, shown: a.mask?.shown });
  }
  expect(made).toEqual(goldens[`${style.form}/${style.separator}`]);
});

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

test("five taken candidates throw", async () => {
  const directory = taking(() => true);
  const made = make({ directory, random: createRandom() }, words);
  expect(String(await made.catch((e: unknown) => e))).toBe(goldens["five-collisions"]);
  expect(directory.asked).toBe(5);
});

test("a domain with masking off is refused before the directory is asked", async () => {
  const directory = taking(() => false);
  const made = make({ directory }, words, false);
  expect(String(await made.catch((e: unknown) => e))).toBe(goldens["masking-off"]);
  expect(directory.asked).toBe(0);
});

test("without a random or a clock, an address is still made", async () => {
  const before = Date.now();
  const made = await make({ directory: taking(() => false) }, period);
  expect(mailboxAddressSchema.parse(made)).toEqual(made);
  expect(made.mask?.createdAt.getTime()).toBeGreaterThanOrEqual(before);
  expect(made.mask?.createdAt.getTime()).toBeLessThanOrEqual(Date.now());
});
