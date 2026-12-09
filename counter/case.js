import { get, n, panel, pairs, state, money, input, box, commit, field, select, textarea, table, names } from './dom.js';
import { open } from './gateway.js';

function receiptForm(context, claim, base) {
  const tag = input('保管签',{ maxlength:40 });
  const store = select('交回门店', claim.stores.map(name => [name, name]));
  store.value = claim.store;
  const result = select('验收结论',[['verified','实物一致'],['mismatch','实物不符']]);
  const note = textarea('验收说明');
  const output = box();
  return panel('交回实物',field('保管签',tag),field('交回门店',store),field('验收结论',result),field('说明',note),
    commit('登记验收',output,() => [base + '/receive',{
      actor:'MEI',tag:tag.value.trim().toUpperCase(),store:store.value,result:result.value,note:note.value,expected:claim.version,
    }], () => context.live() && context.refresh()),output);
}

function deliveryPanel(context, claim, base, valid) {
  const rows = claim.hold.options.map(option => [
    option.store, option.stock, option.held, option.available,
    option.own ? (claim.hold.active ? '本单预留中' : '本单约定 · 预留已过期') : '—',
    option.deliverable ? '可交付' : '暂不可',
  ]);
  let action = null;
  if (valid) {
    const choices = claim.hold.options.filter(option => !option.own && option.deliverable);
    if (choices.length) {
      const store = select('改约门店', choices.map(option =>
        [option.store, option.store + ' · 可用 ' + option.available]));
      const note = textarea('改约说明');
      const output = box();
      action = n('div',{},field('改约门店',store),field('改约说明',note),
        commit('确认改约',output,() => [base + '/delivery',{
          actor:'MEI',store:store.value,note:note.value,expected:claim.version,
        }], () => context.live() && context.refresh()),output);
    } else {
      action = n('p',{},'其它门店暂无可交付库存，可按原约定到 ' + claim.delivery + ' 领取');
    }
  }
  return panel('各店交付能力',table(['门店','账面','已预留','可用','本单','交付'],rows),action);
}

function settleForm(context, claim, base) {
  const reference = input('结算号',{ maxlength:40 });
  const note = textarea('结算说明');
  const output = box();
  return panel('收银结算',
    claim.hold ? n('p',{},'交付门店：' + claim.delivery + '（如需改店请先办理改约）') : null,
    field('结算号',reference),field('说明',note),
    commit('确认结算',output,() => [base + '/settle',{
      actor:'QIN',reference:reference.value.trim().toUpperCase(),note:note.value,expected:claim.version,
    }], () => context.live() && context.refresh()),output);
}

function cancelForm(context, claim, base) {
  const note = textarea('取消说明');
  const output = box();
  const section = n('details', { class:'panel' }, n('summary',{},'取消申请'),
    field('取消说明',note),commit('确认取消',output,() => [base + '/cancel',{
      actor:'MEI',note:note.value,expected:claim.version,
    }], () => context.live() && context.refresh()),output);
  return section;
}

function currentClaim(context, claim) {
  const values = [
    ['商品',claim.title],['小票',open(context,'sale',claim.sale,claim.sale)],
    ['购买店',claim.store],['原件位',claim.unit],['柜台状态',state(claim.status)],['售后原因',claim.reasonText],
    ['方式',state(claim.remedy)],['单件实付',money(claim.paid)],
  ];
  if (claim.hold) values.push(['替换规格',claim.hold.title],['交付门店',claim.delivery],
    ['该店可用',claim.hold.shelf.available],
    ['换货预留',claim.hold.active ? '已保留至 ' + claim.hold.until : '当前未保留']);
  if (claim.custodyItem) values.push(['保管签',claim.custodyItem.tag],
    ['交回门店',claim.custodyItem.store],['实物',state(claim.custodyItem.state)]);
  if (claim.settlement) values.push(['结算凭证',open(context,'payments',claim.settlement.reference,claim.settlement.reference)],
    ['实际交付',claim.settlement.delivery]);
  values.push(['下一步',claim.next]);
  return panel('售后事实',pairs(values));
}

export async function render(context) {
  const base = '/api/case/' + encodeURIComponent(context.id);
  const claim = await get(base);
  if (!context.live()) return;
  const valid = ['review','received'].includes(claim.status);
  context.root.replaceChildren(n('div',{ class:'heading' },n('h2',{},'售后 ' + claim.id),open(context,'queue','','返回柜台')),
    currentClaim(context,claim),
    claim.hold ? deliveryPanel(context,claim,base,valid) : null,
    claim.status === 'review' ? receiptForm(context,claim,base) : null,
    claim.status === 'received' ? settleForm(context,claim,base) : null,
    valid ? cancelForm(context,claim,base) : null,
    panel('办理过程',table(['步骤','岗位','说明','时间'],claim.events.map(event => [
      names[event.type],event.actor,event.note,event.at,
    ]))),
  );
}
