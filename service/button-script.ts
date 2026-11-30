export const buttons = [
  "A",
  "B",
  "SELECT",
  "START",
  "UP",
  "DOWN",
  "LEFT",
  "RIGHT",
];
export const buttonNames = (mask) =>
  buttons.filter((_, i) => mask & (1 << i)).join("+") || "released";
export const languageCard =
  "Controller script syntax (one call per line):\n" +
  "call := hold(buttons, frames) | wait(frames)\n" +
  'buttons := a double-quoted string of one or more button names joined by "+".\n' +
  "frames := a positive integer. Choose the button names and durations. " +
  "hold presses exactly the specified buttons. wait releases all buttons. " +
  "A jumps. B runs. Total length: 1–300 frames at ~60 frames/s. Button names: " +
  buttons.join(", ") +
  ".";

export function compileScript(source, forgiving = false) {
  const steps = [],
    repairs = [];
  let frames = 0;
  const fail = (code, line, message) => ({
    ok: false,
    code,
    line,
    message,
    executed: 0,
  });
  let lines = source
    .split(/\r?\n/)
    .map((text, i) => ({ text: text.trim(), line: i + 1 }))
    .filter((x) => x.text);
  if (
    /^\x60{3}(?:lua)?$/i.test(lines[0]?.text) &&
    lines.at(-1)?.text === "\x60\x60\x60"
  )
    lines = lines.slice(1, -1);
  if (!lines.length) return fail("E_EMPTY", 1, "Enter a hold or wait call.");
  for (const { text, line } of lines) {
    let call = text;
    if (forgiving) {
      call = call.replace(/[“”]/g, '"');
      if (/^(?:wait\(\s*\d+|hold\(\s*"[A-Za-z+ ]+"\s*,\s*\d+)\s*$/.test(call))
        call += ")";
    }
    if (/^hold\(\s*"[^"]+"\s*\)$/.test(call))
      return fail(
        "E_DURATION_MISSING",
        line,
        'How many frames? Example: hold("RIGHT+B", 12).',
      );
    const hold = /^hold\(\s*"([^"]+)"\s*,\s*(\d+)\s*\)$/.exec(call);
    const wait = /^wait\(\s*(\d+)\s*\)$/.exec(call);
    if (!hold && !wait)
      return fail("E_SYNTAX", line, 'Use hold("RIGHT+A", 12) or wait(12).');
    const duration = Number(hold ? hold[2] : wait[1]);
    if (!Number.isSafeInteger(duration) || duration < 1)
      return fail("E_DURATION", line, "Use a positive integer frame count.");
    let mask = 0;
    let normalizedCase = false;
    for (const token of hold ? hold[1].split("+") : []) {
      const name = forgiving ? token.trim().toUpperCase() : token.trim();
      normalizedCase ||= name !== token.trim();
      if (!buttons.includes(name))
        return fail(
          "E_BUTTON_UNKNOWN",
          line,
          "Unknown button " + token + ". Buttons: " + buttons.join(", ") + ".",
        );
      mask |= 1 << buttons.indexOf(name);
    }
    if ((mask & 192) === 192 || (mask & 48) === 48)
      return fail(
        "E_DIRECTION",
        line,
        "Choose a single direction on each axis.",
      );
    frames += duration;
    if (frames > 300)
      return fail(
        "E_TURN_LIMIT",
        line,
        "This turn exceeds 300 frames. Shorten or split it.",
      );
    const canonical = mask
      ? 'hold("' + buttonNames(mask) + '", ' + duration + ")"
      : "wait(" + duration + ")";
    if (call !== text || normalizedCase)
      repairs.push({ line, original: text, canonical });
    steps.push({ line, mask, frames: duration, canonical });
  }
  return {
    ok: true,
    steps,
    frames,
    repairs,
    canonical: steps.map((s) => s.canonical).join("\n"),
  };
}
