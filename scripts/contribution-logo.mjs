#!/usr/bin/env node
// Draws your GitHub contribution graph as an animated SVG in which your logo
// travels the grid and eats every day you contributed, then the grid refills.
//
//   node scripts/contribution-logo.mjs <github-user> <out-dir>          (needs GITHUB_TOKEN)
//   node scripts/contribution-logo.mjs <github-user> <out-dir> --demo   (random data, no token)
//
// Writes <out-dir>/contribution-logo.svg (light) and contribution-logo-dark.svg (dark).
// No dependencies: Node 18+.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const demo = argv.includes('--demo');
const [user = 'rkingbon', outDir = 'dist'] = argv.filter((a) => !a.startsWith('--'));
const logoFile = process.env.LOGO_FILE || path.join(here, '..', 'assets', 'logo.svg');

// Geometry (GitHub's own graph uses 10px cells with 3px gaps).
const CELL = 11;
const GAP = 3;
const STEP = CELL + GAP;
const PAD = 14;
const LOGO = 18; // logo size in px, a bit bigger than a cell so it "covers" what it eats
const STEPS_PER_SEC = 11; // logo speed, in grid cells per second
const MAX_TRAVEL_SEC = 45; // busy years get a faster logo instead of a very long loop
const EMPTY_HOLD_SEC = 0.9; // grid stays empty after the logo leaves...
const REFILL_SEC = 0.9; // ...then fades back in before the loop restarts
const SHOW_COUNT = false; // true adds "N contributions in the last year" under the grid

const THEMES = {
  light: {
    file: 'contribution-logo.svg',
    levels: ['#ebedf0', '#9be9a8', '#40c463', '#30a14e', '#216e39'],
    logo: '#3d7bff',
    halo: '#ffffff',
    text: '#57606a',
  },
  dark: {
    file: 'contribution-logo-dark.svg',
    levels: ['#161b22', '#0e4429', '#006d32', '#26a641', '#39d353'],
    logo: '#9b7bff',
    halo: '#0d1117',
    text: '#8b949e',
  },
};

const LEVEL = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };

async function fetchCalendar(login) {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (!token) throw new Error('Set GITHUB_TOKEN (or GH_TOKEN), or run with --demo.');
  const query = `query($login: String!) {
    user(login: $login) {
      contributionsCollection {
        contributionCalendar {
          totalContributions
          weeks { contributionDays { contributionLevel weekday date } }
        }
      }
    }
  }`;
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'contribution-logo',
    },
    body: JSON.stringify({ query, variables: { login } }),
  });
  const json = await res.json();
  if (!res.ok || json.errors || !json.data?.user) {
    throw new Error(`GitHub API error: ${JSON.stringify(json.errors ?? json)}`);
  }
  const cal = json.data.user.contributionsCollection.contributionCalendar;
  const cells = cal.weeks.flatMap((w, x) =>
    w.contributionDays.map((d) => ({ x, y: d.weekday, level: LEVEL[d.contributionLevel] ?? 0 })),
  );
  return { cells, weeks: cal.weeks.length, total: cal.totalContributions };
}

function demoCalendar() {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const cells = [];
  for (let x = 0; x < 53; x++) {
    const busy = 0.25 + 0.5 * Math.abs(Math.sin(x / 6)); // some busy stretches, some quiet ones
    for (let y = 0; y < 7; y++) {
      if (x === 52 && y > 3) continue; // the current week is cut off, like on GitHub
      const level = rand() < busy ? 1 + Math.floor(rand() * 4) : 0;
      cells.push({ x, y, level });
    }
  }
  return { cells, weeks: 53, total: cells.reduce((s, c) => s + c.level * 2, 0) };
}

// Walks the logo through every contribution cell, one grid step at a time,
// always heading for the nearest uneaten cell (sideways first, then up/down).
// Any uneaten cell it crosses on the way is eaten too.
function planRoute(cells, weeks) {
  const key = (x, y) => `${x},${y}`;
  const remaining = new Map(cells.filter((c) => c.level > 0).map((c) => [key(c.x, c.y), c]));
  const eatenAt = new Map(); // cell key -> step index
  const start = { x: -2, y: 3 };
  const pts = [start];
  let pos = start;

  const stepTo = (x, y) => {
    pos = { x, y };
    pts.push(pos);
    const k = key(x, y);
    if (remaining.has(k)) {
      eatenAt.set(k, pts.length - 1);
      remaining.delete(k);
    }
  };
  const walkTo = (tx, ty) => {
    while (pos.x !== tx) stepTo(pos.x + Math.sign(tx - pos.x), pos.y);
    while (pos.y !== ty) stepTo(pos.x, pos.y + Math.sign(ty - pos.y));
  };

  while (remaining.size) {
    let best = null;
    let bestD = Infinity;
    for (const c of remaining.values()) {
      const d = Math.abs(c.x - pos.x) + Math.abs(c.y - pos.y) + c.x * 1e-3; // tie-break: leftmost
      if (d < bestD) [best, bestD] = [c, d];
    }
    walkTo(best.x, best.y);
  }
  walkTo(weeks + 2, pos.y); // leave the grid on the right
  return { pts, eatenAt };
}

