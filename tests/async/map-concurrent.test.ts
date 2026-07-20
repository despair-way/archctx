import { describe, expect, it } from "vitest";
import { mapConcurrent } from "../../src/core/async/map-concurrent.js";

describe("mapConcurrent", () => {
  it("returns an empty result without invoking the mapper", async () => {
    let calls = 0;

    const result = await mapConcurrent([], 4, async () => {
      calls += 1;
      return "unexpected";
    });

    expect(result).toEqual([]);
    expect(calls).toBe(0);
  });

  it("preserves input order and supplies the original index", async () => {
    const seen: Array<[string, number]> = [];

    const result = await mapConcurrent(["first", "second", "third"], 3, async (value, index) => {
      seen.push([value, index]);
      await new Promise(resolve => setTimeout(resolve, (2 - index) * 5));
      return `${index}:${value}`;
    });

    expect(result).toEqual(["0:first", "1:second", "2:third"]);
    expect(seen.sort((left, right) => left[1] - right[1])).toEqual([
      ["first", 0],
      ["second", 1],
      ["third", 2]
    ]);
  });

  it("treats non-positive concurrency as one worker", async () => {
    let active = 0;
    let maximumActive = 0;

    await mapConcurrent([1, 2, 3], 0, async value => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active -= 1;
      return value;
    });

    expect(maximumActive).toBe(1);
  });

  it("treats NaN concurrency as one worker", async () => {
    let calls = 0;

    const result = await mapConcurrent(["value"], Number.NaN, async value => {
      calls += 1;
      return value;
    });

    expect(result).toEqual(["value"]);
    expect(calls).toBe(1);
  });
});
