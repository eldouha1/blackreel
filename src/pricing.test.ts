import { test } from "node:test";
import assert from "node:assert/strict";
import { computeCost, findPrice, DEFAULT_PRICES } from "./pricing.js";

test("computes cost from the price table", () => {
  // gpt-4o: 1000 in * $2.5/M + 500 out * $10/M = 0.0025 + 0.005
  assert.equal(computeCost("gpt-4o", 1000, 500, DEFAULT_PRICES), 0.0075);
});

test("matches dated snapshots by longest prefix", () => {
  assert.equal(findPrice("gpt-4o-mini-2024-07-18", DEFAULT_PRICES)?.input, 0.15);
  assert.equal(findPrice("gpt-4o-2024-08-06", DEFAULT_PRICES)?.input, 2.5);
});

test("returns undefined for unknown models or missing tokens", () => {
  assert.equal(computeCost("mystery-1", 10, 10, DEFAULT_PRICES), undefined);
  assert.equal(computeCost("gpt-4o", undefined, 10, DEFAULT_PRICES), undefined);
});

test("custom table overrides", () => {
  assert.equal(computeCost("my-model", 1_000_000, 0, { "my-model": { input: 3, output: 6 } }), 3);
});

test("OpenRouter style ids and Gemini models resolve", () => {
  assert.equal(findPrice("openai/gpt-4o", DEFAULT_PRICES)?.input, 2.5);
  assert.equal(findPrice("google/gemini-2.5-pro:free", DEFAULT_PRICES)?.output, 10);
  assert.equal(findPrice("gemini-2.5-flash-lite", DEFAULT_PRICES)?.input, 0.1);
});
