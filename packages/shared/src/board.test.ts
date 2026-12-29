import { describe, expect, it } from 'vitest';
import { boardView, readyChipSpans, type BoardSnapshot } from './orders';

const snap = (over: Partial<BoardSnapshot> = {}): BoardSnapshot => ({
  cooking: [], ready: [], readyWindow: 60, readyMax: 3, ...over,
});
const ready = (...ages: number[]) => ages.map((age, i) => ({ n: 100 - i, age }));

describe('табло: какво се вижда', () => {
  it('готовият номер изчезва след зададеното време', () => {
    const s = snap({ ready: ready(5, 30) });
    expect(boardView(s, 0).ready.map((r) => r.n)).toEqual([100, 99]);
    expect(boardView(s, 25).ready.map((r) => r.n)).toEqual([100, 99]);   // 30 + 25 = 55 < 60
    expect(boardView(s, 31).ready.map((r) => r.n)).toEqual([100]);       // 30 + 31 = 61 ≥ 60
    expect(boardView(s, 56).ready).toEqual([]);
  });

  it('по подразбиране най-много 3 готови; повече се показват само при разрешение', () => {
    const many = ready(1, 2, 3, 4, 5);
    const v3 = boardView(snap({ ready: many }));
    expect(v3.ready).toHaveLength(3);
    expect(v3.readyMore).toBe(2);
    const v6 = boardView(snap({ ready: many, readyMax: 6 }));
    expect(v6.ready).toHaveLength(5);
    expect(v6.readyMore).toBe(0);
  });

  it('най-много 6 готови и 12 за готвене, останалото е „+N още“', () => {
    const v = boardView(snap({ readyMax: 6, ready: ready(...Array.from({ length: 8 }, (_, i) => i)),
      cooking: Array.from({ length: 15 }, (_, i) => i + 1) }));
    expect(v.ready).toHaveLength(6);
    expect(v.readyMore).toBe(2);
    expect(v.cooking).toHaveLength(12);
    expect(v.cookingMore).toBe(3);
    expect(v.cooking[0]).toBe(1);      // най-рано приетите се виждат
  });

  it('степени на плътност', () => {
    const lv = (c: number, r: number) => {
      const v = boardView(snap({ readyMax: 6, cooking: Array.from({ length: c }, (_, i) => i), ready: ready(...Array.from({ length: r }, () => 1)) }));
      return [v.cookingLevel, v.readyLevel];
    };
    expect(lv(0, 0)).toEqual([1, 1]);
    expect(lv(6, 3)).toEqual([1, 1]);
    expect(lv(7, 4)).toEqual([2, 2]);
    expect(lv(12, 6)).toEqual([2, 2]);
    expect(lv(20, 9)).toEqual([2, 2]);   // над лимита се реже
  });

  it('плочките под големия бутон винаги запълват редовете', () => {
    expect(readyChipSpans(0)).toEqual([]);
    expect(readyChipSpans(1)).toEqual([6]);
    expect(readyChipSpans(2)).toEqual([3, 3]);
    expect(readyChipSpans(3)).toEqual([2, 2, 2]);
    expect(readyChipSpans(4)).toEqual([3, 3, 3, 3]);
    expect(readyChipSpans(5)).toEqual([2, 2, 2, 3, 3]);
    for (let k = 1; k <= 5; k++) {
      const spans = readyChipSpans(k);
      expect(spans).toHaveLength(k);
      const rows = k <= 3 ? [spans] : k === 4 ? [spans.slice(0, 2), spans.slice(2)] : [spans.slice(0, 3), spans.slice(3)];
      for (const row of rows) expect(row.reduce((a, c) => a + c, 0)).toBe(6);
    }
  });
});
