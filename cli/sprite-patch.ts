// Makes sprite sheets to draw over, and turns a finished sheet into an IPS
// patch that replaces Mario's drawings.
//
//   node cli/sprite-patch.ts --set=big --template=run/big.png [--sheet=art.png] [--faces=left]
//   node cli/sprite-patch.ts --set=big --sheet=art.png --out=patches/name.ips [--faces=left]
//   node cli/sprite-patch.ts --colours=plain:21-36-17,player2:16-36-07 --out=patches/name.ips
//   node cli/sprite-patch.ts --join=small.ips,big.ips,map.ips --out=patches/name.ips
//
// --set is one of:
//   small     small Mario: one row of 16×16 frames (the default)
//   big       Super Mario, which Fire Mario shares: a grid of 24×32 frames
//   raccoon, frog, tanooki, hammer     the other suits, the same way
//   map       the figures on the world map: one row of 16×32 frames
//
// The template is the set's frames read from your own ROM, each showing the
// pose to redraw. With --sheet, drawings already made are shown in place. It
// holds the game's own drawings, so keep it out of the repository.
//
// A patch holds only the tiles whose pixels differ from the game's, so a frame
// left alone costs nothing and the patch can be shared. The game builds many
// frames from the same tiles (one head serves several poses). Where two frames
// redraw a shared tile differently, the first is used and the other is named.
//
// Each frame uses up to three colours and transparency; they are matched to
// Mario's red, skin and black, whatever colours the suit shows in the game.
// Frames face right unless --faces=left. The patch applies to the US PRG1 ROM.
//
// --colours changes what those three colours are: the main colour, the skin
// and the outline, as the NES's colour numbers in hex (Mario's own are
// 16-36-0F). The names are plain (the first player's own colours, which small,
// Super and Raccoon Mario show), player2 (the second player's, green in the
// game), fire, raccoon, frog, tanooki and hammer. This is the one kind of
// patch here that changes the game's program rather than its drawings: the
// colours sit in three tables there. Two short pieces of code change as well:
// the one that colours the figure when the map is drawn, which in the game can
// only swap the second player's red for green, and, when raccoon is named, the
// branch that sends Raccoon Mario to the player's own colours in a level.
//
// --join puts several patches into one file, the later ones over the earlier.
import { readFileSync, writeFileSync } from "node:fs";
import { makeIps, readIps } from "../lib/emulator/ips.ts";
import { decodePng, encodePng } from "../lib/emulator/png.ts";
import { option } from "../lib/shared/cli.ts";

// Sprites are 8 pixels wide and 16 high: two tiles, named here by the upper
// one. A part is one sprite of a frame: where it sits, which 1K graphics bank
// and tile it shows, and whether the game mirrors it there.
type Part = { x: number; y: number; bank: number; tile: number; flip?: boolean };
type Frame = { name: string; parts: Part[] };
type Layout = { width: number; height: number; perRow: number; frames: Frame[] };

const PRG = 16, CHR = 16 + 16 * 0x4000;
// In the program: 81 frames of six tiles (three sprites above, three below;
// $F1 is none), the bank each frame adds to its suit's first bank, and those
// first banks by suit.
const FRAME_TILES = PRG + 0x3ac51, FRAME_PAGES = PRG + 0x3ae37, FRAME_COUNT = 81;
const SUIT_BANK = { big: 0x54, raccoon: 0x00, frog: 0x50, tanooki: 0x40, hammer: 0x44 };
const SMALL_BANK = 83, MAP_BANKS = [32, 34, 35];
// Colour numbers in Mario's palette.
const INK = [[0xb5, 0x31, 0x20], [0xff, 0xcc, 0xc5], [0, 0, 0]];

