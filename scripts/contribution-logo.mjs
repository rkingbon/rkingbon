#!/usr/bin/env node
// Draws your GitHub contribution graph as an animated SVG in which every day
// of the year flies out of the grid and assembles into your logo, holds there,
// then flies back. Days you contributed stay green inside the logo; quiet days
// take the logo's brand color, so the logo is always whole.
//
//   node scripts/contribution-logo.mjs <github-user> <out-dir>          (needs GITHUB_TOKEN)
//   node scripts/contribution-logo.mjs <github-user> <out-dir> --demo   (random data, no token)
//
// Writes <out-dir>/contribution-logo.svg (light) and contribution-logo-dark.svg (dark).
// The logo is traced from LOGO_FILE (default assets/logo.svg) into a pixel grid
// sized so it uses about as many pixels as the year has days.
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
const HEIGHT = 210; // canvas height: the 7-row grid sits in the middle, the logo needs more room
const LOGO_PITCH = 7; // spacing of the logo's pixels, in px (cells shrink to fit)

// Timeline, in seconds.
const HOLD_GRID = 1.6; // the real graph is shown first
const FLY = 1.2; // each cell's flight
const RIPPLE = 0.9; // the last week leaves this much after the first one
const HOLD_LOGO = 2.6; // the logo holds (after the last cell lands)
const REST = 0.8; // the graph rests before the loop restarts
const SHOW_COUNT = false; // true adds "N contributions in the last year" under the canvas

const THEMES = {
  light: {
    file: 'contribution-logo.svg',
    levels: ['#ebedf0', '#9be9a8', '#40c463', '#30a14e', '#216e39'],
    logo: '#3d7bff',
    text: '#57606a',
  },
  dark: {
    file: 'contribution-logo-dark.svg',
    levels: ['#161b22', '#0e4429', '#006d32', '#26a641', '#39d353'],
    logo: '#9b7bff',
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

// Turns SVG path data into polygons (curves and arcs flattened), enough to
// test which pixels of a coarse grid fall inside the logo.
function pathToPolygons(d) {
  const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? [];
  const polys = [];
  let poly = null;
  let i = 0;
  let cmd = '';
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let cx2 = 0; // last control point, for S/T
  let cy2 = 0;
  const num = () => parseFloat(tokens[i++]);
  const lineTo = (nx, ny) => {
    x = nx;
    y = ny;
    poly.push([x, y]);
  };
  const cubic = (x1, y1, x2, y2, nx, ny) => {
    const [x0, y0] = [x, y];
    for (let k = 1; k <= 8; k++) {
      const t = k / 8;
      const u = 1 - t;
      poly.push([
        u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * nx,
        u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * ny,
      ]);
    }
    [x, y, cx2, cy2] = [nx, ny, x2, y2];
  };
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i])) cmd = tokens[i++];
    const rel = cmd === cmd.toLowerCase();
    const ox = rel ? x : 0;
    const oy = rel ? y : 0;
    const prev = cmd;
    switch (cmd.toUpperCase()) {
      case 'M':
        poly = [];
        polys.push(poly);
        lineTo(ox + num(), oy + num());
        [sx, sy] = [x, y];
        cmd = rel ? 'l' : 'L'; // extra pairs after M are lines
        break;
      case 'L':
        lineTo(ox + num(), oy + num());
        break;
      case 'H':
        lineTo(ox + num(), y);
        break;
      case 'V':
        lineTo(x, oy + num());
        break;
      case 'C': {
        const a = [num(), num(), num(), num(), num(), num()];
        cubic(ox + a[0], oy + a[1], ox + a[2], oy + a[3], ox + a[4], oy + a[5]);
        break;
      }
      case 'S': {
        const a = [num(), num(), num(), num()];
        cubic(2 * x - cx2, 2 * y - cy2, ox + a[0], oy + a[1], ox + a[2], oy + a[3]);
        break;
      }
      case 'Q':
      case 'T': {
        const [qx, qy] =
          cmd.toUpperCase() === 'Q' ? [ox + num(), oy + num()] : [2 * x - cx2, 2 * y - cy2];
        const [nx, ny] = [ox + num(), oy + num()];
        cubic(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), nx + (2 / 3) * (qx - nx), ny + (2 / 3) * (qy - ny), nx, ny);
        [cx2, cy2] = [qx, qy];
        break;
      }
      case 'A': // the logo's arcs are tiny rounded corners: a straight line is close enough
        i += 5;
        lineTo(ox + num(), oy + num());
        break;
      case 'Z':
        if (poly) poly.push([sx, sy]);
        [x, y] = [sx, sy];
        break;
      default:
        throw new Error(`Unsupported path command "${cmd}" in the logo`);
    }
    if (!'CcSsQqTt'.includes(prev)) [cx2, cy2] = [x, y];
  }
  return polys;
}

// Even-odd rule, so holes in the logo stay holes.
function inside(polys, px, py) {
  let hit = false;
  for (const poly of polys) {
    for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
      const [xa, ya] = poly[a];
      const [xb, yb] = poly[b];
      if (ya > py !== yb > py && px < ((xb - xa) * (py - ya)) / (yb - ya) + xa) hit = !hit;
    }
  }
  return hit;
}

