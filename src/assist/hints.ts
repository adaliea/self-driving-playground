import { checkpointTitle, helperUnlocked, roomReached, talkReached } from './talk';
import type { ActiveSignal, AssistTalk, HintStep } from './types';

/**
 * The written hints for a problem: 2–4 steps from a gentle nudge to a small snippet. Free to show,
 * so this is the help most stuck people see. Steps never hand over a whole solution.
 *
 * In a room, `talk` says where the presenter is: hints stick to what the talk has covered, never
 * suggest a locked helper, and offer "Catch up to presenter" to anyone behind on the part that's failing.
 *
 * Markdown is the HintStep subset. In these template strings, KaTeX backslashes are doubled (`\\frac`).
 */
export function writtenHints(signal: ActiveSignal, code: string, talk?: AssistTalk): HintStep[] {
  const context: HintContext = { signal, code, line: signal.line, facts: signal.facts, talk };
  switch (signal.id) {
    case 'compile-error':
      return compileErrorHints(context);
    case 'type-error':
      return typeErrorHints(context);
    case 'runtime-error':
      return runtimeErrorHints(context);
    case 'not-moving':
      return notMovingHints(context);
    case 'crashing':
      return crashingHints(context);
    case 'lane-weave':
      return laneWeaveHints(context);
    case 'leaving-road':
      return leavingRoadHints(context);
    case 'rejected':
      return rejectedHints(context);
    case 'next-step':
      return nextStepHints(context);
  }
}

interface HintContext {
  signal: ActiveSignal;
  code: string;
  line: number;
  facts: ActiveSignal['facts'];
  talk?: AssistTalk;
}

/** Toolbox helpers the presenter may still have locked, by the name people type. */
const TOOLBOX_HELPERS: Record<string, { id: string; title: string }> = {
  createPidController: { id: 'pid-controller', title: 'PID Controller Object' },
  closestVehicleAhead: { id: 'vehicle-filtering', title: 'Vehicle Filtering' },
  analyzeLane: { id: 'analyze-lane', title: 'Lane Reading' },
  speedFeedforward: { id: 'speed-feedforward', title: 'Speed Feedforward' },
  steeringFeedforward: { id: 'steering-feedforward', title: 'Steering Feedforward' },
  lateralVelocitySteering: { id: 'lateral-velocity', title: 'Lateral Velocity Steering' },
  adaptiveCruiseTargetSpeed: { id: 'adaptive-cruise', title: 'Adaptive Cruise Snippet' },
  createLaneChooser: { id: 'fastest-lane', title: 'Fastest Lane Selection' },
};

/** A last step for someone whose code is behind the room on the part that's failing. */
function catchUpStep(context: HintContext, missing: string): HintStep | undefined {
  const title = checkpointTitle(context.talk);
  if (!title) return undefined;
  return {
    title: 'Or catch up',
    markdown: `The presenter’s latest checkpoint is **${title}**, and your code doesn’t have ${missing} yet. **Catch up to presenter** in the editor bar loads the presenter’s version. It replaces your code, so copy anything you want to keep first.`,
  };
}

const GRAPH_TIP =
  'Tip: `graph(name, value, unit)` plots any number under the simulator, so you can watch what your code sees.';

// ---------------------------------------------------------------------------
// Code that won't compile, red underlines, runtime errors