function smallLayout(): Layout {
  const pair = (name: string, left: number, right: number): Frame => ({ name, parts: [
    { x: 0, y: 0, bank: SMALL_BANK, tile: left }, { x: 8, y: 0, bank: SMALL_BANK, tile: right }] });
  return { width: 16, height: 16, perRow: 14, frames: [
    pair("stand", 0x04, 0x06),
    pair("walk", 0x00, 0x02),
    pair("jump", 0x18, 0x1a),
    pair("full-speed run 1", 0x34, 0x36),
    pair("full-speed run 2", 0x30, 0x32),
    pair("full-speed jump", 0x0e, 0x3e),
    pair("skid", 0x20, 0x22),
    pair("seen from behind (pipes, doors, climbing)", 0x08, 0x0a),
    // One column, which the game draws twice, the second time mirrored.
    { name: "losing a life (one half, mirrored)", parts: [
      { x: 0, y: 0, bank: SMALL_BANK, tile: 0x0c }, { x: 8, y: 0, bank: SMALL_BANK, tile: 0x0c, flip: true }] },
    pair("swim 1", 0x24, 0x26),
    pair("swim 2", 0x28, 0x2a),
    pair("swim 3 (left half is swim 2's)", 0x28, 0x2e),
    // Not seen in play yet; by their look, kicking a shell and one more swimming or sliding half.
    pair("other 1", 0x1c, 0x1e),
    pair("other 2 (left half is swim 2's)", 0x28, 0x2c),
  ] };
}

function suitLayout(rom: Buffer, first: number): Layout {
  const frames: Frame[] = [];
  for (let f = 0; f < FRAME_COUNT; f++) {
    const tiles = rom.subarray(FRAME_TILES + f * 6, FRAME_TILES + f * 6 + 6), page = rom[FRAME_PAGES + f];
    // The last bank of the set that small Mario and the Frog Suit share is small Mario's,
    // and frames with nothing in the upper row there are his in every set.
    if (page === 3 && (first === SUIT_BANK.frog || tiles.subarray(0, 3).every((t) => t === 0xf1))) continue;
    const parts: Part[] = [];
    tiles.forEach((tile, i) => {
      // Tiles from $40 up belong to other things on screen (the shoe, for one), not to Mario's bank.
      if (tile >= 0x40) return;
      const column = i % 3, row = Math.floor(i / 3);
      // A sprite repeated beside itself is drawn mirrored: the views from in front and behind.
      parts.push({ x: column * 8, y: row * 16, bank: first + page, tile: tile & 0x3e, flip: column === 1 && tiles[row * 3] === tile });
    });
    if (parts.length) frames.push({ name: "game frame " + f, parts });
  }
  return { width: 24, height: 32, perRow: 9, frames };
}

function mapLayout(): Layout {
  const [low, middle, high] = MAP_BANKS;
  const mirrored = (y: number, bank: number, tile: number): Part[] => [{ x: 0, y, bank, tile }, { x: 8, y, bank, tile, flip: true }];
  return { width: 16, height: 32, perRow: 8, frames: [
    { name: "small (the game mirrors it to walk)", parts: [{ x: 0, y: 16, bank: low, tile: 0x2c }, { x: 8, y: 16, bank: low, tile: 0x2e }] },
    { name: "big and fire (head is one half, mirrored)", parts: [...mirrored(0, middle, 0x30), { x: 0, y: 16, bank: middle, tile: 0x32 }, { x: 8, y: 16, bank: middle, tile: 0x36 }] },
    { name: "raccoon (head is one half, mirrored; legs are big Mario's)", parts: [...mirrored(0, middle, 0x38), { x: 0, y: 16, bank: middle, tile: 0x32 }, { x: 8, y: 16, bank: middle, tile: 0x36 }] },
    { name: "frog 1 (one half, mirrored)", parts: [...mirrored(0, middle, 0x2e), ...mirrored(16, high, 0x10)] },
    { name: "frog 2 (one half, mirrored)", parts: [...mirrored(0, middle, 0x3e), ...mirrored(16, high, 0x12)] },
    { name: "tanooki 1 (one half, mirrored)", parts: [...mirrored(0, middle, 0x2c), ...mirrored(16, high, 0x00)] },
    { name: "tanooki 2 (one half, mirrored)", parts: [...mirrored(0, middle, 0x3c), ...mirrored(16, high, 0x02)] },
    { name: "hammer (head is one half, mirrored)", parts: [...mirrored(0, middle, 0x2a), { x: 0, y: 16, bank: high, tile: 0x0c }, { x: 8, y: 16, bank: high, tile: 0x0e }] },
  ] };
}

