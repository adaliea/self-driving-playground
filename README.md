# Self-Driving Playground

A web-based PID control playground for a top-down self-driving highway simulation. Users edit TypeScript autopilot code in a VS-Code-like editor and immediately see how the controller behaves with noisy sensors, traffic, assist overrides, and imperfect actuation.

![The playground: the autopilot editor on the left, the simulator and live PID telemetry on the right](docs/screenshots/playground.png)

## Screenshots

### Playground

The solo playground lives at `/playground`. **Explore telemetry** opens a fullscreen graph workspace for speed, lead vehicle, motor, steering, and PID signals.

![Telemetry explorer graphing speed, motor, and steering over the last 30 seconds](docs/screenshots/telemetry.png)

### Presentation

`/presentation` is an 18-slide talk deck, "Code a Self-Driving Car: Introduction to Control Systems". It hosts a race room, so the audience joins with the room code shown on the slides and races their own autopilots at the end. Arrow keys, Space, and clicker PageUp/PageDown move between slides.

| | |
| --- | --- |
| ![Title slide with the room code to join](docs/screenshots/presentation-title.png) | ![Mission slide: read the sensors, decide, race, next to a demo race](docs/screenshots/presentation-mission.png) |
| ![Bang-bang control slide with the live editor and simulator](docs/screenshots/presentation-editor.png) | ![Interactive PID slide with kp, ki, and kd sliders](docs/screenshots/presentation-pid.png) |

![Feedforward slide comparing a feedback-only car with a feedforward plus feedback car on the same curve](docs/screenshots/presentation-feedforward.png)

## Run

```bash
npm install
npm run dev
```

Build check:

```bash
npm run build
```

Cloudflare Workers preview and deployment:

```bash
npx wrangler login
npm run preview:cloudflare
npm run deploy:dry-run
npm run deploy
```

The Workers config in `wrangler.jsonc` serves the Vite build as static assets with single-page-app fallback, routes `/api/*` to the Worker first, and binds the `Room` Durable Object used for multiplayer. `npm run deploy` builds before deploying.

To hide the join screen's "Practice on your own instead" link (for example during a talk), set `HIDE_PRACTICE_LINK` to `true` on the Worker. Use a secret so deploys keep it: `npx wrangler secret put HIDE_PRACTICE_LINK`, or add it as a secret under the Worker's settings in the Cloudflare dashboard. Plain dashboard variables are replaced on every `wrangler deploy`. The app reads it from `/api/config`, so no rebuild is needed. Delete the secret to bring the link back.

Headless traffic/personality report:

```bash
npm run traffic:report -- --density 0.9 --runs 3 --seconds 90 --warmup 15 --start-speed 24
```

This runs built-in traffic outside the user-code runner and reports traffic wave strength, speed spread, physical clearance, lane-keeping quality, assigned-lane exits, road exits, flow, collision events, hard braking events, lane changes, and per-personality behavior. Use `--noisy-lanes`, `--noisy-vehicles`, `--actuator-variation`, or `--json` for alternate test modes.

Presenter load test: with `npm run dev` running, open `/bench/race.html?players=40` in the browser you'll present from, and keep the tab in front. It races that many copies of a driver through the real race engine, tick loop and renderer, then shows (and stores in `window.benchResult`) how close to real time the race ran (`realtime`, 1 = keeping up), the rendered frame rate, and how many drivers timed out or were benched. Options: `seconds` (measured time, after a 3 s warm-up), `driver` (example id, default `checkpoint-race-ready`), `busy` (extra ms of CPU per driver call, to stand in for heavier drivers), and `render=0` to leave out drawing.

## Multiplayer Races

Open `/host` on the presenter screen. It creates a room and shows a five-character code. Players open the site root `/` (or `/play/CODE`), enter the code and a display name, then use the normal editor and simulator to practice. **Submit to race** sends the current code once it compiles locally. The solo playground, with every example, lives at `/playground`.

