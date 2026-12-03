import { describe, expect, it } from "vitest";
import { parseRange } from "../src/range";

describe("parseRange", () => {
  it.each([
    [null, { kind: "full" }],
    ["bytes=0-", { kind: "partial", offset: 0, length: 1000 }],
    ["bytes=100-199", { kind: "partial", offset: 100, length: 100 }],
    ["bytes=900-5000", { kind: "partial", offset: 900, length: 100 }],
    ["bytes=-100", { kind: "partial", offset: 900, length: 100 }],
    ["bytes=-5000", { kind: "partial", offset: 0, length: 1000 }],
    ["bytes=1000-", { kind: "unsatisfiable" }],
    ["bytes=5000-6000", { kind: "unsatisfiable" }],
    ["bytes=-0", { kind: "unsatisfiable" }],
    ["bytes=200-100", { kind: "full" }],
    ["bytes=0-1,5-9", { kind: "full" }],
    ["items=0-1", { kind: "full" }],
    ["bytes=-", { kind: "full" }],
  ])("%s", (header, expected) => {
    expect(parseRange(header, 1000)).toEqual(expected);
  });
});
