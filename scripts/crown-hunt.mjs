#!/usr/bin/env node
// Crown Hunt: a shared treasure-hunt board played from the profile README.
//
// Visitors click a square, which opens a ready-made issue titled
// "crown-hunt|dig|C4". The Crown Hunt workflow then runs:
//
//   node scripts/crown-hunt.mjs play <results.json>   apply every open dig issue, redraw the README
//   node scripts/crown-hunt.mjs respond <results.json> comment on and close those issues
//   node scripts/crown-hunt.mjs render                 only redraw the README from game/state.json
//
// Hidden crowns: with the CROWN_HUNT_SECRET repository secret set, each round's
// crowns are derived from that secret and never written to the public repo.
// Without it they are stored in game/state.json, where anyone could read them.
// No dependencies: Node 18+.

import { readFile, writeFile } from 'node:fs/promises';
import { createHmac } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_FILE = path.join(root, 'game', 'state.json');
const README = path.join(root, 'README.md');
const REPO = process.env.GITHUB_REPOSITORY || 'rkingbon/rkingbon';
const TOKEN = process.env.GITHUB_TOKEN;
const SECRET = process.env.CROWN_HUNT_SECRET || '';

const SIZE = 8;
const CROWNS = 8;
const COLS = 'ABCDEFGH';
const TITLE = /^crown-hunt\|dig\|([A-H])([1-8])$/i;
const START = '<!-- CROWN-HUNT:START -->';
const END = '<!-- CROWN-HUNT:END -->';

const NUMBERS = ['⬛', '1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣'];
const HIDDEN = '🟩';
const CROWN = '👑';

const name = (i) => `${COLS[i % SIZE]}${Math.floor(i / SIZE) + 1}`;
const neighbours = (i) => {
  const x = i % SIZE;
  const y = Math.floor(i / SIZE);
  const out = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx;
      const ny = y + dy;
      if ((dx || dy) && nx >= 0 && ny >= 0 && nx < SIZE && ny < SIZE) out.push(ny * SIZE + nx);
    }
  }
  return out;
};

// The round's crowns, as a sorted list of cell indexes.
function crownsFor(state) {
  if (state.crowns) return state.crowns; // a round started without the secret keeps its stored crowns
  const cells = [...Array(SIZE * SIZE).keys()];
  let bytes = Buffer.alloc(0);
  let k = 0;
  const next = () => {
    if (!bytes.length) {
      bytes = SECRET
        ? createHmac('sha256', SECRET).update(`round:${state.round}:${k++}`).digest()
        : Buffer.from(Array.from({ length: 32 }, () => Math.floor(Math.random() * 256)));
    }
    const v = bytes.readUInt32BE(0);
    bytes = bytes.subarray(4);
    return v;
  };
  for (let i = cells.length - 1; i > 0; i--) {
    const j = next() % (i + 1);
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  const crowns = cells.slice(0, CROWNS).sort((a, b) => a - b);
  if (!SECRET) state.crowns = crowns;
  return crowns;
}

function newRound(state) {
  state.round += 1;
  state.revealed = {};
  state.digs = 0;
  delete state.crowns;
}

// Applies one dig and returns the message for the player.
function dig(state, cell, user) {
  const crowns = new Set(crownsFor(state));
  const where = name(cell);
  if (state.revealed[cell] !== undefined) {
    return `**${where}** was already dug this round. Pick a 🟩 square on the board and try again.`;
  }
  state.digs += 1;
  state.last = { user, cell: where, round: state.round };

  if (crowns.has(cell)) {
    state.revealed[cell] = 'C';
    state.finders[user] = (state.finders[user] || 0) + 1;
    const found = Object.values(state.revealed).filter((v) => v === 'C').length;
    if (found < CROWNS) {
      return `👑 **You found a crown at ${where}!** That's ${found} of ${CROWNS} this round.`;
    }
    state.winners.unshift({ user, round: state.round, digs: state.digs });
    state.winners = state.winners.slice(0, 5);
    const round = state.round;
    newRound(state);
    return `🏆 **You found the last crown at ${where} and won round ${round}!** A new board with fresh crowns is up.`;
  }

  // An empty square shows how many crowns touch it; a 0 opens its whole empty area.
  const count = (i) => neighbours(i).filter((n) => crowns.has(n)).length;
  const queue = [cell];
  while (queue.length) {
    const i = queue.pop();
    if (state.revealed[i] !== undefined || crowns.has(i)) continue;
    const n = count(i);
    state.revealed[i] = n;
    if (n === 0) queue.push(...neighbours(i));
  }
  const n = state.revealed[cell];
  return n === 0
    ? `No crowns near **${where}**, so the empty area around it opened up.`
    : `No crown at **${where}**, but **${n}** ${n === 1 ? 'crown is' : 'crowns are'} hidden in the squares around it.`;
}

function render(state) {
  const link = (i) => {
    const title = encodeURIComponent(`crown-hunt|dig|${name(i)}`);
    const body = encodeURIComponent(`Press Create to dig ${name(i)}. Keep the title as it is.`);
    return `[${HIDDEN}](https://github.com/${REPO}/issues/new?title=${title}&body=${body} "Dig ${name(i)}")`;
  };
  const rows = [`| | ${[...COLS].join(' | ')} |`, `|:-:|${':-:|'.repeat(SIZE)}`];
  for (let y = 0; y < SIZE; y++) {
    const cells = [];
    for (let x = 0; x < SIZE; x++) {
      const i = y * SIZE + x;
      const v = state.revealed[i];
      cells.push(v === undefined ? link(i) : v === 'C' ? CROWN : NUMBERS[v]);
    }
    rows.push(`| **${y + 1}** | ${cells.join(' | ')} |`);
  }

  const found = Object.values(state.revealed).filter((v) => v === 'C').length;
  const top = Object.entries(state.finders)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([u, n]) => `[${u}](https://github.com/${u}) (${n})`);
  const last = state.last ? `Last dig: **${state.last.cell}** by [${state.last.user}](https://github.com/${state.last.user})` : 'No digs yet: be the first!';
  const winner = state.winners[0]
    ? ` · Last round won by [${state.winners[0].user}](https://github.com/${state.winners[0].user}) in ${state.winners[0].digs} digs`
    : '';

  return `${START}
## 👑 Crown Hunt

${CROWNS} crowns are hidden on this board, shared by everyone who visits. Click a ${HIDDEN} square to dig it: GitHub opens an issue, you press **Create**, and the board updates within a minute. A number tells you how many crowns touch that square. Whoever digs up the last crown wins the round.

<div align="center">

**Round ${state.round}** · ${CROWN} ${found} / ${CROWNS} found · ${state.digs} digs

${rows.join('\n')}

${last}${winner}

🏆 **Royal finders:** ${top.length ? top.join(' · ') : 'nobody yet'}

</div>
${END}`;
}