Inside a room, players start from the talk starter (bang-bang motor control with **Steer for me** on) and only see that one example, with a **Start over** button to get back to it. Their code and settings are saved separately from the solo playground. Under **Host controls → Player toolbox**, the presenter chooses which toolbox helpers players can see; changes reach every player immediately. New rooms start with Adaptive Cruise, Fastest Lane and Lateral Velocity Steering locked. Locking only hides a helper from the menu and the Toolbox.ts tab; drivers that already call it keep working.

- The presenter's browser is authoritative. It compiles every submission and runs each player's driver in its own sandboxed iframe and worker, steps one shared simulation, and scores rounds. Other players never receive anyone's source.
- Every submission is test-driven on the server before it reaches the presenter (see **Submission validation** below). The button shows **Validating…** meanwhile; hover it for the result.
- Rounds restart automatically (default 90 s race, 12 s break, adjustable under **Host controls**). Each round uses a new seed and a shuffled starting grid. A player's latest successfully compiled version races until they submit another. New versions take over at the next round, and a version that fails to compile leaves the previous one racing.
- Score per round = meters driven − 150 per collision the player caused − 25 per collision they were involved in. Causing a collision also cuts throttle for 1.5 s. Fault goes to the follower in a rear-end, to a car that cuts in sharply, and in side contacts to the car moving sideways (or drifted farther from its lane). The leaderboard ranks total points across rounds and also shows each player's best round.
- A driver that exceeds its 28 ms budget for 30 consecutive steps, or sends its runner messages it wasn't asked for, is pulled off the road for the rest of the round. Runtime errors are reported back to that player.
- Race settings: noisy lanes and vehicles, actuator variation, no assists. Players can load the same settings locally with **Practice with race settings**.

### Submission validation

The room server test-drives each submission before it may race (`worker/validator.ts`, rules in `src/multiplayer/validation.ts`). It compiles the code with the editor's compiler, loads the driver into its own [Dynamic Worker](https://developers.cloudflare.com/dynamic-workers/) isolate with no network access, and runs a 30 s solo drive in race conditions (noise on, no assists). To keep it cheap, traffic is only simulated from 120 m behind to 320 m ahead of the test car instead of the race's 250 m / 820 m, with density raised to 0.58 so the car sees as much traffic as the race-sized window gives at 0.55. The seed comes from the room secret and the source, so identical code always gets the same verdict. A submission is rejected if it:

