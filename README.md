# Super Neurio 3

An integration that lets [Neuro-sama](https://www.twitch.tv/vedal987), or any AI that speaks the [Neuro SDK](https://github.com/VedalAI/neuro-sdk), play Super Mario Bros. 3 on a real NES emulator, with a browser window built for streaming it.

The AI does not press buttons. At each decision the game pauses, the integration tries out a set of moves on copies of the game, and the AI picks one from a numbered list: "3. Long jump right → lands at (2296,368), 61 frames, safe". The integration then plays that move with ordinary controller input. Most options are compound: the move, then the suggested moves after it, about two seconds of play in all, tried out ahead of time as one. On the world map the AI chooses where to go and which items to use.

> **You need your own copy of the game.** No ROM, no Nintendo code and no game graphics are in this repository. This is an unofficial fan project, not affiliated with or endorsed by Nintendo or by Vedal.

## What it does

- **Plays one continuous game.** From power-on through the title screen, the world map and each stage, with the game's own lives, power-ups, items and game overs.
- **Streams it without visible pauses.** The game runs ahead as fast as it can and waits for each decision. The window plays the result back from a buffer at a steady speed, slows down smoothly when the buffer runs low, and keeps the sound at its normal pitch.
- **Shows the thinking.** The window draws every move on offer over the game picture, highlights the one chosen, and lists the menu and goals beside it.
- **Runs without an AI.** A built-in mock player picks from the same menus, for testing and for trying it out.

## How far it gets

This is a research prototype. Expect rough edges.

- With the mock player choosing the suggested move 90% of the time and ten lives per stage, 105 of the game's 107 courses clear when each is started from its entrance.
- Played as one continuous game from each world's start with ten lives, the mock has cleared Worlds 1 to 5, losing between none and eight lives in each. World 6 stops at 6-5 and 6-7, World 7 at 7-5, and World 8 reaches Bowser's castle after losing ten.
- Play with a live model through the SDK works for stages and the map, but has had far less testing than the mock.
- Map features such as rocks, drawbridges and the canoe have had little testing. The Warp Whistle is not supported.

## What you need

- **A computer running Linux or Windows** (64-bit, Intel or AMD).
- **Your own Super Mario Bros. 3 ROM**: the US release, revision PRG1 ("Rev A"), as an iNES `.nes` file. The integration reads the game's memory at addresses specific to that revision and refuses any other. The SHA-256 of the file's contents after the 16-byte header is `959fdd32c71735d6fb2bd16a646d39f4ee65623273dd035e6a968e991bd13ef8`.
- **A browser** for the window.
- **Optionally, something that speaks the Neuro SDK.** See [Playing with an AI](#playing-with-an-ai). Without one, the built-in mock player can play.

That is all for a release download, which brings its own copies of everything else. Building from source needs more; see [Setting up from source](#setting-up-from-source).

## Download and run

The easiest way is a release download from the [releases page](https://github.com/quarkboy/super-neurio-3/releases), for Linux or Windows. It contains everything except the game: nothing else needs installing.

1. Unpack it.
2. Put your ROM in its `roms` folder.
3. Run `./super-neurio-3` on Linux, or double-click `super-neurio-3.cmd` on Windows. Add `--mock` to try it without an AI.
4. Open <http://127.0.0.1:4183/>.

If something is missing, such as the ROM, or it is the wrong revision, the launcher says so. Settings go in a `.env` file beside the launcher; `.env.example` shows them. Options from [Running it](#running-it) go after the launcher's name.

The Windows download is new and has had little testing.

## Setting up from source

Do this instead if you want to change the code. It is only tested on Linux (developed on Fedora under WSL2). As well as the ROM and a browser, you need:

- **Rust**, a recent stable toolchain (the code uses the 2024 edition), and **Git**.
- **Node.js 22.18 or newer**, with npm. The scripts are TypeScript run directly by Node.

```sh
git clone https://github.com/quarkboy/super-neurio-3.git
cd super-neurio-3
mkdir -p roms && cp /path/to/your/game.nes roms/     # or set ROM_PATH in .env
(umask 077 && cp -n .env.example .env)
bash scripts/setup.sh
```

The setup script downloads the [TetaNES](https://github.com/lukexor/tetanes) emulator core at a pinned commit, applies this project's patches to it, builds the game host, installs the Node dependencies and runs `npm run doctor`. Run it again after pulling changes.

Then check the installation and run the tests:

```sh
npm run doctor
npm test
```

## Running it

From a release download:

```sh
./super-neurio-3 --mock            # Windows: super-neurio-3.cmd --mock
```

From a source checkout:

```sh
npm run gary:campaign -- --mock
```

Open <http://127.0.0.1:4183/>. The game waits at the title screen. In the panel beside the picture:

- **Who plays**: the mock player or the Neuro SDK.
- **Starting world** and **starting lives**.
- **Play a single level**: in place of a whole game, any one of the 91 courses, fortresses, airships and the like, played once from its entrance with one life. The starting world and lives then have no say.
- **Game options**, folded under the start settings: the mock's thinking time, the compound move length and how many options are compound, stopping when the starting world is cleared, and the ROM patches in `patches/`. Changing a patch reloads the title screen with the patched ROM.
- **Start game** begins. **Full reset** throws the game away and returns to the title screen.
- **Enable sound**, at the top right, turns on the game's audio.
- **Pause**, beside it, stops the picture, the sound and the game where they are, until it is pressed again. Any other button except the timing ones ends the pause first.

The first time a stage is entered its layout is analysed and cached under `run/`, which takes a few seconds.

The panel also has two folded sections:

- **On-screen annotations**: turn the move paths, move numbers, goal arrow and waiting message on or off.
- **Timing**: the playback speed, how far it may slow down, the buffer levels, and what to do when the stream is about to pause for a decision (wait, or make a move automatically).

For a streaming tool such as OBS, add the page as a browser source. `?sound` in the address turns sound on without a click, and `?hide=numbers,arrow` hides annotations.

Useful options, after the launcher's name or after `npm run gary:campaign --`. Those the panel also has only set what it starts with:

| Option | Meaning |
|---|---|
| `--mock` | Start with the mock player selected |
| `--sdk=ws://host:port` | The Neuro SDK address the panel starts with |
| `--world=3 --lives=9` | Starting world and lives |
| `--stream=0.5` | Playback speed; 1 is real time |
| `--compound=120` | How long a compound move aims to be, in frames; `0` offers single moves only |
| `--compound-options=3` | How many of the options in each list are made compound |
| `--patch=patches/neuro.ips` | Apply these ROM patches first, separated by commas (see below) |
| `--one-world` | End the game when the starting world is cleared |
| `--level=4-fort-2` | Play that one level, once, with one life, in place of a whole game |
| `--items=8,8,8` | Start with these item ids in the inventory (a development aid; 8 is a P-Wing) |
| `--wing-for=6-5` | The mock uses a P-Wing, if it carries one, before entering these stages (comma-separated) |
| `--think-ms=1500-4000` | How long the mock takes over each decision, to imitate a model |
| `--start` | Begin at once, without the Start button |
| `--no-stream` | No window; play as fast as possible and print the results |

The top of [cli/campaign.ts](cli/campaign.ts) lists the rest.

### ROM patches

`--patch=file.ips` (or `ROM_PATCHES=` in `.env`) applies standard IPS patches to a copy of your ROM before the game starts. Several are given with commas and applied in order. The copy goes in `run/patched/`; your ROM file is not changed.

Patches are meant for drawings. One that changes the game's program is applied with a warning, because the planner's knowledge of the game may then be wrong. Saved states only load with the same patches they were made with.

Three patches come with the project:

- [patches/neuro.ips](patches/neuro.ips) replaces Mario with a Neuro sprite: small, Super and Fire, Raccoon and Frog, and the figures on the world map. The Tanooki and Hammer suits still show Mario in a level.
- [patches/neuro-colours.ips](patches/neuro-colours.ips) changes the two players' own colours, the ones small, Super and Raccoon Mario show: a blue dress and brown hair for the first player, a red dress and dark brown hair for the second in a two-player game. The Fire, Frog, Tanooki and Hammer colours stay the game's. It is the one patch here that changes the program (see `--colours` below), so it is applied with the warning. Use it after `neuro.ips`: `--patch=patches/neuro.ips,patches/neuro-colours.ips`.
- [patches/neuro-small.ips](patches/neuro-small.ips) is the earlier patch for small Mario alone, built from the sheet beside it. `neuro.ips` has newer drawings of the same frames.

To make a patch from your own drawings, start from a template and draw over it:

```sh
node cli/sprite-patch.ts --set=small --template=run/small.png           # the sheet to edit, read from your ROM
node cli/sprite-patch.ts --set=small --sheet=art.png --out=patches/mine.ips   # the patch from the finished sheet
```

`--set` chooses what is drawn:

| Set | What it is | Sheet |
|---|---|---|
| `small` | Small Mario | one row of fourteen 16×16 frames |
| `big` | Super Mario; Fire Mario uses the same drawings | a grid of 24×32 frames, nine to a row |
| `raccoon`, `frog`, `tanooki`, `hammer` | The other suits | the same kind of grid |
| `map` | The figures on the world map, one or two for each suit | one row of eight 16×32 frames |

Each frame of a template shows the pose it replaces. Things to know when drawing:

- Three colours and transparency, the ones in the template. The game recolours them for each suit.
- Only frames that differ from the game's own drawing go into the patch, so anything left alone stays as it is.
- The suit grids are every frame in the game's table for that set of graphics. A few cells show scraps or numbers, not Mario: they belong to other suits, and should be left alone.
- The game builds many frames from the same pieces (one head serves several poses). If two frames redraw a shared piece differently, the tool uses the first and names the other.
- Some frames are one half drawn twice, the second time mirrored: the views from in front and behind, and most map figures.
- Add `--faces=left` to both commands for drawings that face left, and `--sheet=art.png` to the template command to see drawings already made in place.

A patch holds only the new drawings. A template holds the game's own, so write it under `run/`, which Git ignores. Patches for different sets can be used together: `--patch=a.ips,b.ips`. Or join them into one file:

```sh
node cli/sprite-patch.ts --join=small.ips,big.ips,map.ips --out=patches/mine.ips
```

The three colours can be changed as well:

```sh
node cli/sprite-patch.ts --colours=plain:21-36-17,player2:16-36-07 --out=patches/mine-colours.ips
```

Each name takes a main colour, the skin and the outline, as the NES's colour numbers in hex; Mario's own are `16-36-0F`.

| Name | Whose colours |
|---|---|
| `plain` | The first player's own: small, Super and Raccoon Mario |
| `player2` | The second player's own in a two-player game (green in the game) |
| `fire`, `frog`, `tanooki`, `hammer` | That suit, for both players |
| `raccoon` | Raccoon Mario, who otherwise shows the player's own colours; both players then get these |

Anything not named keeps the game's colours. Unlike the drawings, the colours are in the game's program, so such a patch brings the warning above. It changes nothing the planner reads. Besides the colour tables, two short pieces of code change: the one that colours the figure when the map is drawn (the game's can only turn the second player's red to green) and, with `raccoon`, the branch that sends Raccoon Mario to the player's own colours in a level.

## Playing with an AI

The integration is a Neuro SDK *game*: it connects to a WebSocket server that speaks the SDK and offers it actions. Any such server will do:

- **Neuro-sama herself**, if you have access.
- **[Gary](https://github.com/Govorunb/gary)**, a desktop app that puts a language model of your choice behind the SDK. The project was developed against it.
- **Randy** and the other test tools in the [Neuro SDK repository](https://github.com/VedalAI/neuro-sdk).

Set the address in `.env` as `NEURO_SDK_WS_URL`, or type it into the window's panel, choose **Neuro SDK** under "Who plays", and press Start.

### What the AI is offered

On the world map, four actions are registered:

| Action | Parameters | Does |
|---|---|---|
| `mario_list_items` | none | Lists what Mario carries, numbered, with what each item does |
| `mario_use_item` | `item` (number) | Uses that item |
| `mario_list_places` | none | Lists the places Mario can walk to and enter, numbered |
| `mario_go_to` | `place` (number) | Walks there and enters; ends the map turn |

Inside a stage, one:

| Action | Parameters | Does |
|---|---|---|
| `mario_move` | `decision`, `number` | Makes move `number` from the list given for that `decision` |

Each stage decision is an action force whose state gives a decision number, Mario's condition, a short-term goal, what is nearby and the numbered moves.

The first few moves in each list are compound. Such a line gives the first move with its forecast, then the moves that follow and where the whole of it ends: "Jump right → (287,368), 55f · safe · then run right ×2, jump right → ends at (520,368) after 160f in all". The follow-up moves are the ones the explorer would have suggested at each point, and the chain stops early when something needs a fresh decision: a new room, a fight, a suggested move that looks dangerous. Choosing the option plays the whole chain. In mock runs of all eight worlds this cut the number of decisions per minute of play by about a third, from about 41 to 25–28 in most worlds; pipe entries and other room changes still take a decision each. While the AI is thinking, the menus that would follow each compound option are prepared, so the next list is usually ready as soon as the move ends. Things that happen are sent as context messages: enemies stomped, power-ups, hits, lost lives, cleared stages, and the airship flying off.

When Mario has gone nowhere for a while (thirty decisions in a row on one life, all within about a screen), the list gains a last option: "Give up this life, which starts the stage again". It is one of the tested moves that killed him, so it appears only where such a move is in reach. It is never the suggested move, the mock never takes it, and it is not offered in a boss fight or while the screen scrolls by itself.

The integration follows the SDK's [best practices](https://github.com/VedalAI/neuro-sdk/blob/main/API/BEST_PRACTICES.md): one connection, action sets that change only between the map and a stage, every action answered, and each answer sent before the game acts on it.

## How it works

```
 browser window  ◄── frames, sound, menus ──  stream server ◄──┐
                                                                │
 Neuro SDK server ◄── actions, forces, context ──►  campaign runner ──► game host (Rust)
 (Neuro, Gary, …)                                   director + explorer        │
                                                                          NES emulator
```

- **Game host** ([src/](src/)): a Rust program around the TetaNES core. It plays the real game one frame at a time, saves and restores states, and runs many short "what if" plays on copies of the game. A second, logic-only core runs those forecasts much faster than the full emulator.
- **Level maps** ([lib/planner/platform-sectors.ts](lib/planner/platform-sectors.ts), [lib/planner/course-sectors.ts](lib/planner/course-sectors.ts)): each stage's tiles are read from the game and turned into a graph of platforms and the jumps between them, for route finding.
- **Director and explorer** ([lib/course/directed-course.ts](lib/course/directed-course.ts), [lib/course/decision-menu.ts](lib/course/decision-menu.ts)): at each decision they find a route, try candidate moves in the emulator, and build the numbered menu with what each move is forecast to do.
- **Compound moves** ([lib/course/compound-course.ts](lib/course/compound-course.ts)): plays the top options ahead on copies of the game to make each one about two seconds long, and prepares the next menus while the AI thinks.
- **Campaign runner** ([lib/campaign/play.ts](lib/campaign/play.ts), [lib/campaign/map.ts](lib/campaign/map.ts)): plays the whole game in order, including the world map, items and the airship chase.
- **SDK side** ([lib/sdk/gary-link.ts](lib/sdk/gary-link.ts), [lib/sdk/gary-map.ts](lib/sdk/gary-map.ts), [lib/sdk/gary-level.ts](lib/sdk/gary-level.ts)): the connection and the actions listed above.
- **Stream** ([lib/stream/watch.ts](lib/stream/watch.ts), [web/stream-watch.html](web/stream-watch.html), [lib/stream/time-stretch.ts](lib/stream/time-stretch.ts)): the buffer, the pacing, the pitch-preserving slow-down and the page.

"Gary" appears in many file and command names because the local Gary app stood in for Neuro during development.

## More to read

- [Project status and plan](docs/project-status-and-plan.md): what works, measured results, and the details of continuous play and the stream.
- [Developer guide](docs/developer-guide.md): architecture overview, logic core configuration, precomputation, mock/regression testing, and verification checks.
- [docs/experiments/](docs/experiments/): write-ups of individual experiments.

Other commands you may want:

| Command | Does |
|---|---|
| `npm run gary:mock -- --world=1` | The mock plays every stage of a world, each from its own entrance, and prints a scorecard |
| `npm run gary:regress` | A one-minute check of eight stages against a recorded baseline |
| `npm run courses:precompute` | Precomputes static stage sector graphs under `run/course-sectors/` |

## Tests

`npm test` runs everything. More than half of the test files need your ROM and the built game host; the rest (`npm run test:norom`) run without either. Run `npm run typecheck`, `npm run lint`, and `cargo clippy --all-targets -- -D warnings` to verify types, lint rules, and Rust checks.

## Credits

- [TetaNES](https://github.com/lukexor/tetanes) by Luke Petherbridge, the NES emulator core (MIT or Apache-2.0). It is downloaded at setup, not included here; this repository carries small patches to it in [scripts/](scripts/).
- [Neuro SDK](https://github.com/VedalAI/neuro-sdk) by Vedal AI.
- [Gary](https://github.com/Govorunb/gary) by Govorunb.
- ninjician, who drew the custom Neuro sprites in [patches/neuro.ips](patches/neuro.ips) and [patches/neuro-small.ips](patches/neuro-small.ips).
- Captain Southbird's annotated disassembly of Super Mario Bros. 3, the reference for the memory addresses and map tables this integration reads.

## Licence and legal

This project's own code is released under the [MIT licence](LICENSE). The emulator core it downloads at setup, TetaNES, has its own licence (MIT or Apache-2.0).

Super Mario Bros. 3 and Mario are trademarks of Nintendo. Neuro-sama is the creation of Vedal. This project contains none of Nintendo's code or art and requires a legally obtained copy of the game.
