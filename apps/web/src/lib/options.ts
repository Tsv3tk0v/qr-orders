import { useState } from 'react';
import type { CartLine } from './cart';
import type { MenuItem } from '../customer/Customer';

/** Изборът за един продукт (добавки, „без“, бележка, брой) — общ за телефона и двете теми на киоска. */
export function useItemOptions(item: MenuItem, initial?: Omit<CartLine, 'key'>) {
  const [qty, setQty] = useState(initial?.qty ?? 1);
  const [addons, setAddons] = useState<Record<string, number>>(
    () => Object.fromEntries((initial?.addons ?? []).map((a) => [a.componentId, a.qty])));
  const [removed, setRemoved] = useState<string[]>(initial?.removed ?? []);
  const [note, setNote] = useState(initial?.note ?? '');
  const chosen = Object.entries(addons).filter(([, q]) => q > 0).map(([componentId, q]) => ({ componentId, qty: q }));
  const used = chosen.reduce((s, a) => s + a.qty, 0);
  const limit = item.maxAddons ?? Infinity;
  return {
    qty, setQty, addons, removed, note, setNote, chosen,
    removable: item.base.filter((b) => b.removable),
    /** Добавката не може да се избере: лимитът на продукта е стигнат. */
    isFull: (id: string) => used >= limit && !addons[id],
    maxOf: (a: { id: string; maxQty: number }) => Math.min(a.maxQty, (addons[a.id] ?? 0) + (limit - used)),
    setAddon: (id: string, q: number) => setAddons({ ...addons, [id]: q }),
    toggleRemoved: (id: string) => setRemoved(removed.includes(id) ? removed.filter((x) => x !== id) : [...removed, id]),
    line: (): Omit<CartLine, 'key'> => ({ itemId: item.id, qty, removed, addons: chosen, note: note.trim() || undefined }),
  };
}

export const hasOptions = (i: MenuItem) => i.addons.length > 0 || i.base.some((b) => b.removable);
