![One walnut desk, shown left to right as a photo, depth, surface normals, physics materials, elevation, and the finished game with a golf ball lined up to bank off a notebook into the cup](docs/banner.jpg)

# PhotoPutt

A mini-golf game played on a photo. [Nano Banana 3](https://ai.google.dev/gemini-api/docs) (`gemini-nano-banana-3`) works out the photo's depth, surfaces, and materials, the browser rebuilds the tabletop as a golf course, and you putt around whatever was on it. Move the objects, take another photo, get a new course.

- **One course included**, a cozy living room, playable without an API key.
- **Bring your own desk**: upload any photo of a desk, table, or floor and play it about a minute later.
- **Plays like it looks**: mugs bounce the ball, keyboards become ramps, felt slows it down, and it can roll behind a bottle and out the other side.

## Quick start

Requires [Node.js](https://nodejs.org) 22.18 or newer.

```bash
git clone https://github.com/ishuagrawal/photoputt.git
cd photoputt
npm install
npm run dev
```

Open <http://localhost:5173> and putt.

### Play your own photos (optional)

You need a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey).

```bash
cp .env.example .env   # then set GEMINI_API_KEY in .env
```

Restart the server and click **New photo**. Each scan makes three Nano Banana 3 calls, billed to your key, and is saved in your browser so a refresh won't lose it. Photos taken from above play best.

You can also paste a key into the dialog instead; it stays in that browser's local storage. A key in `.env` stays on the dev server and is never bundled.

No key? **Quick local preview** makes a rough guess from color alone, with no real 3D. **Import maps** takes depth and normal maps you already made in AI Studio.

### Production build

```bash
npm run build     # type-checks and bundles the game into dist/
npm run preview   # serves it
```

On a static host there is no server to hold your key, so the app calls Gemini directly with the key pasted in Settings.

## How to play

![Lining up a bank shot on a walnut desk, with the dotted aim line bouncing off a notebook toward the cup](docs/play.jpg)

1. **Aim** by dragging back from the ball. The dots show the real shot, first bounce included.
2. **Let go** to putt. Right-click or <kbd>Esc</kbd> cancels.
3. **Move the hole** by dragging it before your first stroke. The **Move** button repositions the tee too.
4. **Switch lens** to see the photo the way Nano Banana 3 does.

| Key | Does |
| --- | --- |
| Arrow keys | Aim |
| <kbd>Space</kbd> | Putt |
| <kbd>Z</kbd> | Undo |
| <kbd>R</kbd> | Restart the hole |
| <kbd>N</kbd> | Deal a new hole |
| <kbd>1</kbd> to <kbd>5</kbd> | Switch lens |
| <kbd>M</kbd> | Mute |

## How it works

### 1. Nano Banana 3 reads the photo

Three plain-English prompts ([`src/perception/prompts.ts`](src/perception/prompts.ts)) each return an image aligned with the photo:

| Photo | Depth |
| :---: | :---: |
| ![Desk photo](docs/layers/desk-photo.jpg) | ![Depth map](docs/layers/desk-depth.jpg) |
| The input | Distance in meters, for the 3D shape |

| Surface normals | Physics materials |
| :---: | :---: |
| ![Normal map](docs/layers/desk-normals.jpg) | ![Physics map](docs/layers/desk-physics.jpg) |
| Which way surfaces face, for slopes and bounces | Friction, bounciness, and role, one per color channel |

### 2. The browser builds a course

1. **Decode** the map colors back into meters, directions, friction, and bounce.
2. **Find the table**, so a photo taken at an angle has no phantom downhill.
3. **Flatten** the depth into a top-down grid, filling in what's hidden behind tall objects.
4. **Deal a hole** by picking a tee and a cup the ball can actually get between.

### 3. You putt on it

Physics runs on the table, not on the screen, so perspective never bends a putt. The ball is simulated 480 times a second, with ramps, ledges, curved bounces, and lip-outs at the cup. The aim line is that same simulation, run ahead of time.

WebGL then ray-traces the ball, the cup, and the ball's shadow against the photo's depth, which is how the ball passes behind things.

## Project structure

```text
├── index.html
├── src/
│   ├── App.tsx        # Wires the game to the interface
│   ├── perception/    # Prompts, Gemini calls, and map decoding
│   ├── physics/       # Course building, ball physics, hole placement
│   ├── rendering/     # Ball and cup shaders, aim line, flag, lenses
│   ├── game/          # Game session, saved scans, settings
│   ├── components/    # Score, toolbar, and dialogs
│   ├── audio/         # Sound effects
│   └── demos/         # Built-in course and the ray tracer that renders it
├── server/            # Keeps your API key out of the browser
├── public/demos/      # Built-in course photo and maps
├── scripts/           # Demo course generator
├── tests/             # Unit tests
└── docs/              # README images
```

## Development

| Command | Does |
| --- | --- |
| `npm run dev` | Starts the dev server |
| `npm test` | Runs the unit tests |
| `npm run typecheck` | Type-checks without building |
| `npm run bake` | Re-renders the built-in course (a few minutes). Add `-- --maps` for the maps only |

## License

[MIT](LICENSE)
