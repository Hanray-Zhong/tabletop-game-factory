export interface SeededPrng {
  next(): number;
  nextInt(min: number, maxInclusive: number): number;
  shuffle<T>(items: readonly T[]): T[];
}

const FNV1A_OFFSET_BASIS = 0x811c9dc5;
const FNV1A_PRIME = 0x01000193;
const UINT32_MOD = 4294967296;

/**
 * Deterministic 32-bit FNV-1a hash over UTF-16 code unit bytes.
 */
export function fnv1a32(seed: string): number {
  let hash = FNV1A_OFFSET_BASIS;
  for (let i = 0; i < seed.length; i += 1) {
    const code = seed.charCodeAt(i);
    hash ^= code & 0xff;
    hash = Math.imul(hash, FNV1A_PRIME);
    if (code > 0xff) {
      hash ^= (code >>> 8) & 0xff;
      hash = Math.imul(hash, FNV1A_PRIME);
    }
  }
  return hash >>> 0;
}

/**
 * Creates a pure deterministic PRNG seeded via FNV-1a and mulberry32.
 */
export function createPrng(seed: string): SeededPrng {
  let state = fnv1a32(seed);

  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / UINT32_MOD;
  };

  const nextInt = (min: number, maxInclusive: number): number => {
    if (!Number.isInteger(min) || !Number.isInteger(maxInclusive)) {
      throw new RangeError(`nextInt bounds must be integers: [${min}, ${maxInclusive}]`);
    }
    if (maxInclusive < min) {
      throw new RangeError(`nextInt maxInclusive (${maxInclusive}) < min (${min})`);
    }
    const span = maxInclusive - min + 1;
    return min + Math.floor(next() * span);
  };

  const shuffle = <T>(items: readonly T[]): T[] => {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = nextInt(0, i);
      const tmp = copy[i] as T;
      copy[i] = copy[j] as T;
      copy[j] = tmp;
    }
    return copy;
  };

  return { next, nextInt, shuffle };
}
