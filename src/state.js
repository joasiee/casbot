// In-memory state + tiny persistent JSON file so we don't spam notifications
// across restarts.
import fs from 'node:fs/promises';
import path from 'node:path';

const FILE = process.env.STATE_FILE || path.join(process.cwd(), 'data', 'state.json');

const state = {
  startedAt: new Date().toISOString(),
  lastCheckedAt: null,
  lastError: null,
  lastSnapshot: null,            // { available, sold, requested, name, items }
  lastAvailable: null,           // last seen `available` count
  lastNotifiedAvailableAt: null, // ISO time of last notification fired
  checks: 0,
  flips: 0,
  history: [],                   // last N transitions
};

export function snapshot() {
  return { ...state, history: state.history.slice(-20) };
}

export async function load() {
  try {
    const raw = await fs.readFile(FILE, 'utf8');
    Object.assign(state, JSON.parse(raw));
  } catch {
    // First run or missing file — fine.
  }
}

let saving = null;
export function save() {
  if (saving) return saving;
  saving = (async () => {
    try {
      await fs.mkdir(path.dirname(FILE), { recursive: true });
      await fs.writeFile(FILE, JSON.stringify(state, null, 2));
    } finally {
      saving = null;
    }
  })();
  return saving;
}

export function recordCheck({ ok, snap, error }) {
  state.lastCheckedAt = new Date().toISOString();
  state.checks++;
  if (ok) {
    state.lastError = null;
    state.lastSnapshot = snap;
  } else {
    state.lastError = String(error?.message || error || 'unknown');
  }
}

export function recordFlip({ from, to, snap }) {
  state.flips++;
  state.lastAvailable = to;
  state.lastNotifiedAvailableAt = new Date().toISOString();
  state.history.push({ at: state.lastCheckedAt, from, to, snap });
}

export function setLastAvailable(n) {
  state.lastAvailable = n;
}
