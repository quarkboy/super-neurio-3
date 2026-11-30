"""Compare GLM observation variants on independent 1-4 entrances, one at a time."""
import argparse
import hashlib
import html
import json
import os
import re
import subprocess
from pathlib import Path

root = Path(__file__).resolve().parents[1]
os.chdir(root)
parser = argparse.ArgumentParser()
parser.add_argument("directory", type=Path)
parser.add_argument("--port", type=int, default=8797)
parser.add_argument("--footing-study", action="store_true", help="Pair the best completed full profile with and without observed ground-contact history")
parser.add_argument("--deck-start", type=Path, help="Run four matched 12-decision probes from a recorded moving-deck landing")
args = parser.parse_args()
out = args.directory.resolve()
out.mkdir(parents=True, exist_ok=True)
catalog = json.loads(subprocess.check_output(["node","--input-type=module","-e",'import {variants} from "./service/autoscroll-study.ts";console.log(JSON.stringify(variants))'],text=True))
path = out/"results.json"
rows = json.loads(path.read_text()) if path.exists() else []
def write_atomic(p, text):
    tmp=p.with_suffix(".tmp")
    tmp.write_text(text)
    tmp.replace(p)

def count_far_ledges(session, fixture):
    # Score durable endpoints on exposed level tiles beyond the starting moving deck.
    edge = int(re.search(r"visible deck x=\[\d+,(\d+)\)", fixture["scene"]).group(1))
    count = 0
    for raw in (session/"turns.jsonl").read_text().splitlines():
        t = json.loads(raw)
        if t["event"] != "script" or t["terminal"]:
            continue
        pose = re.fullmatch(r"grounded, feet \((\d+),(\d+)\)", t.get("pose", ""))
        if not pose:
            continue
        x, y = map(int, pose.groups())
        if x < edge:
            continue
        surfaces = re.findall(r"^x=\[(\d+),(\d+)\), top y=(\d+)", t["scene"], flags=re.M)
        if any(int(lo) <= x < int(hi) and y == int(top) for lo,hi,top in surfaces):
            count += 1
    return count
def render(active=None):
    table = []
    for r in rows:
        win = r["outcome"].startswith("Cleared World")
        status = "Cleared" if win else "Budget reached" if r["outcome"]=="Attempt budget reached" else "Interrupted"
        if "farLedgeEndpoints" in r:
            status += f' · {r["farLedgeEndpoints"]} far ledge saves'
        table.append(f'<tr><td>{r["phase"]}</td><td><a href="{r["id"]}/1-4/">{r["variant"]}</a></td><td>{status}</td><td>{r["bestSavedX"]}</td><td>{r["bestSavedFrame"]}</td><td>{r["decisions"]}</td><td>{r["rewinds"]}</td><td>{r["seconds"]:.1f}</td><td><a href="{r["id"]}/inputs.txt">Inputs</a></td></tr>')
    label = f'<p><a href="http://127.0.0.1:{args.port}/">Watch {html.escape(active)} live</a></p>' if active else ""
    refresh = '<meta http-equiv="refresh" content="20">' if active else ""
    page=f'<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">{refresh}<title>GLM plays World 1-4</title><style>body{{font:16px system-ui;background:#141520;color:#eee;max-width:70rem;margin:3rem auto;padding:0 1rem}}a{{color:#9bd4ff}}table{{border-collapse:collapse}}td,th{{text-align:left;padding:.45rem;border-bottom:1px solid #444}}</style><h1>GLM plays World 1-4</h1>{label}<p>Saved x and frame are the furthest surviving script endpoints. Each recording includes thinking time and rewinds.</p><table><tr><th>Trial</th><th>Observation / replay</th><th>Outcome</th><th>Saved x</th><th>Saved frame</th><th>Decisions</th><th>Rewinds</th><th>Seconds</th><th>Model input</th></tr>'+''.join(table)+'</table>'
    if any(r.get("start") for r in rows) or args.deck_start:
        start = next((r["start"] for r in rows if r.get("start")), None)
        if start is None:
            start = json.loads(args.deck_start.with_suffix(".json").read_text())
        page = page.replace("<table>", f'<p>Landing probes start on the same moving deck at course frame {start["courseFrame"]:,}. Their saved frame counts from that landing. All other trials start at the course entrance.</p><table>', 1)
    write_atomic(out/"index.html",page)