function compileErrorHints(context: HintContext): HintStep[] {
  const error = String(context.facts.error ?? '');
  const where = context.facts.errorLine ? `line ${context.facts.errorLine}` : 'the line the error names';
  const specific = messageHints(error, context);
  if (specific) return specific;

  if (/expected|Unexpected token|Unterminated|Declaration or statement/i.test(error)) {
    return [
      {
        title: 'Something isn’t closed',
        markdown: `The compiler stopped reading at ${where}: *${error}*\n\nIt reads top to bottom, so the real mistake is often **just above** where it gives up.`,
      },
      {
        title: 'Match the pairs',
        markdown:
          'Every `{`, `(` and `[` needs its partner, and statements end with `;`. Click just after a `{`: the editor highlights its matching `}`. If it highlights the wrong one, the missing bracket is in between.\n\n- An `if (...) {` without its `}`\n- A `)` missing at the end of a call\n- A stray character from a half-finished edit',
      },
      {
        title: 'Undo is your friend',
        markdown:
          'If you can’t spot it, press **Ctrl+Z** (⌘Z on a Mac) until the error goes away, then redo your change in smaller steps. **Start over** in the editor bar brings back the starter if things get really tangled.',
      },
    ];
  }

  return [
    {
      title: 'Read the first error',
      markdown: `The compiler says: *${error}*\n\nFix the **first** error before the others: one mistake often causes several messages.`,
    },
    {
      title: 'Look just above',
      markdown: `Look at ${where} and the line above it. Hover the red underline in the editor for the full message and any suggestion.`,
    },
    {
      title: 'Back up a step',
      markdown:
        'Still stuck? **Ctrl+Z** (⌘Z) back to code that compiled, then make the change again a bit at a time. **Start over** brings back the starter.',
    },
  ];
}

function typeErrorHints(context: HintContext): HintStep[] {
  const error = String(context.facts.error ?? '');
  const specific = messageHints(error, context);
  if (specific) return specific;
  return [
    {
      title: 'TypeScript spotted something',
      markdown: `Line ${context.line} has a red underline: *${firstLine(error)}*\n\nThe code may still run, but TypeScript thinks something there won’t work as you expect.`,
    },
    {
      title: 'Hover for the details',
      markdown:
        'Hover the underline for the full message. Hovering a name like `input` or `lane` also shows what it contains. **API.d.ts** (the tab next to Autopilot.ts) lists every field the sensors give you.',
    },
    {
      title: 'Check the types line up',
      markdown:
        '`autopilot` must return `{ motor, steering }`, both numbers from −1 to 1. A common slip is returning something that might be `undefined`, or a whole object where a number belongs.',
    },
  ];
}

/** Hints for error messages that compile errors, red underlines and runtime errors share. */
function messageHints(error: string, context: HintContext): HintStep[] | undefined {
  const notFound = /Cannot find name '(\w+)'|(\w+) is not defined/.exec(error);
  if (notFound) {
    const name = notFound[1] ?? notFound[2];
    const helper = TOOLBOX_HELPERS[name];
    if (helper) {
      const locked = context.talk && !helperUnlocked(context.talk, helper.id);
      return [
        {
          title: `\`${name}\` isn’t available yet`,
          markdown: locked
            ? `\`${name}\` comes from the Toolbox (**${helper.title}**), which the presenter hasn’t unlocked yet. It appears when the talk gets there.`
            : `\`${name}\` comes from the Toolbox (**${helper.title}**). If it isn’t in the Toolbox menu, the presenter hasn’t unlocked it yet: it appears when the talk gets there.`,
        },
        {
          title: 'Use what’s unlocked',
          markdown:
            'Open **Toolbox** in the editor bar to see what you can use now. **Insert usage** adds a helper at your cursor along with any setup it needs, so the names always match.',
        },
      ];
    }
    const similar = closestName(name, context.code);
    return [
      {
        title: `What is \`${name}\`?`,
        markdown: `Nothing called \`${name}\` exists where line ${context.line} uses it.${similar ? ` Did you mean \`${similar}\`?` : ''} Names are case-sensitive: \`lead\` and \`Lead\` are different.`,
      },
      {
        title: 'Declare it before you use it',
        markdown:
          'A name has to be declared (`const`, `let` or `function`) before it’s used, and a `const` declared inside an `if { ... }` block only exists inside that block. Check spelling and where it was declared.',
      },
      {
        title: 'Let the editor finish it',
        markdown:
          'Start typing the name and pick it from the suggestions, or type `input.` to browse the sensor fields. That rules out typos.',
      },
    ];
  }

  if (/possibly 'undefined'|possibly undefined|reading '(?:relativeY|relativeX|relativeVy|relativeVx|speed)'/.test(error)) {
    return leadUndefinedHints(context);
  }
  return undefined;
}

