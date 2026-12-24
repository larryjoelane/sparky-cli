import { format, total } from './cart.js';

export const page = (items) => `<h1>Cart</h1><p id="total">${format(total(items))}</p>`;
