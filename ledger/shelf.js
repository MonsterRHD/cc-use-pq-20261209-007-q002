import { integer, requireFact, words, choice } from './input.js';
import { variantOf } from './sales.js';

export function activeHold(claim, now) {
  return claim.remedy === 'exchange' && ['review','received'].includes(claim.status) && claim.until > now;
}

export function shelfAt(data, id, store, now) {
  const variant = variantOf(data, id);
  const stock = variant.stock[store] ?? 0;
  const held = Object.values(data.claims).filter(claim => claim.replacement === id
    && claim.delivery === store && activeHold(claim, now)).length;
  const available = stock - held;
  requireFact(available >= 0, 'negative-stock', '库存数据与现有预留不一致', 500);
  return { store, stock, held, available };
}

export function shelfOf(data, id, now) {
  const variant = variantOf(data, id);
  const stores = data.stores.map(store => shelfAt(data, id, store, now));
  const total = key => stores.reduce((sum, site) => sum + site[key], 0);
  return { id, title: variant.title, family: variant.family, size: variant.size, color: variant.color,
    stock: total('stock'), held: total('held'), available: total('available'), stores };
}

export function alternatives(data, source, store, now) {
  const origin = variantOf(data, source);
  return Object.values(data.variants).filter(item => item.family === origin.family)
    .map(item => ({ id: item.id, title: item.title, ...shelfAt(data, item.id, store, now) }));
}

export function reserve(data, source, target, store, now) {
  const purchased = variantOf(data, source);
  const next = variantOf(data, target);
  requireFact(purchased.family === next.family, 'different-family', '只可换同款其它规格');
  const shelf = shelfAt(data, target, store, now);
  requireFact(shelf.available > 0, 'no-stock', '该规格在' + store + '已无可预留库存', 409, shelf);
  return next.id;
}

export function fulfill(data, claim, now) {
  const shelf = shelfAt(data, claim.replacement, claim.delivery, now);
  if (!activeHold(claim, now)) {
    requireFact(shelf.available > 0, 'hold-expired', '预留过期且没有可用库存，请先重新确认',
      409, shelf);
  }
  requireFact(shelf.stock > 0, 'no-stock', '没有可交接的换货商品', 409, shelf);
  data.variants[claim.replacement].stock[claim.delivery] -= 1;
  return shelf;
}

export function adjustStock(data, input, now) {
  const store = choice(input.store, data.stores, '盘点门店');
  const shelf = shelfAt(data, input.variant, store, now);
  const expected = integer(input.expected, '原库存');
  requireFact(shelf.stock === expected, 'inventory-changed', '货架库存已变更', 409, shelf);
  const counted = integer(input.counted, '实有库存', 0, 10000);
  requireFact(counted >= shelf.held, 'protected-holds', '盘点少于在途已预留件数', 409, shelf);
  const note = words(input.note, '盘点依据');
  requireFact(counted !== expected, 'no-change', '实有数量未发生变化', 409);
  data.variants[input.variant].stock[store] = counted;
  const movement = { serial:data.serial + 1, variant: input.variant, store,
    before: expected, after: counted, note, at: now };
  data.counts.push(movement);
  return movement;
}