async function loadState() {
  return JSON.parse(await readFile(STATE_FILE, 'utf8'));
}

async function save(state) {
  await writeFile(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
  const readme = await readFile(README, 'utf8');
  const a = readme.indexOf(START);
  const b = readme.indexOf(END);
  if (a === -1 || b === -1) throw new Error(`README.md needs ${START} and ${END} markers`);
  await writeFile(README, readme.slice(0, a) + render(state) + readme.slice(b + END.length));
}

async function api(method, url, body) {
  const res = await fetch(`https://api.github.com/repos/${REPO}${url}`, {
    method,
    headers: {
      Authorization: `bearer ${TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'crown-hunt',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
  return res.json();
}

const [cmd, resultsFile] = process.argv.slice(2);

if (cmd === 'render') {
  await save(await loadState());
  console.log('README redrawn');
} else if (cmd === 'play') {
  if (!TOKEN || !resultsFile) throw new Error('play needs GITHUB_TOKEN and a results file path');
  const state = await loadState();
  const open = await api('GET', '/issues?state=open&sort=created&direction=asc&per_page=100');
  const results = [];
  for (const issue of open) {
    if (issue.pull_request || !issue.title.toLowerCase().startsWith('crown-hunt|')) continue;
    const m = issue.title.trim().match(TITLE);
    const message = m
      ? dig(state, (Number(m[2]) - 1) * SIZE + COLS.indexOf(m[1].toUpperCase()), issue.user.login)
      : 'That title is not a square on the board. Click a 🟩 square in the README to dig; the title is filled in for you.';
    results.push({ number: issue.number, message });
    console.log(`#${issue.number} ${issue.user.login}: ${issue.title}`);
  }
  if (results.length) await save(state);
  await writeFile(resultsFile, JSON.stringify(results));
  console.log(`${results.length} dig(s) handled`);
} else if (cmd === 'respond') {
  const results = JSON.parse(await readFile(resultsFile, 'utf8'));
  for (const { number, message } of results) {
    await api('POST', `/issues/${number}/comments`, {
      body: `${message}\n\n[Back to the board](https://github.com/${REPO.split('/')[0]}#-crown-hunt)`,
    });
    await api('PATCH', `/issues/${number}`, { state: 'closed', state_reason: 'completed' });
  }
  console.log(`${results.length} issue(s) answered`);
} else {
  console.error('usage: crown-hunt.mjs play|respond <results.json> | render');
  process.exit(1);
}
