import { n, get, panel, table, state, pairs } from './dom.js';
import { open } from './gateway.js';

export async function render(context) {
  const entry = await get('/api/journal/' + encodeURIComponent(context.id));
  if (!context.live()) return;
  const sections = entry.stores.map(site => {
    const rows = site.rows.map(row=>[
      row.at,row.type==='count'?'盘点':'换出',
      row.type==='count'?row.label:open(context,'payments',row.label,row.label),
      row.claim?open(context,'case',row.claim,row.claim):'—',
      row.before,row.change,row.after,
    ]);
    return panel(entry.title + ' · ' + site.store,pairs([
      ['起始库存',site.opening],['净变化',site.net],['账面库存',site.current.stock],
      ['正在预留',site.current.held],['当前可用',site.current.available],
    ]),table(['时间','类型','依据','关联售后','原值','增减','结果'],rows));
  });
  context.root.replaceChildren(n('div',{ class:'heading' },n('h2',{},'库存流水'),open(context,'stock','','返回库存')),
    sections);
}