// The logo as a grid of `cols` pixels across: a pixel is on when most of it is inside.
function traceLogo(logo, cols) {
  const [vx, vy, vw, vh] = logo.viewBox.split(/[\s,]+/).map(Number);
  const size = vw / cols;
  const rows = Math.round(vh / size);
  const pixels = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      let hits = 0;
      for (const [fx, fy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75], [0.5, 0.5]]) {
        if (inside(logo.polys, vx + (col + fx) * size, vy + (row + fy) * size)) hits++;
      }
      if (hits >= 3) pixels.push({ col, row });
    }
  }
  return { cols, rows, pixels };
}

// Picks the sharpest logo that the year's days can fill, and which day goes where.
// Days keep their order (week by week) as they map onto the logo column by column,
// so the whole grid streams into the logo instead of scrambling.
function planMorph({ cells }, logo) {
  let shape = null;
  for (let cols = 12; cols <= 80; cols++) {
    const s = traceLogo(logo, cols);
    if (s.pixels.length > cells.length) break;
    shape = s;
  }
  if (!shape) throw new Error('The year has too few days to draw the logo');

  // Days left over once every logo pixel has one: drop quiet days first, spread evenly.
  let extra = cells.length - shape.pixels.length;
  const quiet = cells.filter((c) => c.level === 0);
  const pool = quiet.length >= extra ? quiet : cells;
  const dropped = new Set();
  for (let k = 0; k < extra; k++) dropped.add(pool[Math.floor(((k + 0.5) * pool.length) / extra)]);

  const order = [...shape.pixels].sort((a, b) => a.col - b.col || a.row - b.row);
  const target = new Map();
  let p = 0;
  for (const c of cells) if (!dropped.has(c)) target.set(c, order[p++]);
  return { shape, target };
}

async function loadLogo(file) {
  const svg = await readFile(file, 'utf8');
  const viewBox = svg.match(/viewBox="([^"]+)"/)?.[1];
  if (!viewBox) throw new Error(`${file} has no viewBox`);
  const paths = [...svg.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((m) => m[1]);
  if (!paths.length) throw new Error(`${file} has no <path> to trace`);
  return { viewBox, polys: paths.flatMap(pathToPolygons) };
}

const pct = (sec, dur) => `${+((sec / dur) * 100).toFixed(3)}%`;
const px = (n) => `${+n.toFixed(2)}px`;
const EASE = 'cubic-bezier(.7,0,.25,1)';

function render({ cells, weeks, total }, { shape, target }, theme) {
  const width = PAD * 2 + weeks * STEP - GAP;
  const height = SHOW_COUNT ? HEIGHT + 12 : HEIGHT;
  const gridTop = (HEIGHT - (7 * STEP - GAP)) / 2;
  const logoW = shape.cols * LOGO_PITCH;
  const logoH = shape.rows * LOGO_PITCH;
  const logoLeft = (width - logoW) / 2;
  const logoTop = (HEIGHT - logoH) / 2;
  const scale = (LOGO_PITCH - 1.5) / CELL; // logo pixels keep a small gap

  const flyOutEnd = HOLD_GRID + RIPPLE + FLY;
  const flyBackStart = flyOutEnd + HOLD_LOGO;
  const dur = flyBackStart + RIPPLE + FLY + REST;
  const at = (s) => pct(s, dur);

  const css = [];
  const rects = [];
  cells.forEach((c, n) => {
    const gx = PAD + c.x * STEP;
    const gy = gridTop + c.y * STEP;
    const color = theme.levels[c.level];
    const delay = (c.x / Math.max(1, weeks - 1)) * RIPPLE;
    const leave = HOLD_GRID + delay;
    const back = flyBackStart + delay;
    const home = `transform:translate(${px(gx)},${px(gy)}) scale(1);fill:${color}`;
    const dest = target.get(c);
    const away = dest
      ? `transform:translate(${px(logoLeft + dest.col * LOGO_PITCH)},${px(logoTop + dest.row * LOGO_PITCH)}) scale(${+scale.toFixed(4)});fill:${c.level ? color : theme.logo}`
      : `transform:translate(${px(gx + CELL / 2)},${px(gy + CELL / 2)}) scale(0);fill:${color}`; // spare day: shrinks away
    css.push(
      `@keyframes m${n}{0%,${at(leave)}{${home};animation-timing-function:${EASE}}` +
        `${at(leave + FLY)},${at(back)}{${away};animation-timing-function:${EASE}}` +
        `${at(back + FLY)},100%{${home}}}`,
    );
    rects.push(
      `<rect class="c" style="animation-name:m${n}" width="${CELL}" height="${CELL}" rx="2" transform="translate(${gx} ${gy})" fill="${color}"/>`,
    );
  });

  const label = `${total.toLocaleString('en-US')} contributions in the last year`;
  const text = SHOW_COUNT
    ? `<text x="${PAD}" y="${HEIGHT + 4}" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif" font-size="11" fill="${theme.text}">${label}</text>\n`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${user}'s contribution graph, assembling into a logo">
<title>${user}'s contribution graph: ${label}</title>
<style>
.c{animation-duration:${dur.toFixed(2)}s;animation-iteration-count:infinite;animation-fill-mode:both}
${css.join('\n')}
@media (prefers-reduced-motion:reduce){.c{animation:none}}
</style>
${rects.join('\n')}
${text}</svg>
`;
}

const data = demo ? demoCalendar() : await fetchCalendar(user);
const logo = await loadLogo(logoFile);
const plan = planMorph(data, logo);
await mkdir(outDir, { recursive: true });
for (const theme of Object.values(THEMES)) {
  const file = path.join(outDir, theme.file);
  await writeFile(file, render(data, plan, theme));
  console.log(`wrote ${file}`);
}
