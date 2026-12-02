import { hostPath } from "../service/host-path.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findRom } from "../service/rom.ts";
import { prepareEntrances } from "./campaign-entrances.ts";
import { stages } from "./campaign-stages.ts";

const order = [
  "1-1 1-2 1-3 1-4 1-fort-1 1-5 1-6 1-hammerbro-1 1-treasure-ship 1-airship",
  "2-1 2-2 2-fort-1 2-3 2-boomerangbro-1 2-4 2-quicksand 2-boomerangbro-2 2-5 2-firebro-3 2-pyramid 2-airship",
  "3-1 3-2 3-3 3-fort-1 3-4 3-5 3-hammerbro-1 3-6 3-7 3-fort-2 3-8 3-9 3-hammerbro-2 3-airship",
].join(" ").split(" ");
assert.deepEqual([...order].sort(), stages.filter(s => s.category === "course" && s.world <= 3).map(s => s.id).sort());
const args = process.argv.slice(2);
const option = (key: string) => args.find(a => a.startsWith("--" + key + "="))?.slice(key.length + 3);
const prepareOnly = args.includes("--prepare");
const out = resolve(option("output") ?? "run/worlds-1-3");
const archive = new Map();
for (const name of ["campaign-explorer", "stage-objective", "game-order"]) {
  for (const record of JSON.parse(readFileSync("docs/experiments/" + name + "-replays.json", "utf8"))) archive.set(record.id, record);
}
const missing = order.filter(id => !archive.has(id));
if (missing.length && !prepareOnly) throw Error("Awaiting verified clears for " + missing.join(", "));
const playable = order.filter(id => archive.has(id));
const rom = resolve(findRom()), host = hostPath();
const fps = 60.0988;
const clips = join(out, "clips");
mkdirSync(clips, { recursive: true });
const clip = id => id + "-" + archive.get(id).endHash + ".mov";
const work = mkdtempSync(join(tmpdir(), "campaign-film-"));
const entrances = option("entrances") ? resolve(option("entrances")!) : join(work, "entrances");
const encode = args => execFileSync("ffmpeg", ["-nostdin", "-hide_banner", "-loglevel", "error", ...args], {stdio:"inherit"});
const streams = path => JSON.parse(execFileSync("ffprobe", ["-v","error","-show_streams","-show_chapters","-of","json",path], {encoding:"utf8"}));
const digest = p => createHash("sha256").update(p.ram).update(p.cart).digest("hex");

function chapter(id: string) {
  if (/^\d-\d+$/.test(id)) return "World " + id;
  const names = { "fort-1":"Fortress", "fort-2":"Second fortress", "airship":"Airship",
    "treasure-ship":"Treasure ship", "quicksand":"Quicksand", "pyramid":"Pyramid",
    "hammerbro-1":"Hammer Bro", "hammerbro-2":"Second Hammer Bro", "boomerangbro-1":"Boomerang Bro",
    "boomerangbro-2":"Second Boomerang Bro", "firebro-3":"Fire Bro" };
  return "World " + id[0] + " — " + names[id.slice(2)];
}

try {
  const needed = playable.filter(id => !existsSync(join(clips, clip(id))));
  if (!option("entrances") && needed.length) {
    const failures = await prepareEntrances(work, stages.filter(s => needed.includes(s.id)));
    if (failures.size) throw Error(JSON.stringify([...failures]));
  }
  mkdirSync(join(work,"run"), { recursive:true });
  for (const id of needed) {
    const record = archive.get(id), dir = mkdtempSync(join(work, "capture-"));
    const trace = join(dir, "input.jsonl"), raw = join(dir, "frames.rgba"), pcm = join(dir, "audio.f32le");
    copyFileSync(join(entrances, id + ".state"), join(work, "run/practice.state"));
    const commands = [{op:"load",slot:"practice"}, ...record.inputs.map(([mask,frames]) => ({op:"step",mask,frames,preview:false})), {op:"quit"}];
    const output = execFileSync(host,[rom,"--batch","--record",trace], {cwd:work,encoding:"utf8",maxBuffer:128*1024*1024,
      input:commands.map(c => JSON.stringify(c)).join("\n")+"\n"});
    const snapshots = output.trim().split("\n").map(line=>JSON.parse(line)).filter(p=>p.ram);
    assert.equal(digest(snapshots[1]),record.startHash);
    assert.equal(digest(snapshots.at(-1)),record.endHash);
    execFileSync(host,[rom,"--replay",trace,"--capture-dir",dir,"--capture-from","0"], {cwd:work});
    assert.equal(statSync(raw).size,record.frames*256*240*4);
    assert.ok(Math.abs(statSync(pcm).size/4/44100 - record.frames/fps) < 0.1,"Audio timing mismatch in "+id);
    const partial = join(clips, id+".partial.mov");
    encode(["-y","-f","rawvideo","-pixel_format","rgba","-video_size","256x240","-framerate","150247/2500","-i",raw,
      "-f","f32le","-ar","44100","-ac","1","-i",pcm,"-vf","scale=512:480:flags=neighbor,setsar=5/4",
      "-c:v","libx264","-preset","veryfast","-crf","16","-threads","2","-pix_fmt","yuv420p","-c:a","pcm_s16le",partial]);
    const info = streams(partial).streams;
    assert.equal(Number(info.find(s=>s.codec_type==="video").nb_frames),record.frames);
    assert.equal(info.find(s=>s.codec_type==="audio").channels,1);
    renameSync(partial,join(clips,clip(id)));
    rmSync(dir,{recursive:true});
    console.log("Captured",id,record.frames,"frames");
  }
  if (!prepareOnly) {
    const list = join(work,"chapters.ffconcat"), meta = join(work,"metadata.txt");
    let offset=0, metadata=";FFMETADATA1\ntitle=Super Mario Bros. 3 — Worlds 1–3\n";
    const quote = (path: string) => "'" + path.replaceAll("'","'\\''") + "'";
    writeFileSync(list,"ffconcat version 1.0\n"+order.map(id=>{
      const n=archive.get(id).frames, start=Math.round(offset/fps*1e6);
      offset+=n;
      metadata+="[CHAPTER]\nTIMEBASE=1/1000000\nSTART="+start+"\nEND="+Math.round(offset/fps*1e6)+"\ntitle="+chapter(id)+"\n";
      return "file "+quote(join(clips,clip(id)))+"\nduration "+(n/fps).toFixed(8);
    }).join("\n")+"\n");
    writeFileSync(meta,metadata);
    const partial=join(out,"worlds-1-3.partial.mp4"), final=join(out,"worlds-1-3.mp4");
    encode(["-y","-f","concat","-safe","0","-i",list,"-f","ffmetadata","-i",meta,"-map","0:v:0","-map","0:a:0",
      "-map_metadata","1","-map_chapters","1","-c:v","copy","-c:a","aac","-b:a","128k","-movflags","+faststart",partial]);
    const result=streams(partial);
    assert.deepEqual(result.chapters.map(c=>c.tags.title),order.map(chapter));
    const video=result.streams.find(s=>s.codec_type==="video"), audio=result.streams.find(s=>s.codec_type==="audio");
    assert.equal(Number(video.nb_frames),offset);
    assert.ok(Math.abs(Number(audio.duration)-Number(video.duration))<0.15);
    renameSync(partial,final);
    console.log(final,order.length,"chapters",offset,"frames");
  }
} finally {
  rmSync(work,{recursive:true,force:true});
}
