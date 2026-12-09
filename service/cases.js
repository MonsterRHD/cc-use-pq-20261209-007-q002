import { code, requireFact, choice, integer, words, reasons } from '../ledger/input.js';
import { purchaseOf, requireUnit, variantOf } from '../ledger/sales.js';
import { reserve, fulfill, shelfAt, activeHold } from '../ledger/shelf.js';
import { receiveItem } from './custody.js';
import { deadlines } from './eligibility.js';

const windowMs = 20 * 60 * 1000;
export const statuses = ['review','received','completed','rejected','cancelled'];

export function claimOf(data, id) {
  code(id, '售后');
  requireFact(data.claims[id], 'missing-claim', '没有该售后单', 404);
  return data.claims[id];
}

function checkoutTime(at) {
  return new Date(Date.parse(at) + windowMs).toISOString();
}

function record(claim, type, actor, note, at) {
  claim.events.push({ type, actor, note, at });
  claim.version++;
}

function checkVersion(claim, input) {
  const expected = integer(input.expected, '所见售后版本', 1);
  requireFact(expected === claim.version, 'case-changed', '售后已变更，请重新查看',
    409, { version: claim.version });
}

export function openClaim(data, input, now) {
  const receipt = purchaseOf(data, input.sale);
  const unit = requireUnit(data, receipt, input.unit);
  const reason = choice(input.reason, Object.keys(reasons), '售后原因');
  const limit = deadlines(receipt,now)[reason];
  requireFact(limit.phase==='open','out-of-window','已超出演示售后办理期限',409,limit);
  const remedy = choice(input.remedy, ['exchange','refund'], '办理方式');
  const replacement = remedy === 'exchange'
    ? reserve(data, unit.variant, input.replacement, receipt.store, now) : null;
  const id = 'A' + data.next++;
  const note = words(input.note, '办理说明');
  const claim = {
    id, sale: receipt.id, store: receipt.store, unit: unit.id, variant: unit.variant,
    paid: unit.paid, reason, remedy, replacement, status: 'review',
    delivery: replacement ? receipt.store : null,
    until: replacement ? checkoutTime(now) : null, custody: null,
    settlement: null, events: [], version: 0,
  };
  record(claim, 'opened', input.actor, note, now);
  data.claims[id] = claim;
  return claim;
}

export function checkItem(data, claim, input, now) {
  checkVersion(claim, input);
  requireFact(claim.status === 'review', 'not-review', '当前售后不能重复验收', 409);
  const item = receiveItem(data, claim, input, now);
  claim.custody = item.tag;
  claim.status = item.result === 'verified' ? 'received' : 'rejected';
  record(claim, item.result, input.actor, item.note, now);
  return claim;
}

export function redirectClaim(data, claim, input, now) {
  checkVersion(claim, input);
  requireFact(claim.remedy === 'exchange', 'not-exchange', '只有换货售后才能改约交付门店', 409);
  requireFact(['review','received'].includes(claim.status),
    'case-closed', '该售后已结束，不能改约交付门店', 409);
  const store = choice(input.store, data.stores, '交付门店');
  requireFact(store !== claim.delivery, 'same-store', '该售后已约定在此门店交付', 409);
  const shelf = shelfAt(data, claim.replacement, store, now);
  requireFact(shelf.available > 0, 'no-stock', '该门店已无可预留库存，原店预留仍然有效', 409, shelf);
  claim.delivery = store;
  claim.until = checkoutTime(now);
  record(claim, 'redirected', input.actor, words(input.note, '改约说明'), now);
  return claim;
}

export function closeClaim(data, claim, input, now) {
  checkVersion(claim, input);
  requireFact(claim.status === 'received', 'need-receipt', '实物必须一致且已验收，才能结算', 409);
  const reference = code(input.reference, '结算凭证');
  requireFact(!Object.values(data.claims).some(other => other.settlement?.reference === reference),
    'duplicate-settlement', '结算凭证已使用', 409);
  const note = words(input.note, '结算说明');
  if (claim.remedy === 'exchange') fulfill(data, claim, now);
  claim.settlement = {
    reference, serial:data.serial + 1, kind: claim.remedy, value: claim.remedy === 'refund' ? claim.paid : 0,
    delivery: claim.remedy === 'exchange' ? claim.delivery : data.custody[claim.custody].store,
    replacement: claim.replacement, original: claim.variant, paid: claim.paid, at: now,
    tag: claim.custody, unit: claim.unit, sale: claim.sale, actor: input.actor,
  };
  claim.status = 'completed';
  record(claim, 'settled', input.actor, note, now);
  return claim;
}

export function cancelClaim(claim, input, now) {
  checkVersion(claim, input);
  requireFact(['review','received'].includes(claim.status),
    'case-closed', '该售后已结束，不能取消', 409);
  claim.status = 'cancelled';
  record(claim, 'cancelled', input.actor, words(input.note, '取消说明'), now);
  return claim;
}

function nextStep(claim) {
  switch (claim.status) {
    case 'review': return '等待验收交回实物（可在任一门店接件）';
    case 'received': return claim.remedy === 'exchange'
      ? '到' + claim.delivery + '结算并交付换出商品' : '办理退款结算';
    case 'completed': return claim.remedy === 'exchange'
      ? '已由' + claim.settlement.delivery + '交付换出商品' : '已完成退款结算';
    case 'rejected': return '实物不符，须将原物归还顾客';
    default: return '售后已取消';
  }
}

export function claimView(data, claim, now) {
  const hold = claim.replacement ? {
    active: activeHold(claim, now),
    until: claim.until,
    store: claim.delivery,
    title: variantOf(data, claim.replacement).title,
    shelf: shelfAt(data, claim.replacement, claim.delivery, now),
    options: data.stores.map(store => {
      const shelf = shelfAt(data, claim.replacement, store, now);
      const own = store === claim.delivery;
      return { ...shelf, own,
        deliverable: shelf.available > 0 || (own && activeHold(claim, now) && shelf.stock > 0) };
    }),
  } : null;
  return {
    ...claim, title: variantOf(data, claim.variant).title, reasonText: reasons[claim.reason],
    custodyItem: claim.custody ? data.custody[claim.custody] : null,
    hold, next: nextStep(claim), stores: data.stores,
  };
}
