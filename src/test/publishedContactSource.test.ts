import { describe, expect, it } from "vitest";
import { publishedSourceMatchesOrganization } from "../../server/contactEnrichment.ts";

describe("published-contact source ownership", () => {
  it("accepts only an HTTPS official organization host", () => {
    expect(publishedSourceMatchesOrganization("https://www.example.org/staff", "example.org")).toBe(true);
    expect(publishedSourceMatchesOrganization("http://example.org/staff", "example.org")).toBe(false);
    expect(publishedSourceMatchesOrganization("https://directory.example/staff", "example.org")).toBe(false);
  });
});
