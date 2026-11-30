import { createInterface } from "node:readline";
import { languageCard } from "../service/button-script.ts";
import { openScriptSession } from "./script-session.ts";

const options = {};
for (const arg of process.argv.slice(2)) {
  if (arg === "--forgiving") options.forgiving = true;
  else {
    const match = /^--(encounter|format|variant|cadence)=(.+)$/.exec(arg);
    if (!match) throw Error("Unknown workbench option " + arg);
    options[match[1]] = match[2];
  }
}
const session = await openScriptSession(options);
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const help =
  languageCard +
  (options.cadence === "fixed60"
    ? "\nFixed turns require exactly 60 frames per script."
    : "") +
  "\nEnter script lines, then :run (or :run TURN). Commands: :rewind CHECKPOINT, :goal TEXT, :clear, :state, :help, :quit.";
function show(s) {
  console.log(
    "\nPaused turn " +
      s.turn +
      " | checkpoint " +
      s.checkpoint +
      " | frame " +
      s.elapsed +
      "\nObjective: " +
      s.objective +
      "\n" +
      s.scene +
      "\nPrevious: " +
      s.previous +
      "\nRewind points: " +
      s.rewind.join(", "),
  );
}
console.log(help + "\nSession files: " + session.dir);
show(session.view());
let lines = [];
try {
  for await (const line of input) {
    if (!line.startsWith(":")) {
      lines.push(line);
      continue;
    }
    const [cmd, ...args] = line.trim().split(/\s+/);
    try {
      if (cmd === ":quit") break;
      if (cmd === ":run") {
        const id = args.length ? Number(args[0]) : session.view().turn;
        const result = await session.submit(id, lines.join("\n"));
        lines = [];
        if (result.ok) {
          console.log(
            "Executed " +
              result.executed +
              " frames" +
              (result.repairs.length
                ? " after syntax repair:\n" + result.canonical
                : ""),
          );
          show(result);
        } else
          console.log(
            result.code +
              (result.line ? " line " + result.line : "") +
              ": " +
              result.message +
              " 0 frames executed.",
          );
      } else if (cmd === ":rewind" && args.length === 1) {
        show(await session.rewind(Number(args[0])));
        lines = [];
      } else if (cmd === ":goal" && args.length) {
        show(session.goal(args.join(" ")));
        lines = [];
      } else if (cmd === ":state") show(session.view());
      else if (cmd === ":help") console.log(help);
      else if (cmd === ":clear") {
        lines = [];
        console.log("Draft cleared.");
      } else console.log(help);
    } catch (e) {
      console.error(e.message);
    }
  }
} finally {
  session.close();
  input.close();
}
