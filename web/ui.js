const el = (id) => document.getElementById(id);
const labels = ["A", "B", "Select", "Start", "↑", "↓", "←", "→"],
  pads = labels.map((label) => {
    const tag = document.createElement("span");
    tag.textContent = label;
    el("pad").append(tag);
    return tag;
  });
const consoleView = !!el("dispatch");
function previewFrame(revision) {
  const path = el("gap-edges").checked ? "/frame.svg" : "/frame.jpg";
  el("preview").src = path + "?revision=" + revision;
}
let current = {},
  lastImage = -1;
function text(id, value) {
  if (el(id) && el(id).textContent !== value) el(id).textContent = value;
}
const events = new EventSource("/events");
events.onmessage = (e) => {
  current = JSON.parse(e.data);
  for (const k of ["status", "neuro", "move", "event", "scene"])
    text(k, current[k] || "—");
  text(
    "source",
    current.order
      ? current.source + " order"
      : consoleView
        ? ""
        : "Current order",
  );
  text("order", current.order || "Awaiting an order");
  pads.forEach((p, i) => p.classList.toggle("on", !!(current.mask & (1 << i))));
  const state = current.state;
  text(
    "stats",
    state?.mode === "level"
      ? "World " +
          state.world +
          "   ·   " +
          state.lives +
          " lives   ·   " +
          state.coins +
          " coins"
      : "",
  );
  if (!consoleView) return;
  text("latency", current.latency == null ? "—" : current.latency + " ms");
  text("decoded", JSON.stringify(current.state, null, 2));
  const running = current.status === "Playing" || current.status === "Paused";
  for (const b of document.querySelectorAll("[data-op]")) {
    const op = b.dataset.op;
    b.disabled =
      op === "start"
        ? current.status !== "Stopped"
        : op === "resume"
          ? current.status !== "Paused"
          : op === "pause"
            ? current.status !== "Playing"
            : !running;
    if (b.dataset.slot === "world1" && !current.world1) b.disabled = true;
    b.classList.toggle(
      "primary",
      (op === "start" && !running) ||
        (op === "resume" && current.status === "Paused"),
    );
  }
  el("manual").disabled = !running;
  el("dispatch").querySelector("button").disabled = !running || current.manual;
  text(
    "manual",
    current.manual ? "Return to automatic control" : "Take manual control",
  );
  el("policy").value = current.policy;
  el("policy").options[1].disabled = !current.liveAvailable;
  if (document.activeElement !== el("cadence"))
    el("cadence").value = current.cadence;
  const active = !!current.state;
  el("preview").hidden = !active;
  el("standby").hidden = active;
  if (active && lastImage !== current.imageRevision) {
    previewFrame(current.imageRevision);
    lastImage = current.imageRevision;
  }
  if (!active) lastImage = -1;
};
events.onerror = () => text("status", "Reconnecting");
async function send(data) {
  try {
    const res = await fetch("/control", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw Error(await res.text());
    text("error", "");
  } catch (e) {
    text("error", e.message);
  }
}
if (consoleView) {
  el("gap-edges").onchange = () => {
    if (current.state) previewFrame(current.imageRevision);
  };
  document
    .querySelectorAll("[data-op]")
    .forEach(
      (b) =>
        (b.onclick = () => send({ op: b.dataset.op, slot: b.dataset.slot })),
    );
  el("dispatch").onsubmit = (e) => {
    e.preventDefault();
    send({ op: "order", text: el("instruction").value });
  };
  el("policy").onchange = (e) => send({ op: "policy", value: e.target.value });
  el("cadence").onchange = (e) =>
    send({ op: "cadence", value: +e.target.value });
  el("manual").onclick = () => send({ op: "manual", enabled: !current.manual });
  const keys = {
    KeyZ: 1,
    KeyX: 2,
    ShiftLeft: 4,
    Enter: 8,
    ArrowUp: 16,
    ArrowDown: 32,
    ArrowLeft: 64,
    ArrowRight: 128,
  };
  let mask = 0,
    lastPad = 0;
  function gamepadMask() {
    const pad = Array.from(navigator.getGamepads?.() ?? []).find(
      (p) => p?.mapping === "standard",
    );
    if (!pad) return 0;
    const buttons = [0, 1, 8, 9, 12, 13, 14, 15];
    let value = buttons.reduce(
      (acc, b, i) => acc | (pad.buttons[b]?.pressed ? 1 << i : 0),
      0,
    );
    if (pad.axes[0] < -0.5) value |= 64;
    if (pad.axes[0] > 0.5) value |= 128;
    if (pad.axes[1] < -0.5) value |= 16;
    if (pad.axes[1] > 0.5) value |= 32;
    return value;
  }
  function key(e, down) {
    if (
      !current.manual ||
      !keys[e.code] ||
      (down && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName))
    )
      return;
    e.preventDefault();
    if (e.repeat) return;
    mask = down ? mask | keys[e.code] : mask & ~keys[e.code];
    send({ op: "pad", mask });
  }
  window.onkeydown = (e) => key(e, true);
  window.onkeyup = (e) => key(e, false);
  window.onblur = () => {
    mask = 0;
    if (current.manual) send({ op: "pad", mask });
  };
  setInterval(() => {
    if (
      !current.manual ||
      current.status !== "Playing" ||
      !document.hasFocus()
    ) {
      mask = lastPad = 0;
      return;
    }
    const combined = mask | gamepadMask();
    if (combined || lastPad) send({ op: "pad", mask: combined });
    lastPad = combined;
  }, 100);
}