function leadUndefinedHints(context: HintContext): HintStep[] {
  return [
    {
      title: 'Sometimes there’s no car ahead',
      markdown: `\`closestVehicleAhead(...)\` returns \`undefined\` when your lane is clear. Line ${context.line} reads a field from it anyway, which fails the moment the road opens up.`,
    },
    {
      title: 'Decide what “no car” means',
      markdown:
        'Pick a value for the empty-lane case. The starter treats it as a car far away:\n\n```ts\nconst closestVehicleDistance = lead ? Math.min(lead.relativeY, 100) : 100;\n```\n\nThe `? :` reads “if there is a lead, use its distance, otherwise 100 m”.',
    },
    {
      title: 'Guard every use',
      markdown:
        'Anywhere else you use `lead.something`, check `lead` first: `if (lead) { ... }`, or `lead?.relativeY ?? 100`. Then TypeScript’s red underline goes away too.',
    },
  ];
}

function runtimeErrorHints(context: HintContext): HintStep[] {
  const error = String(context.facts.error ?? '');
  const specific = messageHints(error, context);
  if (specific) return specific;

  const reading = /reading '(\w+)'/.exec(error)?.[1];
  if (reading) {
    return [
      {
        title: 'Something is undefined',
        markdown: `Your code reads \`.${reading}\` from something that is \`undefined\`, around line ${context.line}. It may work most of the time and fail only in some situations.`,
      },
      {
        title: 'Find out which value',
        markdown: `Hover the names on line ${context.line} while the simulation runs: the live value shows \`undefined\` for the culprit. Arrays can be empty too, so \`list[0]\` may be \`undefined\`.`,
      },
      {
        title: 'Guard it',
        markdown: 'Check before reading: `if (thing) { ... }`, or give a fallback with `thing?.field ?? fallback`.',
      },
    ];
  }

  if (/is not a function/.test(error)) {
    return [
      {
        title: 'Calling something that isn’t a function',
        markdown: `*${error}*\n\nLine ${context.line} calls something with \`(...)\` that isn’t a function. Often a typo in a method name, like \`lanePid.updat(...)\`.`,
      },
      {
        title: 'Check the name',
        markdown:
          'Type the object name and a dot, like `lanePid.`, and pick from the suggestions. A PID controller has `update(error, dt)`.',
      },
    ];
  }

  if (/call stack/i.test(error)) {
    return [
      {
        title: 'A function calls itself forever',
        markdown: 'A function ends up calling itself again and again, perhaps through another function, until JavaScript gives up.',
      },
      {
        title: 'Find the loop',
        markdown: `Check whether \`autopilot\`, or a function it calls, calls itself. Around line ${context.line} is a good place to start.`,
      },
    ];
  }

  return [
    {
      title: 'Your code throws an error',
      markdown: `*${error}*\n\nWhile it throws, the car gets no commands and just coasts.`,
    },
    {
      title: 'Narrow it down',
      markdown: `Hover the values around line ${context.line} while the simulation runs to see what they are. ${GRAPH_TIP}`,
    },
    {
      title: 'Back up a step',
      markdown: 'If it worked a moment ago, **Ctrl+Z** (⌘Z) back to the working version and redo the change in smaller steps.',
    },
  ];
}

// ---------------------------------------------------------------------------
// Driving problems

