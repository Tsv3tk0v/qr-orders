import { api } from '../lib/api';

const M = '/api/admin/menu';
const id = (r: { id: string }) => r.id;

/** Четири продукта за проба: с добавки, с „без“ и два прости. Собственикът ги сменя с истинските. */
export async function addSampleMenu() {
  const cat = (bg: string, en: string) => api.post<{ id: string }>(`${M}/categories`, { name: { bg, en } }).then(id);
  const part = (bg: string, en: string, addonPriceCents: number | null, removable = true) =>
    api.post<{ id: string }>(`${M}/components`, { name: { bg, en }, addonPriceCents, removable }).then(id);
  const item = (primaryCategoryId: string, bg: string, en: string, priceCents: number, more: object = {}) =>
    api.post<{ id: string }>(`${M}/items`, { name: { bg, en }, priceCents, primaryCategoryId, ...more }).then(id);
  const food = await cat('Храна', 'Food');
  const drinks = await cat('Напитки', 'Drinks');
  const onion = await part('Лук', 'Onion', null);
  const tomato = await part('Домати', 'Tomatoes', null);
  const meat = await part('Допълнително месо', 'Extra meat', 300);
  const sauce = await part('Лют сос', 'Hot sauce', 50);
  const doner = await item(food, 'Дюнер телешко', 'Beef doner', 950, { badgeHit: true, prepMinutes: 8, allergens: ['gluten', 'milk'],
    description: { bg: 'Хрупкав хляб, телешко месо, домати, лук.', en: 'Crispy bread, beef, tomatoes, onion.' } });
  await api.put(`${M}/items/${doner}/components`, { base: [onion, tomato], addons: [{ componentId: meat, maxQty: 2 }, { componentId: sauce, maxQty: 1 }], maxAddons: 5 });
  await item(food, 'Картофки порция', 'French fries', 350, { prepMinutes: 5 });
  await item(drinks, 'Айрян 330 мл', 'Ayran 330 ml', 180, { allergens: ['milk'] });
  await item(drinks, 'Минерална вода 500 мл', 'Mineral water 500 ml', 120);
}
