/** What a hint is about, for choosing the line in Autopilot.ts it points at. */
export type AnchorTarget = 'motor' | 'steering' | 'follow' | 'autopilot';

/**
 * The 1-based line in `code` a hint about `target` should point at. Comment lines never count.
 * Falls back to the `autopilot` function's line, then to line 1.
 */
export function findAnchorLine(code: string, target: AnchorTarget): number {
  const lines = codeLines(code);
  const autopilotLine = lines.find((line) => /\bfunction\s+autopilot\b/.test(line.code))?.number;
  const fallback = autopilotLine ?? 1;
  if (target === 'autopilot') return fallback;
  if (target === 'follow') return followLine(lines, autopilotLine) ?? findAnchorLine(code, 'motor');
  return outputLine(lines, target, autopilotLine) ?? fallback;
}

/**
 * The Autopilot.ts line of a compiler message formatted `Line 12, column 4: ...`. Messages about
 * other files, such as `Toolbox: Line 3, ...`, give undefined.
 */
export function parseErrorLine(message: string): number | undefined {
  const match = /^Line (\d+), column \d+:/.exec(message);
  return match ? Number(match[1]) : undefined;
}

interface CodeLine {
  number: number;
  /** The line without comments. Empty for comment-only lines. */
  code: string;
}

function codeLines(source: string): CodeLine[] {
  const result: CodeLine[] = [];
  let inBlockComment = false;
  source.split('\n').forEach((raw, index) => {
    let code = '';
    let rest = raw;
    while (rest.length > 0) {
      if (inBlockComment) {
        const end = rest.indexOf('*/');
        if (end === -1) {
          rest = '';
        } else {
          rest = rest.slice(end + 2);
          inBlockComment = false;
        }
        continue;
      }
      const block = rest.indexOf('/*');
      const line = rest.indexOf('//');
      if (line !== -1 && (block === -1 || line < block)) {
        code += rest.slice(0, line);
        rest = '';
      } else if (block !== -1) {
        code += rest.slice(0, block);
        rest = rest.slice(block + 2);
        inBlockComment = true;
      } else {
        code += rest;
        rest = '';
      }
    }
    result.push({ number: index + 1, code: code.trim() });
  });
  return result;
}

function outputLine(lines: CodeLine[], name: 'motor' | 'steering', autopilotLine: number | undefined): number | undefined {
  // `steering = ...`, `steering += ...` and `let steering` (but not `steering ===` or `steering =>`).
  const assignment = new RegExp(`\\b${name}\\b\\s*[-+*/]?=(?![=>])|\\b(?:let|var)\\s+${name}\\b`);
  const property = new RegExp(`\\b${name}\\s*:`);
  const inside = (line: CodeLine) => autopilotLine === undefined || line.number >= autopilotLine;
  return (
    lastMatch(lines, (line) => inside(line) && assignment.test(line.code)) ??
    lastMatch(lines, (line) => assignment.test(line.code)) ??
    lastMatch(lines, (line) => inside(line) && property.test(line.code))
  );
}

function followLine(lines: CodeLine[], autopilotLine: number | undefined): number | undefined {
  const inside = (line: CodeLine) => autopilotLine === undefined || line.number >= autopilotLine;
  const comparison =
    /\b(?:\w*[dD]istance\w*|relativeY|gap\w*|\w*Gap)\b\s*[<>]=?(?!=)|[<>]=?\s*\b(?:[A-Z_]*DISTANCE[A-Z_]*|\w*[dD]istance\w*|\w*[gG]ap\w*)\b/;
  const distancePid = /\b\w*(?:distance|follow|gap)\w*Pid\.update\(/i;
  return (
    firstMatch(lines, (line) => inside(line) && comparison.test(line.code)) ??
    firstMatch(lines, (line) => inside(line) && distancePid.test(line.code)) ??
    firstMatch(lines, (line) => /\b(?:const|let|var)\s+\w*(?:FOLLOW|DISTANCE)\w*\s*=/.test(line.code)) ??
    firstMatch(lines, (line) => inside(line) && /\brelativeY\b/.test(line.code))
  );
}

function lastMatch(lines: CodeLine[], test: (line: CodeLine) => boolean): number | undefined {
  for (let index = lines.length - 1; index >= 0; index -= 1) if (test(lines[index])) return lines[index].number;
  return undefined;
}

function firstMatch(lines: CodeLine[], test: (line: CodeLine) => boolean): number | undefined {
  return lines.find(test)?.number;
}