function notMovingHints(context: HintContext): HintStep[] {
  const maxMotor = numberFact(context, 'maxMotor');
  const averageMotor = numberFact(context, 'averageMotor');
  const followDistance = numberAssignment(context.code, /\bFOLLOW_DISTANCE\s*=\s*(-?[\d.]+)/);
  const hasPid = /createPidController/.test(context.code);

  const steps: HintStep[] = [
    {
      title: 'Your car is parked',
      markdown: `The road ahead is clear, but your car has barely moved. Your code’s **motor** has stayed at about **${fixed(averageMotor)}**${maxMotor !== undefined ? ` (never above ${fixed(maxMotor)})` : ''}. What would make it press the throttle?`,
    },
  ];

  if (followDistance !== undefined && followDistance >= 100) {
    steps.push({
      title: 'Always “too close”',
      markdown: `\`FOLLOW_DISTANCE\` is ${followDistance} m, but an empty lane counts as a car **100 m** ahead. So the car always thinks it’s too close and coasts. Try something like 30 m.`,
    });
  } else if (hasPid && averageMotor !== undefined && averageMotor < 0) {
    steps.push({
      title: 'Check the sign of the error',
      markdown:
        'Your PID is braking on an empty road. The error should be **positive when you’re too far back**, so the PID pushes the throttle:\n\n$$e = d_{ahead} - d_{target}$$\n\nIf it’s written the other way round, the PID brakes exactly when it should go.',
    });
  } else {
    steps.push({
      title: 'Motor is the throttle',
      markdown:
        '`motor: 1` is full throttle, `0` coasts and `-1` brakes. Coasting at 0 never gets the car going. Trace your code for the empty-road case: which value of `motor` does it reach?',
    });
  }

  steps.push({
    title: 'Watch the motor',
    markdown: `Look at line ${context.line}, where \`motor\` is decided. Add a graph just before the \`return\` and press Start to see it live. If the value is \`NaN\` (say, from dividing by zero), the simulator treats it as 0.`,
    snippet: "graph('motor', motor);",
  });
  return steps;
}

function crashingHints(context: HintContext): HintStep[] {
  const crashes = numberFact(context, 'atFaultCrashes') ?? 0;
  const seconds = numberFact(context, 'seconds');
  const minMotor = numberFact(context, 'minMotor');
  const code = context.code;
  const hasPid = /createPidController/.test(code);
  const neverBrakes = (minMotor ?? 0) > -0.05;
  const pidCannotBrake = /outputMin\s*:\s*0\b/.test(code);

  const steps: HintStep[] = [
    {
      title: 'Rear-ending the car ahead',
      markdown: `Your car caused ${crashes} crash${crashes === 1 ? '' : 'es'}${seconds ? ` in ${seconds} s` : ''}. It closes in on the car ahead faster than it can slow down. ${neverBrakes ? 'Your code never asks for the brake: is coasting enough?' : 'It brakes, but too late or too gently.'}`,
    },
    {
      title: 'Stopping takes room',
      markdown:
        'Coasting (`motor: 0`) slows the car only gently. Braking needs a negative motor, down to `-1`. And the distance you need grows fast with speed:\n\n$$d_{stop} \\approx \\frac{v^2}{2a}$$\n\nDouble the speed, four times the room. A fixed gap that is fine at 15 m/s is far too short at 30 m/s.',
    },
  ];

  if (hasPid) {
    steps.push({
      title: pidCannotBrake ? 'Your PID can’t brake' : 'Tune the distance PID',
      markdown: pidCannotBrake
        ? `Your PID has \`outputMin: 0\`, so the most it can do is coast. Set \`outputMin: -1\` so it can brake.`
        : `Look at line ${context.line}. If the gap shrinks a lot before the PID reacts, raise **kp**. If it brakes late and hard, raise **kd**: D reacts to how fast the gap is closing. A target gap that grows with speed helps too.`,
      snippet: pidCannotBrake ? undefined : 'const targetDistance = 7 + 1.0 * input.ego.speed; // about one second behind',
    });
  } else if (roomReached(context.talk, 'checkpoint-pid') && helperUnlocked(context.talk, 'pid-controller')) {
    // The room has moved past bang-bang, so a brake rule would only point back to where the talk was.
    steps.push({
      title: 'Let a PID set the motor',
      markdown: `The room is swapping bang-bang for a PID on the gap to the car ahead. On line ${context.line}, delete \`let motor = 0.5;\` and the if-blocks after it, type \`let motor = \`, then **Toolbox → PID Controller Object → Insert usage**. It feeds the PID how far the gap is from the distance you want, and brakes as well as accelerates.`,
    });
    const behind = catchUpStep(context, 'a distance PID');
    if (behind) steps.push(behind);
  } else {
    steps.push({
      title: 'Add a brake',
      markdown: `Look at line ${context.line}. Bang-bang only knows “go” and “coast”. A second rule for when the car ahead is really close lets it brake:`,
      snippet: 'if (closestVehicleDistance < 15) {\n  motor = -1;\n}',
    });
  }

  if (context.facts.steerAssist === false) {
    steps.push({
      title: 'Side swipes count too',
      markdown:
        'With **Steer for me** off, weaving into the next lane also causes crashes. If the crashes happen beside you rather than ahead, fix the steering first.',
    });
  }
  return steps;
}

