import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareEntrances } from "../lib/campaign/entrances.ts";
import { stages } from "../lib/campaign/stages.ts";
import { openEncounterHost } from "../lib/emulator/host.ts";
import { prepareSectors, readSectors } from "../lib/planner/course-sectors.ts";

const ids = process.argv.slice(2),
  courses = stages.filter(
    (s) => s.category === "course" && (!ids.length || ids.includes(s.id)),
  );
if (ids.some((id) => !courses.some((s) => s.id === id)))
  throw Error("Unknown course ID");
const missing = courses.filter((s) => !readSectors(s.id));
if (missing.length) {
  const work = mkdtempSync(join(tmpdir(), "smb3-sector-cache-"));
  let host: any;
  try {
    const errors = await prepareEntrances(work, missing);
    mkdirSync(join(work, "run"), { recursive: true });
    host = await openEncounterHost(work);
    for (const stage of missing) {
      if (errors.has(stage.id)) continue;
      copyFileSync(
        join(work, "entrances", stage.id + ".state"),
        join(work, "run/world1.state"),
      );
      const p = await host.next({ op: "load", slot: "world1" });
      const atlas = await prepareSectors(stage.id, host, p);
      console.log(
        stage.id,
        atlas.layouts.length,
        "layouts,",
        atlas.layouts.reduce(
          (n, l) => n + l.graph.layers[0].platforms.length,
          0,
        ),
        "small Mario platforms",
      );
    }
    if (errors.size) throw Error(JSON.stringify([...errors]));
  } finally {
    host?.close();
    rmSync(work, { recursive: true, force: true });
  }
}
console.log(courses.length + " course caches ready.");
