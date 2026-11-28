import { describe, expect, it } from "vitest";
import { isHexColor, parseGroupColors, withGroupColor } from "./groupColors";

describe("groupColors", () => {
  it("accepts only #rrggbb", () => {
    expect(isHexColor("#1d4ed8")).toBe(true);
    expect(isHexColor("#FFF")).toBe(false);
    expect(isHexColor("red")).toBe(false);
    expect(isHexColor("")).toBe(false);
  });

  it("reads the saved map and drops bad entries", () => {
    expect(parseGroupColors('{"Farm":"#112233","Bad":"nope","":"#000000"}')).toEqual({ Farm: "#112233" });
    expect(parseGroupColors("")).toEqual({});
    expect(parseGroupColors(undefined)).toEqual({});
    expect(parseGroupColors("[1]")).toEqual({});
    expect(parseGroupColors("{broken")).toEqual({});
  });

  it("sets, changes and clears the color of one group without touching the others", () => {
    const one = withGroupColor("", "Farm", "#112233");
    expect(JSON.parse(one)).toEqual({ Farm: "#112233" });
    const two = withGroupColor(one, "Main", "#ABCDEF");
    expect(JSON.parse(two)).toEqual({ Farm: "#112233", Main: "#abcdef" });
    expect(JSON.parse(withGroupColor(two, "Farm", "#445566"))).toEqual({ Farm: "#445566", Main: "#abcdef" });
    expect(JSON.parse(withGroupColor(two, "Farm", null))).toEqual({ Main: "#abcdef" });
  });

  it("refuses a color that is not hex instead of saving garbage", () => {
    expect(JSON.parse(withGroupColor('{"Farm":"#112233"}', "Farm", "javascript"))).toEqual({});
  });
});
