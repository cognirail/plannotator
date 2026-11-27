import { describe, expect, test } from "bun:test";
import { transformPlanInput } from "./external-annotation";

const base = { source: "prd-todolist", type: "COMMENT", text: "do it", originalText: "clause" };

describe("transformPlanInput tags", () => {
  test("keeps valid tags, trimmed", () => {
    const out = transformPlanInput({ ...base, tags: [" 📌 ", "P0"] });
    expect("annotations" in out && out.annotations[0].tags).toEqual(["📌", "P0"]);
  });

  test("omits the key when tags are absent", () => {
    const out = transformPlanInput(base);
    expect("annotations" in out && "tags" in out.annotations[0]).toBe(false);
  });

  test("refuses malformed tags", () => {
    for (const tags of [[], "📌", [""], ["x".repeat(17)], [1], ["a", "b", "c", "d", "e"]]) {
      expect("error" in transformPlanInput({ ...base, tags })).toBe(true);
    }
  });
});