- spends more than 20% of the drive under 54 km/h without a slower car within 60 m ahead and without accelerating (parked, crawling, or coasting cars),
- causes more than 3 collisions,
- throws or times out for 45 steps in a row,
- takes longer than 28 ms (the race's per-step budget) for more than 10 steps, or
- uses up its 5 s of CPU for the drive, about 3.7 ms per step on average.

Rejected code never reaches the presenter, and the player's previous version keeps racing. Each validation uses about 1 s of CPU, and at most 3 run at once per room. This needs the Workers Paid plan, since Dynamic Workers aren't available on the free plan. Validation is a filter, not a guarantee: a driver that behaves for 30 s and then misbehaves will pass.

The room server is a Cloudflare Worker (`worker/`) with one Durable Object per room, using hibernatable WebSockets. `npm run dev` runs it locally through `@cloudflare/vite-plugin`. It stores players, their latest source, the round state, and the leaderboard for up to 24 hours of inactivity. It enforces a 64 KB source limit, a 3 s submission interval, and a maximum of 100 players per room, and only the host token may publish round state or leaderboards.

### Editor hints

The editor notices when someone seems stuck and offers help next to the code (`src/assist/`). It watches for code that hasn't compiled for a while, red underlines that stay, a repeating runtime error, a car that won't move, keeps causing crashes, weaves across its lane or keeps leaving it, and the room's test drive rejecting the same problem twice. After a problem has lasted a little while, its line glows and a lightbulb appears in the gutter. Clicking either opens a hint card; if nobody does, the card opens by itself 45 s later. Cards start with a gentle nudge, then go deeper one step at a time (the concept, typeset math where it helps, which line to look at, a small snippet to copy), with a chart of what the car was doing. **Not now** hides a problem for 3 minutes, and **Turn off hints** turns them off in that browser for that room or the playground (the status bar offers to turn them back on). The written hints are free and also run in the solo playground.

In a race room, hints follow the talk (`src/assist/talk.ts`). They only use what the presenter's latest checkpoint has covered and never suggest a Toolbox helper that is still locked. For example, a car leaving the road before the feedforward slide gets told to add a little gain, not feedforward. Someone whose code is behind the room on the part that's failing is pointed at the step the room is on, and at **Catch up to presenter**. The solo playground follows no talk, so its hints can use everything.

Hints also notice people who skip a step while their car still drives fine. Two and a half minutes after the presenter reaches a checkpoint, a player whose code still lacks one of the talk's steps (a PID for the motor, a PID for steering, or steering feedforward) gets a quieter nudge. Their line glows with the slide's own steps for that change. The card never opens by itself, never asks Claude, gives way to any real problem, and **Not now** dismisses it until the room moves on to another step. The presenter's stuck board counts these as **The talk’s next step**.

In a race room, the presenter can add an Anthropic API key under **Host controls → Editor hints**. When a written hint hasn't helped (the card has been open 50 s, or 15 s after the last written step) and the player has been active in the last two minutes, the card asks Claude (Claude Opus 5.5, low effort) for a hint about that player's own code. There is no button for it. The key belongs to that room only:

- It is checked with a free API call before it is saved, kept only in that room's Durable Object storage, and never sent back to any browser. Host controls show `sk-ant-…` and the last four characters.
- **Claude hints** turns them off for the room straight away, **Hints in players' editors** turns off all hints, and **Remove key** deletes the key. It is also deleted with the rest of the room after 24 hours without activity.
- Each room has a budget (default $100) and a per-player limit (default 8 Claude hints). The server reserves the most a call can cost before making it and charges the real cost from the response's token usage, so concurrent calls can't overspend. Calls are spaced at least 45 s apart per player, at most 6 run at once per room, and the same code and problem get the cached answer.
- To turn Claude hints off in every room without a redeploy, set `DISABLE_AI_HINTS` to `true` on the Worker as a secret (`npx wrangler secret put DISABLE_AI_HINTS`).
- If the key stops working (for example it is revoked or its spend limit is reached), the room stops calling Claude and Host controls show why. Set the key again to resume. It's worth using a key from a Console workspace with its own spend limit as a backstop.

With prompt caching (the 19K-token system prompt with the API, toolbox and checkpoints is cached for an hour), a hint costs about $0.013 and takes about 5 s; the first call in an hour costs about $0.16 because it writes the cache. Hints only go to the player they're about: other players and the presenter never see anyone's code. The presenter sees only counts: a **💡 N stuck** pill next to the controls button, and a **Stuck right now** list of how many players are stuck on each problem, so they can address the most common one with the whole room.

## Project Structure

```text
src/
  simulation/  deterministic road generation, sensors, vehicle physics, traffic, controllers
  rendering/   direct Canvas 2D renderer; simulator objects are not rendered through React
  sandbox/     TypeScript transpilation and sandboxed iframe/worker client
  toolbox/     insertable helper snippets and built-in controller examples
  types/       documented public autopilot API types
  ui/          React/Tailwind controls, Monaco editor, telemetry, toolbox menus
  multiplayer/ room protocol, host race engine and scoring, presenter and player views
worker/        Cloudflare Worker and room Durable Object
public/
  sandbox.html isolated browser sandbox host
```

## Autopilot API

User code should export or define:

```ts
export function autopilot(input: AutopilotInput): AutopilotOutput {
  return {
    motor: 0,
    steering: 0,
  };
}
```

`input.ego` includes `speed`, `heading` (radians, positive points right), `lateralVelocity` (sideways speed across the road in m/s, positive moving right), `yawRate`, and `laneIndex`.

The editor flags likely mistakes that still run with a yellow underline, such as creating a PID controller inside `autopilot`, where it would reset every tick.

The editor exposes documented public types for `AutopilotInput`, `AutopilotOutput`, vehicle detections, and lane-line samples. Vehicle detections include noisy ego-relative position, velocity, dimensions, and `relativeHeading` yaw. The simulator clamps invalid `motor` and `steering` values to `[-1, 1]` and ignores untrusted fields for physics.

## Sandbox Model

The main React app does not execute user code directly. It transpiles TypeScript to CommonJS JavaScript, then sends it by `postMessage` to `public/sandbox.html`, which is mounted as a hidden iframe with restrictive sandbox attributes. The iframe creates a Blob Web Worker for user code. Once the code loads, the iframe hands the app a `MessagePort` wired straight to that worker, and every autopilot call goes over it, so a race's drivers don't all queue behind the one thread that hosts the sandbox iframes.

The worker blocks common network and storage APIs where feasible, including `fetch`, `XMLHttpRequest`, `WebSocket`, `importScripts`, `localStorage`, `sessionStorage`, `indexedDB`, and `caches`. Because the worker runs user code, the app (`src/sandbox/SandboxClient.ts`) treats everything on the port as untrusted:

- Each call has a frame budget. A call that reports going over it, or never answers, gets the worker restarted with the same code (wiping what the driver remembers), and calls still queued move to the new worker.
- Anything on the port that isn't an answer to a call the app sent (a malformed message, an unknown or repeated call id) stops the runner until the next code load. So does a worker posting to the iframe page after loading. In a race, that driver is pulled off the road for the rest of the round.

Current limitations:

- This browser sandbox is a defense-in-depth MVP, not a full security boundary against a determined attacker.
- Browser memory limits cannot be precisely enforced from JavaScript.
- Multiplayer scoring trusts the presenter's browser, not the players' browsers. Fully server-side replay and scoring would need a controlled environment that can run untrusted code.

## Simulation Model

- Road generation is deterministic from a seed and uses smooth base curvature plus localized turn features sampled into a 3-lane highway.
- Vehicles use Frenet-like coordinates over the road centerline.
- Longitudinal dynamics include nonlinear acceleration, braking, and drag.
- Steering has actuator smoothing and road-curvature-relative heading dynamics.
- Traffic uses the same normalized controller output shape as ego controllers, with built-in lane centering, adaptive speed control, target-lane changes, varied driving personalities, and mixed lane-control models.
- Ego assist uses the same user-facing sensor inputs as user code, but runs stronger lateral-velocity lane keeping and adaptive cruise controllers.
- Sensors produce ego-relative oriented vehicle boxes and lane-line samples. Vehicle pose noise is anisotropic, distance-scaled, temporally correlated, occasionally heavy-tailed, filtered, and subject to missed detections. Lane-line sampling is denser near the ego vehicle.

The rationale, approximate error profile, source research, and physics-engine recommendation are documented in [Vision pose noise and vehicle physics](docs/vision-noise-and-physics.md).

Known simplifications:

- Tire dynamics, suspension, and exact collision geometry are intentionally simplified.
- Traffic decisions are local heuristics rather than full planning.
- Lane samples are generated from known road geometry with perception noise, not image processing.
- The player car has no declared target lane. To change lanes, steer toward an adjacent lane yourself (for example with `createLaneChooser` and `analyzeLane(input.laneLines, relativeLane)`). For collision blame, a player belongs to the lane it last settled in (centered and aligned), so drifting across a line without settling is judged as leaving your lane.

## Built-In Examples

The app includes:

- Starter: bang-bang (the talk's starting point)
- P-only lane keeping
- PID lane keeping
- PID lane keeping plus speed control
- Adaptive cruise
- Lane keeping with `Accelerate for me`
- Speed control with `Steer for me`
- Fastest lane (lane changes with a configurable minimum speed differential)
- Intentionally bad oscillating controller

The **Starter: bang-bang** example is the talk's starting point: half throttle, or coast when the car ahead is within 30 m, with **Steer for me** doing the steering.

The default example is a working PID lane-keeping controller with comments explaining the P, I, and D terms. PID terms appear automatically in telemetry, labeled with the controller variable name (for example, `lanePid` or `speedPid`). No debug configuration or return fields are needed. Each PID card includes a collapsed-by-default 30-second history graph of error, P, I, D, their sum, and the limited output. ECharts provides hover inspection, wheel zoom, drag panning, a range slider, and image export. Error uses a separate scale from output contributions. Open **Explore telemetry** for a single fullscreen graph workspace. The **Lead vehicle** group includes estimated forward speed, relative forward/lateral velocity, distance ahead, and lateral offset from the same tracked vehicle the controller sees. Missing leads produce gaps; positive relative forward velocity means the lead is pulling away. Select any combination of speed, lead vehicle, motor, steering, and PID signals from the searchable signal list. Add, rename, or remove graph tabs for separate selections, and adjust graph height. Vehicle plots compare autopilot commands, commands after assists, and actual actuation. History records while graphs are closed; **Hold history** freezes the view without pausing the simulation. Graphs use simulation time and reset when the simulation resets or code changes.

To plot anything else, call `graph(name, value, unit?)` from your autopilot code, for example `graph('lane offset', lane.centerOffset, 'm')`. Each call records one point per tick under the **graph()** group, and a new series is added to every graph tab the first time it appears. Series with the same unit share a y-axis; without one each gets its own scale. `graph` returns its value, so it can wrap an expression inline. It only feeds the charts and is a no-op during multiplayer server validation.

## Toolbox

The toolbox panel lists helpers from a virtual `autopilot-toolbox.ts` file, each with an animated diagram of what it does:

- `clamp`
- vehicle lane filtering and closest-vehicle-ahead
- stateful PID controller object (`createPidController`)
- lane reading (`analyzeLane`)
- speed feedforward (`speedFeedforward`)
- steering feedforward (`steeringFeedforward`)
- lateral velocity steering (`lateralVelocitySteering`)
- adaptive cruise target speed (`adaptiveCruiseTargetSpeed`)
- stateful fastest-lane chooser (`createLaneChooser`)

**Insert usage** puts the helper's call at the editor cursor, replacing any selection, so you can type `const steering = ` and insert the right-hand side. Helpers that keep state between ticks (the PID controller and the lane chooser) also add their declaration above `autopilot`, unless the file already declares it. The implementations stay out of `Autopilot.ts`, but Monaco can still navigate to them with Go to Definition / Ctrl-click, opening the read-only toolbox file at the definition.

### PID derivative smoothing

`createPidController` smooths its derivative over `derivativeSmoothing` seconds (default 0.05). That keeps D usable on noisy lane lines and stops it from slamming the brakes when a new car cuts in ahead. Set it to `0` for the raw derivative.

### Lateral velocity steering

`lateralVelocitySteering(input, targetLateralVelocity)` is the inner loop of a cascade: it steers so the car moves sideways at the requested speed, using the same controller as **Steer for me**. You supply the outer loop, for example a PID on `lane.centerOffset` with output limits of about ±1.5 m/s.

### Feedforward and wind

`speedFeedforward(targetSpeed)` returns the motor that holds a speed against drag, and `steeringFeedforward(curvature, speed)` returns the steering that follows a curve. Both are exact models of the car, so PID feedback only has to correct what they miss. On the speed side that is mostly wind: each run has a steady headwind or tailwind plus gusts (toggle **Wind** in Settings), which only an integral term can cancel.

### Lane reading

`analyzeLane(input.laneLines)` fits the nearest 3–15 meters of lane samples, weighting the
closest points most, and estimates center offset, heading, and curvature at ego. Use this local geometry
for steering so distant corner entries and exits do not advance the steering response.

For a longer 5–56 meter fit, select `"preview"` when planning speed:

```ts
const lane = analyzeLane(input.laneLines); // Local steering geometry.
const preview = analyzeLane(input.laneLines, 0, "preview"); // Upcoming road geometry.
// Pass -1 or 1 to analyze an adjacent lane, e.g. the one a lane chooser returns:
const relativeLane = laneChooser.update(input);
const nextLane = analyzeLane(input.laneLines, relativeLane);
```
