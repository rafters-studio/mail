import { readdirSync, readFileSync } from "node:fs";
import { describeFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vite-plus/test";
import { feature, owns } from "../../core/tests/feature.ts";

const FR050 = await feature("FR-MAIL-050");

/** An import statement naming the service layer; a comment that names one is not matched. */
const SERVICE =
  /(?:from|import)\s*\(?\s*["'](?:cloudflare:|@rafters\/mail-cloudflare|[./]+.*packages\/cloudflare)/;

type Manifest = { license?: unknown; files?: unknown; [section: string]: unknown };

describeFeature(
  FR050,
  ({ Scenario }) => {
    Scenario(
      "The package is MIT and stands apart from the service layer",
      ({ Given, When, Then }) => {
        let root: URL;
        let sources: { file: string; text: string }[];
        let manifest: Manifest;
        let license: string;

        Given("the pull request's head", () => {
          root = new URL("../", import.meta.url);
        });

        When("the package's src files, package.json and LICENSE are read", () => {
          const src = new URL("src/", root);
          sources = readdirSync(src, { recursive: true, encoding: "utf8" })
            .filter((file) => file.endsWith(".ts"))
            .map((file) => ({ file, text: readFileSync(new URL(file, src), "utf8") }));
          manifest = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as Manifest;
          license = readFileSync(new URL("LICENSE", root), "utf8");
        });

        Then(
          "no import statement names @rafters/mail-cloudflare, a path into packages/cloudflare or cloudflare:*, the license field is MIT, files lists LICENSE, @rafters/mail-cloudflare appears only under devDependencies, and LICENSE holds the MIT text with Copyright (c) 2026 Sean Silvius",
          () => {
            expect(sources.length).toBeGreaterThan(0);
            for (const { file, text } of sources) expect(SERVICE.test(text), file).toBe(false);
            expect(manifest.license).toBe("MIT");
            expect(manifest.files).toContain("LICENSE");
            const naming = Object.entries(manifest)
              .filter(
                ([, value]) => typeof value === "object" && value !== null && !Array.isArray(value),
              )
              .filter(([, value]) => Object.hasOwn(value as object, "@rafters/mail-cloudflare"))
              .map(([section]) => section);
            expect(naming).toEqual(["devDependencies"]);
            expect(license.startsWith("MIT License\n")).toBe(true);
            expect(license).toContain("Copyright (c) 2026 Sean Silvius");
            expect(license).toContain(
              "Permission is hereby granted, free of charge, to any person obtaining a copy",
            );
            expect(license).toContain(
              'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND',
            );
          },
        );
      },
    );
  },
  owns("FR-MAIL-050-c16"),
);
