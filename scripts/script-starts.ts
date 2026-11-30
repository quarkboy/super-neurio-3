import { evidence, fixtures } from "./fixtures.ts";
import { toWorld1Encounter, toWorld1Panel } from "./routes.ts";
import { observe } from "../service/smb3.ts";
import { enterSecondCourse } from "./encounter-host.ts";
import { enterWorld1Course, world1Courses } from "./world1-courses.ts";

const pipeApproach = [
  ...toWorld1Panel,
  [1, 3],
  [0, 90],
  [130, 49],
  [131, 9],
  [130, 28],
  [0, 8],
];
export const scriptObjectives = {
  ...Object.fromEntries(
    Object.entries(world1Courses).map(([id, spec]) => [
      id,
      spec.goal ??
        "Collect the World " +
          id.slice(7) +
          " goal card and return to the cleared panel.",
    ]),
  ),
  "course-1-2":
    "Collect the World 1-2 goal card and return to the cleared panel.",
  course: "Collect the World 1-1 goal card and return to the cleared panel.",
  goomba: "Stomp the first Goomba and land safely past it.",
  pipe: "Pass the first pipe and land on the ground beyond it alive.",
  gap: "Cross the first floor gap and land on the opposite bank alive.",
};

export function courseCleared(encounter, current, entrance, award) {
  if (!award) return false;
  if (encounter === "course")
    return fixtures["goal-card"].success(current, [entrance, award]);
  return (
    encounter === "course-1-2" &&
    entrance.secondCard === 0 &&
    !(entrance.secondPanelColumn & 128) &&
    award.entered12 &&
    award.tileset === 3 &&
    !!(award.endCardFlag & 128) &&
    [1, 2, 3].includes(award.secondCard) &&
    current.secondCard === award.secondCard &&
    current.firstCard === entrance.firstCard &&
    current.lives >= entrance.lives &&
    current.world === 1 &&
    current.tileset === 0 &&
    current.renderer === 0xc0 &&
    current.mapOperation === 13 &&
    current.mapTravel === 0 &&
    current.mapX === 128 &&
    current.mapY === 32 &&
    current.mapTile === 0 &&
    !!(current.secondPanelColumn & 128)
  );
}

export async function prepareScriptStart(host, encounter, variant) {
  if (Object.hasOwn(world1Courses, encounter)) {
    if (variant !== "A")
      throw Error("Full-course play starts at the entrance.");
    return {
      packet: await enterWorld1Course(host, encounter),
      farX: null,
      floorY: null,
    };
  }
  if (encounter === "course-1-2") {
    if (variant !== "A")
      throw Error("Full-course play starts at the entrance.");
    return { packet: await enterSecondCourse(host), farX: null, floorY: null };
  }
  if (encounter === "course") {
    if (variant !== "A")
      throw Error("Full-course play starts at the entrance.");
    const { packet } = await prepareScriptStart(host, "goomba", "A");
    return { packet, farX: null, floorY: null };
  }
  const alternate = variant === "B";
  let prefix;
  if (encounter === "goomba")
    prefix = alternate ? toWorld1Encounter : fixtures["entrance-goomba"].prefix;
  else if (encounter === "pipe")
    prefix = [...pipeApproach, [130, alternate ? 95 : 64]];
  else
    prefix = [
      ...toWorld1Encounter,
      ...fixtures["cross-gap"].prefix,
      ...(alternate ? [[64, 9]] : []),
    ];
  let packet;
  for (const [mask, frames] of prefix)
    packet = await host.next({ op: "step", mask, frames });
  const raw = evidence(packet),
    s = observe(packet);
  if (
    !raw.entered11 ||
    raw.tileset !== 1 ||
    raw.lives !== 4 ||
    raw.dying ||
    raw.air
  )
    throw Error("Unexpected scripted encounter start: " + encounter + variant);
  if (
    encounter === "goomba" &&
    !fixtures[alternate ? "first-goomba" : "entrance-goomba"].start(raw)
  )
    throw Error("Goomba start diverged");
  // Bind the scored obstacle once, before play. Following the nearest object
  // on each frame would silently move the finish line to the next obstacle.
  const obstacle = encounter === "pipe" ? s.pipe : s.floorGap;
  if (encounter !== "goomba" && !(obstacle && obstacle.leftDx >= 0))
    throw Error("Expected the encounter obstacle ahead at " + raw.x);
  const farX = encounter === "goomba" ? null : s.x + 8 + obstacle.rightDx;
  if (encounter === "gap" && farX !== 1152)
    throw Error("First gap start diverged");
  return {
    packet,
    farX,
    floorY: encounter === "gap" ? obstacle.rightY : s.y + 32,
  };
}
