import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import WebSocket from "ws";
import { openCourseWatch } from "../scripts/course-watch.ts";

test("a watched launch waits for a visible tab and broadcasts decision one", async () => {
  const watch = await openCourseWatch(0);
  const client = new WebSocket(watch.url.replace("http:", "ws:"));
  try {
    await once(client, "open");
    client.send("hidden");
    let started = false;
    const firstUpdate = once(client, "message");
    const launch = watch.waitForViewer().then(() => {
      started = true;
      watch.update({turn:1});
    });
    await firstUpdate;
    assert.equal(started, false);
    const decision = new Promise<void>(resolve => {
      client.on("message", data => {
        if (JSON.parse(data.toString()).status?.turn === 1) resolve();
      });
    });
    client.send("visible");
    await launch;
    await decision;
    await watch.waitForViewer(); // Also works when the viewer arrives before setup finishes.
  } finally {
    client.terminate();
    watch.close();
  }
});
