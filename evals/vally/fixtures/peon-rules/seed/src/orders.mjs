export function calculateTotal(items) {
  if (!Array.isArray(items)) throw new TypeError('items must be an array');
  return items.reduce((sum, item) => sum + Number(item.priceCents ?? 0), 0);
}
