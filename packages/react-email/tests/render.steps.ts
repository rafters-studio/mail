// What a developer does with the template plugin (NFR-MAIL-002): the steps of render.feature,
// run against the readers of packages/test-readers.
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { readBack } from "@rafters/mail-test-readers";
import { expect } from "vite-plus/test";
import { testMail } from "../../core/tests/cases.ts";
import { mary, sean } from "../../core/tests/fixtures/people.ts";
import { renderTemplate } from "../src/render.ts";
import { OtpEmail } from "../src/templates/otp-email.tsx";

const feature = await loadFeature(new URL("./render.feature", import.meta.url).pathname);

describeFeature(feature, ({ Scenario }) => {
  Scenario("A template is written as rendered", ({ Given, When, Then }) => {
    let template: typeof OtpEmail;
    let content: Awaited<ReturnType<typeof renderTemplate>>;
    let reads: Awaited<ReturnType<typeof readBack>>;

    Given("the OtpEmail template", () => {
      template = OtpEmail;
    });

    When("the developer renders it with renderTemplate and writes it with compose", async () => {
      content = await renderTemplate(template, {
        code: "482913",
        brandName: "Rafters",
        year: 2026,
      });
      const compose = testMail().compose({ from: sean, to: [mary], subject: "Verify your email" });
      reads = await readBack(compose(content).bytes);
    });

    Then("each reader reads the HTML and the text as the plugin rendered them", () => {
      if (!("html" in content)) throw new Error("renderTemplate returned a document");
      expect(content.html).toContain("482913");
      expect(content.text).toContain("482913");
      for (const [reader, read] of Object.entries(reads)) {
        expect(read.html, reader).toBe(content.html);
        expect(read.text, reader).toBe(content.text);
      }
    });
  });
});
