import assert from "node:assert/strict";
import test from "node:test";
import {
  makeFallbackMotionPlan,
  parseMotionPlanText,
  sanitizeMotionPlan,
} from "./motion-graphics";

test("fallback paces keyword graphics across the whole video without overlap", () => {
  const plan = makeFallbackMotionPlan(
    [
      { id: "a", start: 0.5, end: 4, text: "Welcome to our amazing restaurant today" },
      { id: "b", start: 5, end: 9, text: "Fresh ingredients every morning" },
      { id: "c", start: 10, end: 14, text: "Delicious biryani waiting for everyone" },
    ],
    15,
    "dynamic",
  );

  assert.ok(plan.elements.length >= 3);
  for (let index = 1; index < plan.elements.length; index++) {
    assert.ok(plan.elements[index].start >= plan.elements[index - 1].end);
  }
});

test("fallback skips short filler words", () => {
  const plan = makeFallbackMotionPlan(
    [{ id: "age", start: 0.5, end: 3, text: "I was so old" }],
    10,
    "dynamic",
  );

  assert.equal(plan.elements.length, 0);
});

test("AI parser accepts missing preset and normalizes a lower-third", () => {
  const plan = parseMotionPlanText(
    JSON.stringify({
      elements: [{
        id: "place",
        type: "lower-third",
        start: 4,
        end: 6,
        text: "Hyderabad",
        position: "bottom-left",
      }],
      source: "ai",
    }),
    10,
  );

  assert.equal(plan.source, "ai");
  assert.equal(plan.elements.length, 1);
  assert.equal(plan.elements[0].preset, "lower-third-slide");
  assert.equal(plan.elements[0].accentColor, "#F97316");
});

test("AI parser anchors valid transcript text to its actual timestamp", () => {
  const plan = parseMotionPlanText(
    JSON.stringify({
      elements: [{
        id: "place",
        type: "lower-third",
        preset: "lower-third-slide",
        start: 20,
        end: 22,
        text: "Hyderabad",
        position: "bottom-left",
        accentColor: "#F97316",
      }],
      source: "ai",
    }),
    30,
    [{
      id: "seg",
      start: 4,
      end: 6,
      text: "Welcome to Hyderabad",
      words: [
        { word: "Welcome", start: 4, end: 4.5 },
        { word: "to", start: 4.5, end: 4.8 },
        { word: "Hyderabad", start: 4.8, end: 6 },
      ],
    }],
  );

  assert.equal(plan.elements.length, 1);
  assert.equal(plan.elements[0].start, 4.8);
  assert.equal(plan.elements[0].end, 6);
});

test("motion plan sanitizer rejects invalid timing and duplicate ids", () => {
  const result = sanitizeMotionPlan({
    source: "ai",
    elements: [
      {
        id: "same",
        type: "lower-third",
        preset: "lower-third-slide",
        start: 2,
        end: 4,
        text: "Hyderabad",
        position: "bottom-left",
        accentColor: "#F97316",
      },
      {
        id: "same",
        type: "keyword-highlight",
        preset: "minimal-underline",
        start: 5,
        end: 6,
        text: "50%",
        position: "bottom-center",
        accentColor: "#F97316",
      },
      {
        id: "bad",
        type: "outro-card",
        preset: "outro-reveal",
        start: 8,
        end: 3,
        text: "",
        position: "bottom-center",
        accentColor: "#F97316",
      },
    ],
  }, 10);

  assert.equal(result.elements.length, 1);
  assert.equal(result.elements[0].text, "Hyderabad");
  assert.equal(result.source, "ai");
});
