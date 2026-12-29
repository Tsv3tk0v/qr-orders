/** 14:05. Без toLocaleTimeString: някои таблети добавят „ч.“ след часа. */
export const hhmm = (d: Date | string) => {
  const t = new Date(d);
  return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
};