const set = option("set") ?? "small", sheetPath = option("sheet"), out = option("out"), template = option("template"),
  faces = option("faces") ?? "right", colours = option("colours"), join = option("join");
const sets = ["small", ...Object.keys(SUIT_BANK), "map"];
if (((colours || join) ? !out || Boolean(sheetPath || template) : !template && (!sheetPath || !out)) ||
    !["left", "right"].includes(faces) || !sets.includes(set))
  throw Error("Usage: node cli/sprite-patch.ts [--set=" + sets.join("|") + "] --template=run/name.png [--sheet=art.png] [--faces=left]\n" +
    "   or: node cli/sprite-patch.ts [--set=...] --sheet=art.png --out=patches/name.ips [--faces=left]\n" +
    "   or: node cli/sprite-patch.ts --colours=plain:21-36-17,player2:16-36-07 --out=patches/name.ips\n" +
    "   or: node cli/sprite-patch.ts --join=a.ips,b.ips --out=patches/name.ips");

if (join) {
  const names = join.split(",").map((name) => name.trim()).filter(Boolean);
  const records = names.flatMap((name) => readIps(readFileSync(name)));
  writeFileSync(out!, makeIps(records));
  console.log(`${out}: ${names.length} patches joined, ${records.length} records.`);
  process.exit(0);
}

