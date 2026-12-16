import { describe, expect, it } from 'vitest';
import { createPrng } from '../src/index.js';

describe('createPrng', () => {
  it('produces identical integers and floats for the same string seed', () => {
    expect(createPrng('seed-1').nextInt(1, 6)).toBe(createPrng('seed-1').nextInt(1, 6));

    const a = createPrng('deterministic-seed');
    const b = createPrng('deterministic-seed');
    const seqA = Array.from({ length: 30 }, () => a.next());
    const seqB = Array.from({ length: 30 }, () => b.next());
    expect(seqA).toEqual(seqB);
  });

  it('produces distinct streams for different seeds including empty and unicode seeds', () => {
    const seq1 = Array.from({ length: 10 }, () => createPrng('seed-1').nextInt(0, 1_000_000));
    const seq2 = Array.from({ length: 10 }, () => createPrng('seed-2').nextInt(0, 1_000_000));
    const seqEmpty = Array.from({ length: 10 }, () => createPrng('').nextInt(0, 1_000_000));
    const seqUnicode = Array.from({ length: 10 }, () => createPrng('种子-α').nextInt(0, 1_000_000));

    expect(seq1).not.toEqual(seq2);
    expect(seq1).not.toEqual(seqEmpty);
    expect(seq1).not.toEqual(seqUnicode);
  });

  it('keeps next() in [0, 1) and nextInt(min, maxInclusive) within bounds', () => {
    const rng = createPrng('bounds-check');
    for (let i = 0; i < 500; i += 1) {
      const value = rng.next();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);

      const intVal = rng.nextInt(-3, 3);
      expect(Number.isInteger(intVal)).toBe(true);
      expect(intVal).toBeGreaterThanOrEqual(-3);
      expect(intVal).toBeLessThanOrEqual(3);
    }

    expect(rng.nextInt(4, 4)).toBe(4);
    expect(() => rng.nextInt(5, 4)).toThrow(RangeError);
    expect(() => rng.nextInt(1.5, 4)).toThrow(RangeError);
  });

  it('shuffles without mutating the source array and stays reproducible', () => {
    const original = [1, 2, 3, 4, 5];
    const shuffled = createPrng('seed-a').shuffle(original);

    expect(original).toEqual([1, 2, 3, 4, 5]);
    expect(shuffled).not.toEqual([1, 2, 3, 4, 5]);
    expect([...shuffled].sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5]);
    expect(shuffled).toEqual(createPrng('seed-a').shuffle(original));
  });
});
