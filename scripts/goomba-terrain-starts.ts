import { fixtures } from "./fixtures.ts";
import { enterSecondCourse } from "./encounter-host.ts";
import { secondCourseReference } from "./world1-reference.ts";

async function advance(host, steps) {
  let packet;
  for (const [mask, frames] of steps)
    packet = await host.next({ op: "step", mask, frames });
  return packet;
}

function hillside(id, frames) {
  return {
    id,
    inputs: [],
    async prepare(host) {
      await enterSecondCourse(host);
      return advance(host, [
        ...secondCourseReference.slice(0, 16),
        [66, frames],
      ]);
    },
  };
}
function pit(id, wide) {
  return {
    id,
    inputs: [],
    async prepare(host) {
      await advance(host, fixtures["entrance-goomba"].prefix);
      return host.next({ op: "goomba_pit_fixture", wide });
    },
  };
}
// The ledge and hillside are ordinary inputs in unmodified courses. The two
// pit fixtures change the collision map only, before forking or issuing orders.
export const terrainStarts = {
  ledge: {
    id: "ledge",
    inputs: [],
    prepare: (host) =>
      advance(host, [...fixtures["goal-card"].prefix.slice(0, 21), [130, 40]]),
  },
  hillside: hillside("hillside", 40),
  hillsideClose: hillside("hillsideClose", 32),
  narrowPit: pit("narrowPit", false),
  widePit: pit("widePit", true),
};
