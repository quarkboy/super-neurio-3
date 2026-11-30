import assert from "node:assert/strict";
import test from "node:test";
import { LandingGraph } from "../service/landing-graph.ts";
import { openLandingDemo } from "../scripts/directed-landings.ts";
import { movingStarts } from "../scripts/landing-starts.ts";

test("editing a support repairs its connections and keeps unrelated edges", () => {
  const cart = Buffer.alloc(8192);
  cart.fill(32, 0x1e94, 0x1e98);
  cart.fill(48, 0x1e98, 0x1e9c);
  const tile = (col, row) => Math.floor(col / 16) * 432 + row * 16 + (col % 16);
  for (const [col, row] of [
    [4, 20],
    [5, 20],
    [6, 20],
    [9, 18],
    [90, 18],
    [93, 20],
  ])
    cart[tile(col, row)] = 48;
  const packet = () => ({ cart: cart.toString("base64") });
  const g = new LandingGraph(packet()),
    remote = "#/90/91/18:#/93/94/20",
    remoteEdge = g.edges.get(remote);
  assert.ok(remoteEdge);
  assert.equal(g.refresh(packet()), 0);
  cart[tile(5, 20)] = 0; // Split one support into two.
  assert.ok(g.refresh(packet()) > 0);
  assert.equal(g.edges.get(remote), remoteEdge);
  const rebuilt = new LandingGraph(packet());
  assert.deepEqual(g.surfaces(), rebuilt.surfaces());
  assert.deepEqual(
    [...g.edges.keys()].sort(),
    [...rebuilt.edges.keys()].sort(),
  );
  for (const [k, edge] of g.edges) assert.deepEqual(edge, rebuilt.edges.get(k));
});

test("a sinking-deck return at the edge of the estimated arc matches the exhaustive menu", async () => {
  let reference;
  for (const useGraph of [false, true]) {
    const d = await openLandingDemo(movingStarts[7], { useGraph });
    try {
      const v = await d.view(),
        keys = v.targets.map((t) => t.surface.key).sort();
      if (!useGraph) {
        reference = keys;
        continue;
      }
      assert.deepEqual(keys, reference);
      assert.equal(v.graph.repaired, 0);
      const self = v.targets.find((t) => t.surface.key === v.origin.key);
      assert.ok(self);
      assert.equal((await d.execute(self.id, v)).observed.key, v.origin.key);
    } finally {
      d.close();
    }
  }
});