function laneWeaveHints(context: HintContext): HintStep[] {
  const amplitude = numberFact(context, 'amplitude');
  const period = numberFact(context, 'periodSeconds');
  const saturated = context.facts.steeringSaturated === true;
  const lanePid = pidBlock(context.code, 'lanePid');
  const kd = lanePid ? numberAssignment(lanePid, /\bkd\s*:\s*(-?[\d.]+)/) : undefined;
  const kp = lanePid ? numberAssignment(lanePid, /\bkp\s*:\s*(-?[\d.]+)/) : undefined;
  const fixedGain = /centerOffset\s*\*\s*[\d.]+/.test(context.code);
  // Declaring lanePid isn't enough: the steering line has to call it.
  const steersWithPid = /\w+\.update\(\s*lane\.centerOffset/.test(context.code);
  // Someone who turned "Steer for me" off before the talk reaches steering shouldn't get the steering PID yet.
  const aheadOfTalk = !talkReached(context.talk, 'checkpoint-steering-pid') || !helperUnlocked(context.talk, 'pid-controller');

  const steps: HintStep[] = [
    {
      title: 'Your car weaves',
      markdown: `It swings ±${fixed(amplitude, 1)} m across the lane${period ? `, about once every ${fixed(period, 1)} s` : ''}. Each correction overshoots the center. Why does it keep going past?`,
    },
    aheadOfTalk && !steersWithPid
      ? {
          title: 'Why it overshoots',
          markdown:
            'A fixed multiplier keeps steering toward the center until the car is already there, and the car takes a moment to respond, so it sails past and has to come back. The bigger the multiplier, the harder it swings.',
        }
      : {
          title: 'P alone overshoots',
          markdown:
            'Steering in proportion to the offset still points you across the center as you reach it. **D** looks at how fast the offset changes and eases off before you get there:\n\n$$u = k_p\\,e + k_d\\,\\frac{de}{dt}, \\qquad \\frac{de}{dt} \\approx \\frac{e - e_{prev}}{\\Delta t}$$',
        },
  ];

  if (!steersWithPid && fixedGain && aheadOfTalk) {
    steps.push({
      title: 'Ease off for now',
      markdown: `The talk gets to steering later. Until then, turn **Steer for me** back on in Settings, or lower the multiplier on line ${context.line} (say from 0.3 to 0.15): the car swings less, though it takes longer to come back.`,
    });
  } else if (!steersWithPid && fixedGain) {
    steps.push({
      title: 'Give steering a PID',
      markdown: `Line ${context.line} steers with a fixed multiplier. Select \`lane.centerOffset * 0.3\`, then **Toolbox → PID Controller Object → Insert usage**. It starts out identical, so then tune: add **kd** first to stop the weaving, then raise **kp**.`,
    });
  } else if (lanePid && (kd === undefined || kd === 0)) {
    steps.push({
      title: 'Add some D',
      markdown: `\`lanePid\` has no D yet${kp !== undefined ? ` (kp ${kp})` : ''}. Raise **kd** in small steps, say 0.05 at a time, until the weaving calms down. Then raise **kp** for a quicker return to the center.`,
      snippet: 'kd: 0.1,',
    });
  } else if (saturated) {
    steps.push({
      title: 'Too much gain',
      markdown: `Your steering hits ±1, full lock. That’s a sign **kp** is too high: try halving it on line ${context.line}${kd ? `, and give kd (${kd}) a small nudge up` : ''}.`,
    });
  } else {
    steps.push({
      title: 'Tune by symptom',
      markdown: `Look at line ${context.line}.\n\n- Bounces back and forth: **less P** or **more D**\n- Twitchy, jittery steering: **less D**\n- Big slow swings: **less I** (keep ki at 0 for steering)`,
    });
  }

  // A PID graphs itself in the Telemetry panel, as the cheat sheet slide shows; a fixed multiplier needs graph().
  steps.push(
    steersWithPid
      ? {
          title: 'Watch it settle',
          markdown:
            'Your steering PID shows up under **Telemetry**, by its name, while the car runs. Open **History** to graph the error and each term. Calm steering shows as swings that shrink fast.',
        }
      : {
          title: 'Watch it settle',
          markdown: `Graph the offset and press Start. Calm steering shows as swings that shrink fast. ${GRAPH_TIP}`,
          snippet: "graph('lane offset', lane.centerOffset, 'm');",
        },
  );
  if (!steersWithPid && !aheadOfTalk && roomReached(context.talk, 'checkpoint-tuned-steering')) {
    const behind = catchUpStep(context, 'a steering PID');
    if (behind) steps.push(behind);
  }
  return steps;
}

function leavingRoadHints(context: HintContext): HintStep[] {
  const edgeHits = numberFact(context, 'edgeHits') ?? 0;
  const side = String(context.facts.side ?? 'one');
  const hasFeedforward = /steeringFeedforward/.test(context.code);

  if (context.facts.steeringWrongWay === true) {
    return [
      {
        title: 'Steering the wrong way?',
        markdown: `Your car keeps drifting ${side}, and your steering points ${side} too. Steering toward the side you’re already on only pushes you further out.`,
      },
      {
        title: 'Which way is positive',
        markdown:
          '`lane.centerOffset` is **positive when the lane center is to your right**, and `steering: 1` turns right. So to head for the center, steering should have the **same sign** as `centerOffset`:\n\n$$u = k_p \\cdot \\text{centerOffset}, \\qquad k_p > 0$$',
      },
      {
        title: 'Check the sign',
        markdown: `Look at line ${context.line}. A minus sign or a negative gain flips the direction. The starter uses:`,
        snippet: 'const steering = lane.centerOffset * 0.3;',
      },
    ];
  }

  const steps: HintStep[] = [
    {
      title: 'Leaving the lane',
      markdown:
        edgeHits > 0
          ? `Your car hit the road edge ${edgeHits} times. It drifts out faster than the steering pulls it back.`
          : `Your car keeps drifting ${side} of its lane and stays there. The steering isn’t pulling it back hard enough.`,
    },
    ...curveSteps(context, hasFeedforward),
  ];
  if (!hasFeedforward && roomReached(context.talk, 'checkpoint-race-ready')) {
    const behind = catchUpStep(context, 'steering feedforward');
    if (behind) steps.push(behind);
  }
  return steps;
}

/** What to do about drifting out in curves, using only what the talk has covered. */
function curveSteps(context: HintContext, hasFeedforward: boolean): HintStep[] {
  if (hasFeedforward) {
    return [
      {
        title: 'Curves need a head start',
        markdown: 'Feedforward handles the road’s curve; feedback has to fix what’s left. If the car still runs wide, **kp** on your lane PID may be too low.',
      },
      { title: 'More P', markdown: `Raise **kp** on line ${context.line} until the car returns to the center quickly, then add **kd** if it starts to weave.` },
    ];
  }
  const feedforwardTaught = talkReached(context.talk, 'checkpoint-tuned-steering') && helperUnlocked(context.talk, 'steering-feedforward');
  if (feedforwardTaught) {
    return [
      {
        title: 'Curves need a head start',
        markdown:
          'Feedback only reacts once you’re already off center, so in curves the car runs wide before it reacts. **Feedforward** steers with the curve you can see coming, and the PID only fixes the drift.',
      },
      {
        title: 'Add steering feedforward',
        markdown: `On line ${context.line}, click just before the \`;\` after your steering, type \`+\`, then **Toolbox → Steering Feedforward → Insert usage**.`,
        snippet: '+ steeringFeedforward(lane.curvature, input.ego.speed)',
      },
    ];
  }
  // The talk hasn't reached feedforward yet, so stick to the gain they already have.
  return [
    {
      title: 'Feedback reacts late',
      markdown:
        'Your steering only reacts once the car is already off center, so in curves it runs wide before it pulls back. More gain reacts sooner; too much and the car starts to weave.',
    },
    {
      title: 'A little more gain',
      markdown: `Raise your steering gain a little on line ${context.line} (the multiplier, or **kp** if you steer with a PID) and watch the curves. The talk covers a better fix for curves later.`,
    },
  ];
}

// ---------------------------------------------------------------------------
// The talk's next step, for someone whose car is fine but who hasn't taken it. Mirrors the slides.

function nextStepHints(context: HintContext): HintStep[] {
  const line = context.line;
  let steps: HintStep[];
  let behind: HintStep | undefined;
  switch (context.facts.step) {
    case 'steering-pid':
      steps = [
        {
          title: 'Steering gets a PID',
          markdown:
            'The room has swapped the fixed steering multiplier for a PID: the same idea as the distance PID, now on how far you are from the lane center.',
        },
        {
          title: 'Adding it',
          markdown: `On line ${line}, select \`lane.centerOffset * 0.3\`, then **Toolbox → PID Controller Object → Insert usage**. It starts out steering exactly as before.`,
        },
        {
          title: 'Tune it',
          markdown:
            '**D first**: raise kd until the weaving calms down. **Then P**: raise kp until the car snaps back to the center. Probably no I. Your PID graphs itself under **Telemetry → History**.',
        },
      ];
      if (roomReached(context.talk, 'checkpoint-tuned-steering')) behind = catchUpStep(context, 'a steering PID');
      break;
    case 'steering-feedforward':
      steps = [
        {
          title: 'Feedforward for the curves',
          markdown:
            'A PID only reacts once the car has drifted. **Feedforward** steers with the curve you can see coming, so the PID only fixes what’s left:\n\n$$u = \\underbrace{u_{ff}}_{\\text{the curve}} + \\underbrace{u_{fb}}_{\\text{the drift}}$$',
        },
        {
          title: 'Adding it',
          markdown: `On line ${line}, click just before the \`;\` after the PID call, type \`+\`, then **Toolbox → Steering Feedforward → Insert usage**.`,
          snippet: '+ steeringFeedforward(lane.curvature, input.ego.speed)',
        },
      ];
      behind = catchUpStep(context, 'steering feedforward');
      break;
    default:
      steps = [
        {
          title: 'The room has moved to a PID',
          markdown:
            'Your motor still uses bang-bang: fixed commands. The room now lets a PID set the motor, pushing in proportion to how far the gap is from the distance you want.',
        },
        {
          title: 'Adding it',
          markdown: `On line ${line}, delete \`let motor = 0.5;\` and the if-blocks after it, type \`let motor = \`, then **Toolbox → PID Controller Object → Insert usage**.`,
        },
        {
          title: 'Tune it',
          markdown:
            '**P first**: raise kp until the car reacts quickly. **Then D**: raise kd until the bouncing calms down. **Then a little I** if it settles off target. Your PID graphs itself under **Telemetry → History**.',
        },
      ];
      if (roomReached(context.talk, 'checkpoint-tuned-following')) behind = catchUpStep(context, 'a distance PID');
  }
  return behind ? [...steps, behind] : steps;
}

// ---------------------------------------------------------------------------
// The room's test drive

function rejectedHints(context: HintContext): HintStep[] {
  const check = String(context.facts.check ?? '');
  const message = String(context.facts.message ?? '');
  const streak = numberFact(context, 'streak') ?? 2;
  const intro = `The test drive turned your code down ${streak} times in a row: *${firstLine(message)}*`;

  switch (check) {
    case 'blocking':
      return [
        { title: 'Too slow to race', markdown: `${intro}\n\nA car crawling on an empty road becomes an obstacle for everyone else.` },
        {
          title: 'Practice like the race',
          markdown:
            'Click **Practice with race settings** in the top bar: noise on, assists off, race traffic. Watch the speed graph: does it stay above about 54 km/h when the road is clear?',
        },
        {
          title: 'Find what holds it back',
          markdown: `Look at line ${context.line}, where \`motor\` is set. A follow distance that’s too long, or a PID that never asks for much throttle (a low \`outputMax\` or kp), keeps the car slow.`,
          snippet: "graph('motor', motor);",
        },
      ];
    case 'collisions':
      return [
        { title: 'Too many crashes', markdown: `${intro}\n\nThe race allows a few bumps, but not a car that keeps rear-ending people.` },
        {
          title: 'Brake earlier',
          markdown:
            'Stopping distance grows with the square of speed, $d \\approx \\frac{v^2}{2a}$, so a gap that’s fine slowly is too short at speed. Make sure the car can brake (`motor` down to `-1`) and starts before the gap is tiny.',
        },
        {
          title: 'Test in race traffic',
          markdown: `Click **Practice with race settings**, then watch line ${context.line} at work. **Catch up to presenter** gives you a car that already follows safely, if you want a fresh start.`,
        },
      ];
    case 'errors':
      return [
        { title: 'Your code throws', markdown: `${intro}\n\nWhen the code throws, the car coasts and blocks traffic.` },
        {
          title: 'Errors only in some situations',
          markdown:
            'It may work in practice and fail in race conditions: noisy sensors, no car ahead, a lane line that drops out. Try **Practice with race settings** and watch for the red error box under the simulator.',
        },
        {
          title: 'Guard values that can be missing',
          markdown: `Around line ${context.line}, check anything that can be \`undefined\` before using it, like the car ahead: \`lead ? lead.relativeY : 100\`.`,
        },
      ];
    case 'speed':
    case 'timeout':
      return [
        { title: 'Your code is too slow', markdown: `${intro}\n\nEach step must finish in a few milliseconds.` },
        {
          title: 'Keep each step light',
          markdown:
            'Avoid big loops, and lists that grow every step (like pushing to an array you never trim). Create PID controllers once, **above** `export function autopilot`, not inside it.',
        },
      ];
    case 'compile':
      return [
        { title: 'It didn’t compile', markdown: `${intro}` },
        {
          title: 'Fix the red first',
          markdown: 'The race compiles your code the same way the editor does. Fix any compile issues and red underlines shown in the status bar, then submit again.',
        },
      ];
    default:
      return [
        { title: 'Turned down', markdown: intro },
        {
          title: 'Try race settings',
          markdown: 'Click **Practice with race settings** in the top bar and watch your car for a while: the test drive uses the same conditions. Hover **Submit** for the full report.',
        },
      ];
  }
}

// ---------------------------------------------------------------------------
// Helpers

function numberFact(context: HintContext, name: string): number | undefined {
  const value = context.facts[name];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function fixed(value: number | undefined, digits = 2): string {
  return value === undefined ? '?' : value.toFixed(digits);
}

function firstLine(text: string): string {
  return text.split('\n')[0].trim();
}

function numberAssignment(code: string, pattern: RegExp): number | undefined {
  const match = pattern.exec(code);
  return match ? Number(match[1]) : undefined;
}

/** The options object of `const name = createPidController({ ... })`, if the code has one. */
function pidBlock(code: string, name: string): string | undefined {
  const start = new RegExp(`\\b${name}\\s*=\\s*createPidController\\s*\\(\\s*\\{`).exec(code);
  if (!start) return undefined;
  const end = code.indexOf('}', start.index);
  return code.slice(start.index, end === -1 ? undefined : end);
}

/** A declared name in `code` that's a near miss for `name` (case or a typo or two), if any. */
function closestName(name: string, code: string): string | undefined {
  const names = new Set<string>();
  for (const match of code.matchAll(/\b(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)/g)) names.add(match[1]);
  for (const helper of Object.keys(TOOLBOX_HELPERS)) names.add(helper);
  for (const common of ['input', 'lane', 'lead', 'motor', 'steering', 'graph', 'clamp']) names.add(common);
  names.delete(name);
  let best: { name: string; distance: number } | undefined;
  for (const candidate of names) {
    const distance = editDistance(name.toLowerCase(), candidate.toLowerCase());
    const limit = Math.max(1, Math.floor(name.length / 4));
    if (distance <= limit && (!best || distance < best.distance)) best = { name: candidate, distance };
  }
  return best?.name;
}

/** Edit distance where swapping two neighbouring letters counts as one edit. */
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}
