// The feature files of NFR-MAIL-001, 003 and 004, and the criteria their step files run from them.
import { loadFeature } from "@amiceli/vitest-cucumber";

/** The feature file <id>.feature, beside the step file that runs it. */
export const feature = (id: string) =>
  loadFeature(new URL(`./${id}.feature`, import.meta.url).pathname);

/** Selects the scenarios tagged with these criterion ids. */
export const owns = (...ids: string[]) => ({ includeTags: ids.map((id) => `criterion-${id}`) });