async function loadLogo(file) {
  const svg = await readFile(file, 'utf8');
  const viewBox = svg.match(/viewBox="([^"]+)"/)?.[1];
  if (!viewBox) throw new Error(`${file} has no viewBox`);
  const inner = svg
    .replace(/^[\s\S]*?<svg[^>]*>/, '')
    .replace(/<\/svg>\s*$/, '')
    .replace(/<title>[\s\S]*?<\/title>/g, '')
    .replace(/\s(id|data-name)="[^"]*"/g, '')
    .trim();
  return { viewBox, inner };
}

const pct = (n) => `${+n.toFixed(3)}%`;

function render({ cells, weeks, total }, route, logo, theme) {
  const { pts, eatenAt } = route;
  const steps = pts.length - 1;
  const sps = Math.max(STEPS_PER_SEC, steps / MAX_TRAVEL_SEC);
  const travel = steps / sps;
  const dur = travel + EMPTY_HOLD_SEC + REFILL_SEC;
  const at = (step) => ((step / sps) / dur) * 100;
  const refillStart = ((travel + EMPTY_HOLD_SEC) / dur) * 100;

  const width = PAD * 2 + weeks * STEP - GAP;
  const gridBottom = PAD + 7 * STEP - GAP;
  const height = SHOW_COUNT ? gridBottom + 26 : gridBottom + PAD;
  const cx = (x) => PAD + x * STEP + CELL / 2;
  const cy = (y) => PAD + y * STEP + CELL / 2;
  const empty = theme.levels[0];

  // Logo keyframes: only the corners of the route are needed, motion between them is linear.
  const corners = pts
    .map((p, i) => ({ p, i }))
    .filter(({ p, i }) => {
      if (i === 0 || i === pts.length - 1) return true;
      const a = pts[i - 1];
      const b = pts[i + 1];
      return p.x - a.x !== b.x - p.x || p.y - a.y !== b.y - p.y;
    });
  const move = corners
    .map(({ p, i }) => `${pct(at(i))}{transform:translate(${cx(p.x)}px,${cy(p.y)}px)}`)
    .join('');
  const last = pts[pts.length - 1];

  const css = [];
  const rects = [];
  let n = 0;
  for (const c of cells) {
    const x = PAD + c.x * STEP;
    const y = PAD + c.y * STEP;
    const color = theme.levels[c.level];
    const step = eatenAt.get(`${c.x},${c.y}`);
    if (step === undefined) {
      rects.push(`<rect x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="2" fill="${color}"/>`);
      continue;
    }
    const t = at(step);
    const gone = Math.min(t + 0.4, refillStart - 0.01);
    css.push(
      `@keyframes e${n}{0%,${pct(t)}{fill:${color}}${pct(gone)},${pct(refillStart)}{fill:${empty}}100%{fill:${color}}}`,
    );
    rects.push(
      `<rect class="c" style="animation-name:e${n}" x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="2" fill="${color}"/>`,
    );
    n++;
  }

  const label = SHOW_COUNT
    ? `${total.toLocaleString('en-US')} contributions in the last year`
    : 'contribution graph';
  const text = SHOW_COUNT
    ? `<text x="${PAD}" y="${gridBottom + 18}" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif" font-size="11" fill="${theme.text}">${label}</text>\n`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${user}'s ${label}">
<title>${user}'s ${label}</title>
<style>
.c{animation-duration:${dur.toFixed(2)}s;animation-timing-function:linear;animation-iteration-count:infinite}
.logo{animation:move ${dur.toFixed(2)}s linear infinite}
.chomp{animation:chomp .36s ease-in-out infinite alternate;transform-box:fill-box;transform-origin:center}
@keyframes move{${move}100%{transform:translate(${cx(last.x)}px,${cy(last.y)}px)}}
@keyframes chomp{from{transform:scale(1)}to{transform:scale(.82)}}
${css.join('\n')}
@media (prefers-reduced-motion:reduce){.c,.logo,.chomp{animation:none}}
</style>
<defs><symbol id="logo" viewBox="${logo.viewBox}">${logo.inner}</symbol></defs>
${rects.join('\n')}
<g class="logo" transform="translate(-40 -40)">
<circle r="${LOGO / 2 + 1.5}" fill="${theme.halo}" opacity=".85"/>
<g class="chomp"><use href="#logo" xlink:href="#logo" x="${-LOGO / 2}" y="${-LOGO / 2}" width="${LOGO}" height="${LOGO}" fill="${theme.logo}"/></g>
</g>
${text}</svg>
`;
}

const data = demo ? demoCalendar() : await fetchCalendar(user);
const route = planRoute(data.cells, data.weeks);
const logo = await loadLogo(logoFile);
await mkdir(outDir, { recursive: true });
for (const theme of Object.values(THEMES)) {
  const file = path.join(outDir, theme.file);
  await writeFile(file, render(data, route, logo, theme));
  console.log(`wrote ${file}`);
}
