"""Run the independent World 1 trials serially with the dedicated Mario Gary."""
import argparse
import html
import json
import os
from pathlib import Path
import subprocess
import time

root = Path(__file__).resolve().parents[1]
os.chdir(root)
parser = argparse.ArgumentParser()
parser.add_argument("folder", type=Path)
parser.add_argument("--adopt", nargs=3, metavar=("COURSE","SESSION","CURSOR"), help="Include a completed independent trial in the same suite")
parser.add_argument("--port", type=int, default=8797)
parser.add_argument("--only", help="Score or run a single course")
parser.add_argument("--limits",nargs=3,type=int,metavar=("SCRIPTS","REWINDS","DECISIONS"))
args = parser.parse_args()
folder = args.folder.resolve()
folder.mkdir(parents=True, exist_ok=True)
results_path = folder / "results.json"
results = json.loads(results_path.read_text()) if results_path.exists() else []
courses = ["1-1", "1-2", "1-3", "1-4", "1-fortress", "1-5", "1-6", "1-hammer-bro", "1-airship"]

def mcp(tool, args=None):
    code = 'import {garyTool} from "./scripts/gary-mcp.ts"; console.log(JSON.stringify(await garyTool(process.argv[1],JSON.parse(process.argv[2]))))'
    data = subprocess.check_output(["node","--env-file=.env","--input-type=module","-e",code,tool,json.dumps(args or {})],text=True)
    return json.loads(data)

def index(current):
    rows = []
    for course in ([args.only] if args.only and not args.adopt else courses):
        entry = next((r for r in results if r["course"] == course), None)
        if entry:
            outcome = entry["outcome"]
            if outcome != "Attempt budget reached" and not outcome.startswith("Cleared World"):
                outcome = "Infrastructure interruption: " + outcome
            row = f'<a href="{course}/">Replay</a> · {html.escape(outcome)} · {entry["seconds"]:.1f}s · {entry["scripts"]} scripts · {entry["rewinds"]} rewinds'
        elif course == current:
            port = args.port
            row = f'<a href="http://127.0.0.1:{port}/">Watch live</a>'
        else:
            row = "Queued"
        rows.append(f"<li><strong>{course}</strong> · {row}</li>")
    page = '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>GLM 5.3 plays World 1</title><style>body{font:18px system-ui;max-width:54rem;margin:3rem auto;padding:0 1rem;background:#141520;color:#eee}a{color:#9bd4ff}li{margin:1rem 0}</style><h1>GLM 5.3 plays World 1</h1><p>Independent entrances. Time includes thinking, script execution and rewinds.</p><ul>'+"".join(rows)+"</ul>"
    tmp = folder/"index.tmp"
    if current:
        page=page.replace("<title>", '<meta http-equiv="refresh" content="20"><title>',1)
    tmp.write_text(page)
    tmp.replace(folder/"index.html")

for course in courses:
    if args.only and course != args.only:
        continue
    if any(r["course"] == course for r in results):
        continue
    adopted = args.adopt and course == args.adopt[0]
    long = course in {"1-4","1-airship"}
    hard = course == "1-fortress"
    limits = (220,120,370) if long else (150,90,270) if hard else (100,60,180)
    if args.limits is not None:
        if min(args.limits)<1: raise ValueError("Limits must be positive")
        limits=tuple(args.limits)
    child = None
    index(course)
    try:
        if adopted:
            session = Path(args.adopt[1]).resolve()
            cursor = int(args.adopt[2])
        else:
            for _ in range(120):
                engine=mcp("list_engines")
                if engine["active"]!="openRouter" or engine["muted"] or engine["autoAct"]: raise RuntimeError("Check the dedicated Gary engine")
                if not engine["busy"] and not mcp("list_games")["games"]: break
                time.sleep(1)
            else: raise RuntimeError("Dedicated Gary is still in use")
            cursor=mcp("clear_context")["cursor"]
            log = (folder/(course+".log")).open("a")
            env={**os.environ,"SCRIPT_ENCOUNTER":"course" if course=="1-1" else "course-"+course,"SCRIPT_LIVE_PORT":str(args.port),"SCRIPT_LIMIT":str(limits[0]),"SCRIPT_REWIND_LIMIT":str(limits[1]),"SCRIPT_DECISION_LIMIT":str(limits[2])}
            child=subprocess.Popen(["node","--max-old-space-size=6144","--env-file=.env","scripts/gary-script-live.ts"],stdout=subprocess.PIPE,stderr=log,text=True,env=env)
            line=child.stdout.readline().strip()
            print(line,file=log,flush=True)
            session=Path(line.split(" | session ")[1])
        print(course,session,flush=True)
        while not list(session.glob("gary-recording-*/branches.html")):
            if child and child.poll() is not None: raise RuntimeError(f"Runner exited {child.returncode}")
            time.sleep(2)
        recording, = list(session.glob("gary-recording-*/branches.html"))
        link=folder/course
        if not link.exists(): link.symlink_to(recording.parent, target_is_directory=True)
        events=[json.loads(s) for s in (session/"gary.jsonl").read_text().splitlines()]
        end=events[-1]
        if end["kind"]!="end": raise RuntimeError("Recording missing final event")
        models={e["data"]["metadata"]["response"]["model"] for e in mcp("read_events",{"after":cursor,"keys":["api/actor/generated"]})["events"] if e.get("data",{}).get("metadata",{}).get("response",{}).get("model")}
        if end["decisions"] and models != {"z-ai/glm-5.3"}: raise RuntimeError(f"Unexpected response models {models}")
        wins=[]
        bosses=set()
        deaths=0
        max_x=0
        best_saved_x=0
        best_saved_frame=0
        saved_landings=0
        with (session/"turns.jsonl").open() as f:
            for line in f:
                t=json.loads(line)
                if "finalEvidence" in t: wins.append(t["outcome"])
                if t.get("outcome") == "Mario died": deaths += 1
                if t.get("event")=="script" and not t.get("terminal") and t.get("trace"):
                    endpoint=t["trace"][-1]
                    if endpoint.get("mode","level")=="level" and not endpoint["dying"]:
                        best_saved_x=max(best_saved_x,endpoint["x"])
                        best_saved_frame=max(best_saved_frame,t["elapsed"])
                        saved_landings+=int(not endpoint["air"])
                for frame in t.get("trace",[]):
                    if frame.get("visibleBoss"): bosses.add(frame["visibleBoss"])
                    if frame.get("mode","level")=="level" and not frame["dying"] and frame["x"]<4096: max_x=max(max_x,frame["x"])
        won=end["message"].startswith("Cleared World")
        if won != bool(wins): raise RuntimeError("Completion evidence disagrees with runner")
        results.append(dict(course=course,outcome=end["message"],evidence=wins,models=sorted(models),seconds=(end["elapsedMs"] or 0)/1000,scripts=end["accepted"],decisions=end["decisions"],rewinds=end["rewinds"],rejections=sum(e["kind"]=="rejected" for e in events),maxX=max_x,session=str(session),limits=limits))
        results[-1].update(deaths=deaths,bossesSeen=sorted(bosses))
        results[-1].update(bestSavedX=best_saved_x,bestSavedFrame=best_saved_frame,groundedEndpoints=saved_landings)
        tmp=results_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(results,indent=2))
        tmp.replace(results_path)
        print(course,end["message"],flush=True)
        index(None)
    finally:
        if child:
            child.terminate()
            child.wait(timeout=15)
            log.close()

index(None)

