import { expect, expectTypeOf, it } from "vitest";
import { CHALLENGES, RESULT_IMAGE, type ChallengeId } from "./challenges";

it("emphasizes the world map and the scores of the two physics courses", () => {
  expect(CHALLENGES).toMatchObject({
    world: { resultImageLayout: "figure" },
    quantum: { resultImageLayout: "score" },
    physics: { resultImageLayout: "score" },
  });
});

it("uses one PNG format and size for result images", () => {
  expect(RESULT_IMAGE).toEqual({ width: 1280, height: 1024, type: "image/png" });
});

it("requires a known layout and allows score without an illustration", () => {
  type Course = (typeof CHALLENGES)[ChallengeId];
  type Base = Omit<Course, "figure" | "resultImageLayout">;

  expectTypeOf<Base & { resultImageLayout: "score" }>().toExtend<Course>();
  // @ts-expect-error The layout is required.
  expectTypeOf<Base>().toExtend<Course>();
  // @ts-expect-error "map" is not a layout.
  expectTypeOf<Base & { resultImageLayout: "map" }>().toExtend<Course>();
});
