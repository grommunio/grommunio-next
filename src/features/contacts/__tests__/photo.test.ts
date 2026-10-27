import { describe, expect, it } from "vitest";
import { fitSize, isImageFile } from "../photo";

describe("contact photos", () => {
  it("scales large images down and keeps the aspect ratio", () => {
    expect(fitSize(4000, 3000)).toEqual({ width: 648, height: 486 });
    expect(fitSize(300, 1296)).toEqual({ width: 150, height: 648 });
  });
  it("never scales up", () => {
    expect(fitSize(200, 100)).toEqual({ width: 200, height: 100 });
  });
  it("only accepts images", () => {
    expect(isImageFile({ type: "image/webp" })).toBe(true);
    expect(isImageFile({ type: "application/pdf" })).toBe(false);
    expect(isImageFile({ type: "" })).toBe(false);
  });
});
