// Seeded RNG (mulberry32). The generator state is a plain integer stored on
// the game state object, so cloning the state (for undo / AI simulation)
// clones the RNG too and replays are fully deterministic.

/** Hash an arbitrary string into a uint32 seed (xmur3 finalizer). */
export function seedFromString(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^= h >>> 16) >>> 0;
}

/** Advance state.rng and return a float in [0, 1). */
export function rand(state) {
  state.rng = (state.rng + 0x6d2b79f5) | 0;
  let t = state.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Integer in [0, n). */
export function randInt(state, n) {
  return Math.floor(rand(state) * n);
}

/** In-place Fisher-Yates shuffle using the seeded RNG. */
export function shuffle(state, arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randInt(state, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** A reasonably-unique random seed string for new games. */
export function freshSeed() {
  return Math.random().toString(36).slice(2, 10);
}
