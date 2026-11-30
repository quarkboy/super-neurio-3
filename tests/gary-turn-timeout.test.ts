import assert from "node:assert/strict";
import test from "node:test";
import { retryWindow } from "../scripts/gary-turn-timeout.ts";

test("only a recoverable, unpaused error on the outstanding turn extends its wait", () => {
  const error = (timestamp, recoverable, paused) => ({
    key: "app/scheduler/act/error", timestamp,
    data: { recoverable, paused, message: "Model returned no tool call or text" },
  });
  const retry = error(101, true, false);
  assert.equal(retryWindow([retry], 100).extend, true);
  assert.equal(retryWindow([retry], 102).extend, false);
  assert.equal(retryWindow([retry, error(105, true, true)], 100).extend, false);
  assert.equal(retryWindow([error(106, false, false)], 100).extend, false);
  assert.equal(retryWindow([], 100).extend, false);
});
