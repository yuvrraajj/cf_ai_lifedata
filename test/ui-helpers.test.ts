import { describe, expect, it } from "vitest";
import { extent, linePath, linearScale, niceMax, ticks } from "../src/ui/charts/scale.js";
import { formatValue, minutes } from "../src/ui/format.js";
import { describeCorrelation } from "../src/ui/views/insights.js";

describe("chart scales", () => {
  it("maps a domain onto pixel space, including inverted ranges", () => {
    const y = linearScale([0, 100], [200, 0]);
    expect(y(0)).toBe(200);
    expect(y(50)).toBe(100);
    expect(linearScale([5, 5], [0, 10])(5)).toBe(0);
  });

  it("rounds maxima to readable steps and spaces ticks evenly", () => {
    expect([niceMax(0), niceMax(7), niceMax(13), niceMax(240), niceMax(8_123)]).toEqual([1, 10, 20, 250, 10_000]);
    expect(ticks(100)).toEqual([0, 25, 50, 75, 100]);
  });

  it("computes padded extents and ignores missing values", () => {
    expect(extent([null, null])).toEqual([0, 1]);
    expect(extent([3, null, 7])).toEqual([0, 10]);
    expect(extent([60, 80], { zero: false })).toEqual([58, 82]);
    expect(extent([70], { zero: false })).toEqual([63, 77]);
  });

  it("breaks the line at missing days rather than drawing through them", () => {
    expect(linePath([1, 2, null, 4], (i) => i * 10, (v) => v)).toBe("M0.0,1.0L10.0,2.0M30.0,4.0");
    expect(linePath([null], (i) => i, (v) => v)).toBe("");
  });
});

describe("display formatting", () => {
  it("formats canonical units for people", () => {
    expect(formatValue(null, "count")).toBe("—");
    expect(formatValue(1500, "m")).toBe("1.5 km");
    expect(formatValue(800, "m")).toBe("800 m");
    expect(formatValue(72, "count/min")).toBe("72 bpm");
    expect(formatValue(69.53, "kg")).toBe("69.5 kg");
    expect(minutes(452)).toBe("7h 32m");
    expect(minutes(45)).toBe("45m");
  });

  it("describes correlation strength without implying cause", () => {
    expect(describeCorrelation(0.1)).toBe("No clear relationship");
    expect(describeCorrelation(-0.5)).toBe("Moderate negative relationship");
    expect(describeCorrelation(0.85)).toBe("Strong positive relationship");
  });
});
