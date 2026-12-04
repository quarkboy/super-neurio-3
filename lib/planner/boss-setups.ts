const clean = r => r?.samples > 0 && r.survived === r.samples && !r.damaged;

export function directStomp(view, proposed) {
  let best: any, bestReward = -1, bestHit = -1;
  for (const [id,move] of view.byId) {
    const r = view.risks[id];
    if (!clean(r) || move.strandedLanding || view.considered[id]?.category === "danger" ||
        !(r.objectives || r.boss_hits)) continue;
    const reward = (r.objectives ?? 0)/r.samples, hit = (r.boss_hits ?? 0)/r.samples;
    if (reward > bestReward || (reward === bestReward &&
        (hit > bestHit || (hit === bestHit && id === proposed)))) {
      best = id;
      bestReward = reward;
      bestHit = hit;
    }
  }
  return best;
}

export function recommendStomp(view, id) {
  view.stompChoice = view.recommended = id;
  view.loopGuidance = undefined;
  view.courseContext = view.courseContext.split("\n").filter(s => !s.startsWith("The explorer recommends "))
    .concat("The explorer recommends " + id + " for a sampled stomp.").join("\n");
}

// Each seed plays both inputs consecutively, including enemy timing during the setup.
export async function chooseStomp(host, view, boss, samples, proposed, stalled) {
  const direct = directStomp(view,proposed);
  if (direct) return direct;
  const current = view.risks[proposed];
  if (samples < 2 || (!stalled && (!current || clean(current)))) return;
  const branches = [];
  for (const [id,m] of view.byId) {
    const r = view.risks[id], end = view.considered[id].end;
    if (!clean(r) || r.samples !== samples || r.grounded !== samples || m.strandedLanding ||
        view.considered[id].category === "danger" || !end || m.masks.length > 72 ||
        m.kick || m.targetVx != null || m.pauseOnFooting || view.considered[id].transition) continue;
    const dir = boss.x < end.x ? 64 : 128;
    const attacks = [m.follow?.masks,
      [...Array(27).fill(dir|3),...Array(45).fill(dir|2)],
      [dir|2,...Array(27).fill(dir|3),...Array(45).fill(dir|2)],
      [2,...Array(27).fill(3),...Array(45).fill(2)]];
    const distinct = new Set();
    for (const attack of attacks) {
      if (!attack?.some(mask => mask & 1) || m.masks.length+attack.length > 180) continue;
      const masks = [...m.masks,...attack], key=masks.join(",");
      if (distinct.has(key)) continue;
      distinct.add(key);
      branches.push({id,attack,masks});
    }
  }
  let best: any;
  const bySetup = new Map();
  const better = (branch,previous) => !previous || branch.hits > previous.hits ||
    (branch.hits === previous.hits && branch.masks.length < previous.masks.length);
  for (let i=0; i<branches.length; i+=100) {
    const batch = branches.slice(i,i+100);
    const {forecasts} = await host.next({op:"probe_course", share_prefixes:true,
      moves:batch.map(b => ({masks:b.masks, rng_samples:samples, jump:false, skip_onward:true}))});
    for (const [j,f] of forecasts.entries()) {
      const b = batch[j], r=f.rng;
      if (!clean(r) || r.samples !== samples || !r.boss_hits || f.frames !== b.masks.length) continue;
      const branch = {...b,hits:r.boss_hits};
      if (better(branch,bySetup.get(b.id))) bySetup.set(b.id,branch);
      if (better(branch,best)) best = branch;
    }
  }
  for (const [id,b] of bySetup) {
    view.byId.get(id).stompFollow = {masks:b.attack, stomp:true};
    view.considered[id].stompSetup = {hits:b.hits,samples};
    view.considered[id].goalRating = `sets up stomp, hit ${b.hits}/${samples} next move`;
  }
  return best?.id;
}
