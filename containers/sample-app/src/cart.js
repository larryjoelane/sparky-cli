// Prices are in cents.
export function total(items) {
  return items.reduce((sum, i) => sum + i.price * i.quantity, 0);
}

export function format(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}