if (colours) {
  // Where each suit's three colours are, in the program.
  // In a level (bank 8): one table of four bytes an entry, colours in the last three. Entries 0 and
  // 1 are the two players' own colours, which small, Super and Raccoon Mario show; the rest go by suit.
  // On the map, when an item is used (bank 26): four bytes an entry, colours first, nine entries by
  // the figure's form for the first player and nine more for the second.
  // On the map, when it is drawn (bank 27): the first player's nine entries only. The game gives the
  // second player those too, with green in place of red, which cannot say what else to change.
  const LEVEL = PRG + 0x1052a, ITEM = PRG + 0x3456f, DRAWN = PRG + 0x3781c, RACCOON_BRANCH = PRG + 0x10555;
  const DRAWN_CODE = PRG + 0x378c7, DRAWN_SPARE = PRG + 0x37810, SECOND = 36;
  const suits = { plain: 0, player2: 1, fire: 2, raccoon: 3, frog: 4, tanooki: 5, hammer: 6 };
  const asked = new Map<string, number[]>();
  for (const part of colours.split(",")) {
    const [suit, numbers = ""] = part.trim().split(":"), three = numbers.split("-").map((n) => Number.parseInt(n, 16));
    if (!(suit in suits) || three.length !== 3 || !/^[0-9a-f]{1,2}-[0-9a-f]{1,2}-[0-9a-f]{1,2}$/i.test(numbers) || three.some((n) => n > 0x3f))
      throw Error(`"${part}": give a name (${Object.keys(suits).join(", ")}), a colon, and three NES colour numbers in hex, such as fire:21-36-17`);
    asked.set(suit, three);
  }
  // The map's forms that show the player's own colours: small, Super, and Raccoon Mario with and
  // without the P-Wing (3 and 8), unless Raccoon Mario is given colours of his own.
  const raccoonForms = [3, 8], ownForms = [0, 1, ...(asked.has("raccoon") ? [] : raccoonForms)];
  const records: { offset: number; data: Buffer }[] = [];
  const put = (offset: number, data: number[]) => records.push({ offset, data: Buffer.from(data) });
  for (const [suit, three] of asked) {
    const n = suits[suit];
    put(LEVEL + 4 * n, three);
    if (suit === "plain") for (const form of ownForms) for (const table of [ITEM, DRAWN]) put(table + 4 * form, three);
    else if (suit === "player2") for (const form of ownForms) put(ITEM + SECOND + 4 * form, three);
    else for (const form of suit === "raccoon" ? raccoonForms : [n]) for (const table of [ITEM, ITEM + SECOND, DRAWN]) put(table + 4 * form, three);
  }
  // CMP #3 / BEQ sends Raccoon Mario to the player's entry: without the branch he reads his own.
  if (asked.has("raccoon")) put(RACCOON_BRANCH, [0xea, 0xea]);
  if (asked.has("plain") || asked.has("player2") || asked.has("raccoon")) {
    // The drawn map's routine, rewritten in its own space. The list it searched for the form held
    // 0 to 8 in order, so the form serves as it is; the list's room now holds the second player's
    // entry and, for each form, where the second player's colours are (0 is that entry).
    const second = Array.from({ length: 9 }, (_, form) => ownForms.includes(form) ? 0 : 12 + 4 * form);
    put(DRAWN_SPARE, [...(asked.get("player2") ?? [0x1a, 0x36, 0x0f]), ...second]);
    put(DRAWN_CODE, [
      0xae, 0x26, 0x07, //   LDX $0726    the player
      0xbc, 0x46, 0x07, //   LDY $0746,X  the form
      0xc0, 0x09, //         CPY #9
      0xb0, 0x28, //         BCS done
      0x98, 0x0a, 0x0a, //   TYA / ASL / ASL
      0x69, 0x0c, //         ADC #12      the form's entry, counted from the spare room
      0xe0, 0x00, //         CPX #0
      0xf0, 0x03, //         BEQ +3
      0xb9, 0x13, 0xb8, //   LDA $B813,Y  the second player's place for this form
      0xa8, //               TAY
      0xb9, 0x10, 0xb8, 0x8d, 0xef, 0x7d, // LDA $B810,Y / STA $7DEF
      0xb9, 0x11, 0xb8, 0x8d, 0xf0, 0x7d, // LDA $B811,Y / STA $7DF0
      0xb9, 0x12, 0xb8, 0x8d, 0xf1, 0x7d, // LDA $B812,Y / STA $7DF1
      0x60, //               RTS
    ]);
  }
  records.sort((a, b) => a.offset - b.offset);
  writeFileSync(out!, makeIps(records));
  console.log(`${out}: colours for ${[...asked.keys()].join(", ")}, ${records.length} records.` +
    (asked.has("raccoon") ? " Both players' Raccoon Mario takes the raccoon colours with this." : ""));
  process.exit(0);
}

// Always the unpatched ROM: what is in it decides which tiles a sheet changes.
delete process.env.ROM_PATCHES;
const rom = readFileSync((await import("../lib/emulator/rom.ts")).findRom());
if (rom[6] & 4) throw Error("This ROM has a trainer; use a plain iNES file");
const layout = set === "small" ? smallLayout() : set === "map" ? mapLayout() : suitLayout(rom, SUIT_BANK[set]);
const { width, height, perRow, frames } = layout, rows = Math.ceil(frames.length / perRow);

// A tile pair as 8×16 colour numbers, from the ROM or from what a sheet changes it to.
const offset = (part: Part) => CHR + part.bank * 1024 + part.tile * 16;
const fromRom = (part: Part) => Array.from({ length: 128 }, (_, i) => {
  const at = offset(part) + (i >> 6) * 16, x = i & 7, y = (i >> 3) & 7;
  return ((rom[at + y] >> (7 - x)) & 1) | (((rom[at + 8 + y] >> (7 - x)) & 1) << 1);
});
const changed = new Map<number, { pixels: number[]; by: string }>();
const current = (part: Part) => changed.get(offset(part))?.pixels ?? fromRom(part);