def run_trial(phase,variant,limits,footing=False,decks=False):
    additions=(["footing"] if footing else [])+(["decks"] if decks else [])
    label="-".join([variant, *additions])
    trial=phase+"-"+label
    for attempt in range(1,3):
        key=trial if attempt==1 else trial+"-retry"
        record=next((r for r in rows if r["id"]==key),None)
        if record is None:
            render(phase+" / "+label)
            print(key,flush=True)
            # Clear a provider error left from the previous disconnected game.
            subprocess.run(["node","--env-file=.env","--input-type=module","-e",'import {garyTool} from "./scripts/gary-mcp.ts"; if((await garyTool("list_games")).games.length)throw Error("Gary in use");await garyTool("set_paused",{paused:false});'],check=True)
            dest=out/key
            cmd=["python3","scripts/world1-trial.py",str(dest),"--only","1-4","--port",str(args.port),"--limits",*map(str,limits)]
            subprocess.run(cmd,check=True,env={**os.environ,"SCRIPT_OBSERVATION_VARIANT":variant,"SCRIPT_OBSERVATION_FOOTING":"1" if footing else "0","SCRIPT_OBSERVATION_DECKS":"1" if decks else "0","SCRIPT_STUDY_START":str(args.deck_start.resolve()) if args.deck_start else ""})
            record=json.loads((dest/"results.json").read_text())[0]
            session=Path(record["session"])
            with (dest/"inputs.txt").open("w") as target:
                for line in (session/"prompts.jsonl").read_text().splitlines():
                    p=json.loads(line)
                    target.write(f'Turn {p["turn"]}, checkpoint {p["checkpoint"]}\n{p["packet"]}\n\n')
            record.update(id=key,variant=label,features=catalog[variant]+additions,phase=phase)
            if args.deck_start:
                record["start"] = json.loads(args.deck_start.with_suffix(".json").read_text())
                record["farLedgeEndpoints"] = count_far_ledges(session, record["start"])
            rows.append(record)
            write_atomic(path,json.dumps(rows,indent=2))
            render()
        if record["outcome"]=="Attempt budget reached" or record["outcome"].startswith("Cleared World"):
            return record
    return None

def score(r):
    if r["outcome"].startswith("Cleared World"):
        return (True, -r["seconds"], -r["deaths"], -r["decisions"])
    # In 1-4 the moving camera sets the pace. An earlier endpoint at the
    # far right of the same screen need not be further through the course.
    return (False, r["bestSavedFrame"], r["bestSavedX"], -r["deaths"])

if args.deck_start:
    fixture = json.loads(args.deck_start.with_suffix(".json").read_text())
    if hashlib.sha256(args.deck_start.read_bytes()).hexdigest() != fixture["sha256"]:
        raise ValueError("Moving-deck start differs from the recorded snapshot")
    for phase, order in [("landing1", (False, True)), ("landing2", (True, False))]:
        for decks in order:
            run_trial(phase, "combined", (12, 12, 12), footing=True, decks=decks)
    render()
    raise SystemExit

if args.footing_study:
    full = [r for r in rows if r["phase"] == "full" and
            (r["outcome"].startswith("Cleared World") or r["outcome"] == "Attempt budget reached")]
    if not full: raise RuntimeError("Finish the original full-budget comparisons first")
    base = max(full, key=score)["variant"]
    for phase, order in [("pair1", (False, True)), ("pair2", (True, False))]:
        for footing in order:
            run_trial(phase, base, (24, 24, 24), footing)
    footing_run = run_trial("followup", base, (220, 120, 370), True)
    use_footing = footing_run is not None and score(footing_run) >= max(map(score, full))
    run_trial("decks", base, (220, 120, 370), footing=use_footing, decks=True)
    render()
    raise SystemExit

screen = {}
for variant in catalog:
    r=run_trial("screen",variant,(12,12,12))
    if r: screen[variant]=r
if not screen: raise RuntimeError("No valid GLM screening trials")
ranked=sorted(screen,key=lambda v:score(screen[v]), reverse=True)
repeat = {}
for variant in dict.fromkeys([*ranked[:3],*(["control"] if "control" in screen else [])]):
    r=run_trial("repeat",variant,(12,12,12))
    if r: repeat[variant]=r
# Reward reproducibility: compare the worse of two independent screens first.
finalists=sorted(repeat,key=lambda v:(min(score(screen[v]),score(repeat[v])),max(score(screen[v]),score(repeat[v]))),reverse=True)[:2]
for variant in finalists:
    run_trial("full",variant,(220,120,370))
render()