if (sheetPath) {
  const sheet = decodePng(readFileSync(sheetPath));
  if (sheet.width % width || sheet.height % height || sheet.width > perRow * width || sheet.height > rows * height)
    throw Error(`A "${set}" sheet is up to ${perRow} frames across and ${rows} down, each ${width}×${height} pixels`);
  const ink = (x: number, y: number) => {
    const at = (y * sheet.width + x) * 4;
    if (sheet.data[at + 3] < 128) return 0;
    const distance = INK.map((c) => c.reduce((sum, v, i) => sum + (v - sheet.data[at + i]) ** 2, 0));
    return distance.indexOf(Math.min(...distance)) + 1;
  };
  frames.forEach((frame, n) => {
    const left = (n % perRow) * width, top = Math.floor(n / perRow) * height;
    if (left >= sheet.width || top >= sheet.height) return;
    for (const part of frame.parts) {
      // The game keeps Mario facing left: a sheet facing right is read mirrored.
      const pixels = Array.from({ length: 128 }, (_, i) => {
        const x = part.x + (part.flip ? 7 - (i & 7) : i & 7), y = part.y + (i >> 3);
        return ink(left + (faces === "right" ? width - 1 - x : x), top + y);
      });
      const original = fromRom(part), earlier = changed.get(offset(part));
      if (pixels.every((v, i) => v === original[i])) continue;
      if (!earlier) changed.set(offset(part), { pixels, by: frame.name });
      else if (!pixels.every((v, i) => v === earlier.pixels[i]))
        console.log(earlier.by === frame.name
          ? `"${frame.name}": the game draws one half and mirrors it, and the two halves here differ; the first is used.`
          : `"${frame.name}" shares a tile with "${earlier.by}" and draws it differently; the drawing in "${earlier.by}" is used.`);
    }
  });
}

if (template) {
  const rgba = Buffer.alloc(perRow * width * rows * height * 4);
  frames.forEach((frame, n) => {
    const left = (n % perRow) * width, top = Math.floor(n / perRow) * height;
    for (const part of frame.parts) current(part).forEach((v, i) => {
      if (!v) return;
      const x = part.x + (part.flip ? 7 - (i & 7) : i & 7), y = part.y + (i >> 3);
      rgba.set([...INK[v - 1], 255], ((top + y) * perRow * width + left + (faces === "right" ? width - 1 - x : x)) * 4);
    });
  });
  writeFileSync(template, encodePng(perRow * width, rows * height, rgba));
  console.log(`${template}: ${frames.length} frames of ${width}×${height}, ${perRow} to a row, facing ${faces}.` +
    (set === "small" || set === "map" ? "\n" + frames.map((f, i) => `  ${i + 1}. ${f.name}`).join("\n") : ""));
}

if (out) {
  if (!changed.size) throw Error("The sheet changes nothing: every frame matches the game's own drawing");
  // Neighbouring tiles go into one record.
  const records: { offset: number; data: Buffer }[] = [];
  for (const at of [...changed.keys()].sort((a, b) => a - b)) {
    const data = Buffer.alloc(32), { pixels } = changed.get(at)!;
    pixels.forEach((v, i) => {
      const base = (i >> 6) * 16, x = i & 7, y = (i >> 3) & 7;
      data[base + y] |= (v & 1) << (7 - x);
      data[base + 8 + y] |= (v >> 1) << (7 - x);
    });
    const last = records.at(-1);
    if (last && last.offset + last.data.length === at) last.data = Buffer.concat([last.data, data]);
    else records.push({ offset: at, data });
  }
  writeFileSync(out, makeIps(records));
  console.log(`${out}: ${changed.size} of the set's sprites redrawn, ${records.length} records.`);
}
