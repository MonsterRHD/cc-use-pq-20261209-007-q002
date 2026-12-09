import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, open, receive, settle, cancel } from './helpers.js';

const WT='梧桐路店';
const NH='南河街店';
const exchange={remedy:'exchange',replacement:'YS-80'};
const at=(desk,id,store)=>desk.shelf(id).stores.find(site=>site.store===store);
const options=view=>Object.fromEntries(view.hold.options.map(option=>[option.store,option]));

test('跨店交回记录接件门店，柜台可查各店交付能力', t=>{
  const { desk }=setup(t);
  const a=open(desk,'OPEN-1',{...exchange,unit:'L1:1'});
  assert.equal(a.delivery,WT);
  const seen=receive(desk,a,'TAG-1','verified',{store:NH});
  assert.equal(seen.custodyItem.store,NH);
  const view=desk.case(a.id);
  const sites=options(view);
  assert.equal(sites[WT].own,true);
  assert.equal(sites[WT].deliverable,true);
  assert.equal(sites[NH].available,1);
  assert.equal(sites[NH].deliverable,true);
  assert.equal(view.next,'到'+WT+'结算并交付换出商品');
  assert.equal(desk.sale('T-210').history[0].custodyItem.store,NH);
  assert.equal(desk.stock().items[0].store,NH);
});

test('当地有货时改约新店，原子解除原店预留并在新店交付', t=>{
  const { desk,time }=setup(t);
  const a=receive(desk,open(desk,'OPEN-1',{...exchange,unit:'L1:1'}),'TAG-1','verified',{store:NH});
  time('2026-12-09T08:05:00.000Z');
  const moved=desk.redirect(a.id,{actor:'MEI',request:'MOVE-1',expected:a.version,store:NH,note:'家长在当地领取'}).claim;
  assert.equal(moved.delivery,NH);
  assert.equal(moved.hold.active,true);
  assert.equal(moved.hold.store,NH);
  assert.equal(at(desk,'YS-80',WT).held,0);
  assert.equal(at(desk,'YS-80',WT).available,1);
  assert.equal(at(desk,'YS-80',NH).held,1);
  assert.equal(at(desk,'YS-80',NH).available,0);
  time('2026-12-09T08:24:59.999Z');
  assert.equal(desk.case(a.id).hold.active,true);
  const other=open(desk,'OPEN-2',{...exchange,unit:'L1:2'});
  assert.equal(other.delivery,WT);
  const done=settle(desk,desk.case(a.id),'PAY-1');
  assert.equal(done.settlement.delivery,NH);
  assert.equal(at(desk,'YS-80',NH).stock,0);
  assert.equal(at(desk,'YS-80',WT).stock,1);
  assert.equal(desk.case(a.id).next,'已由'+NH+'交付换出商品');
  assert.equal(desk.sale('T-210').history[0].delivery,NH);
  const journal=desk.journal('YS-80');
  assert.equal(journal.stores.find(site=>site.store===NH).rows[0].label,'PAY-1');
  assert.equal(journal.stores.find(site=>site.store===WT).rows.length,0);
});

test('接件时当地最后一件已被别人预留，只能按原店预留领取', t=>{
  const { desk }=setup(t);
  desk.saleEntry({actor:'QIN',request:'SALE-NH',id:'T-300',store:NH,sold:'2026-12-08',
    lines:[{id:'L1',variant:'YS-73',quantity:1,paid:7000}]});
  const rival=open(desk,'OPEN-RIVAL',{sale:'T-300',unit:'L1:1',reason:'wash',...exchange});
  assert.equal(rival.delivery,NH);
  assert.equal(at(desk,'YS-80',NH).available,0);
  const a=receive(desk,open(desk,'OPEN-1',{...exchange,unit:'L1:1'}),'TAG-1','verified',{store:NH});
  const view=desk.case(a.id);
  const sites=options(view);
  assert.equal(sites[NH].deliverable,false);
  assert.equal(sites[WT].deliverable,true);
  assert.throws(()=>desk.redirect(a.id,{actor:'MEI',request:'MOVE-1',expected:view.version,store:NH,note:'尝试改约'}),
    {code:'no-stock'});
  assert.equal(desk.case(a.id).delivery,WT);
  assert.equal(desk.case(a.id).hold.active,true);
  assert.throws(()=>open(desk,'OPEN-2',{sale:'T-211',unit:'L1:1',reason:'wash',...exchange}),{code:'no-stock'});
  const done=settle(desk,desk.case(a.id),'PAY-1');
  assert.equal(done.settlement.delivery,WT);
  assert.equal(at(desk,'YS-80',WT).stock,0);
  assert.equal(at(desk,'YS-80',NH).stock,1);
  assert.equal(at(desk,'YS-80',NH).held,1);
  assert.equal(desk.case(rival.id).hold.active,true);
});

test('当地缺货时按原店仍有效的预留领取，改约被缺货拒绝', t=>{
  const { desk }=setup(t);
  desk.count({actor:'XI',request:'COUNT-OUT',variant:'YS-80',store:NH,expected:1,counted:0,note:'当地售罄'});
  const a=receive(desk,open(desk,'OPEN-1',{...exchange,unit:'L1:1'}),'TAG-1','verified',{store:NH});
  const view=desk.case(a.id);
  const sites=options(view);
  assert.equal(sites[NH].stock,0);
  assert.equal(sites[NH].deliverable,false);
  assert.throws(()=>desk.redirect(a.id,{actor:'MEI',request:'MOVE-1',expected:view.version,store:NH,note:'尝试改约'}),
    {code:'no-stock'});
  const done=settle(desk,desk.case(a.id),'PAY-1');
  assert.equal(done.settlement.delivery,WT);
  assert.equal(at(desk,'YS-80',WT).stock,0);
  const journal=desk.journal('YS-80');
  assert.deepEqual(journal.stores.find(site=>site.store===WT).rows.map(row=>row.type),['issue']);
  assert.deepEqual(journal.stores.find(site=>site.store===NH).rows.map(row=>row.type),['count']);
});

test('改约后的取消释放新店预留，原店不再受本单约束', t=>{
  const { desk }=setup(t);
  const a=open(desk,'OPEN-1',{...exchange,unit:'L1:1'});
  const moved=desk.redirect(a.id,{actor:'MEI',request:'MOVE-1',expected:a.version,store:NH,note:'改到当地'}).claim;
  assert.equal(at(desk,'YS-80',NH).held,1);
  assert.equal(at(desk,'YS-80',WT).held,0);
  cancel(desk,moved,'CANCEL-1');
  assert.equal(at(desk,'YS-80',NH).held,0);
  assert.equal(at(desk,'YS-80',NH).available,1);
  assert.equal(at(desk,'YS-80',WT).available,1);
});

test('改约仅限在办换货，拒绝同店、未知店、越岗与已结束', t=>{
  const { desk }=setup(t);
  const refund=open(desk,'OPEN-1',{unit:'L1:1'});
  assert.throws(()=>desk.redirect(refund.id,{actor:'MEI',request:'MOVE-0',expected:refund.version,store:NH,note:'退款无交付'}),
    {code:'not-exchange'});
  const a=open(desk,'OPEN-2',{...exchange,unit:'L1:2'});
  assert.throws(()=>desk.redirect(a.id,{actor:'MEI',request:'MOVE-1',expected:a.version,store:WT,note:'同店'}),
    {code:'same-store'});
  assert.throws(()=>desk.redirect(a.id,{actor:'MEI',request:'MOVE-2',expected:a.version,store:'未知店',note:'未知'}),
    {code:'invalid-choice'});
  assert.throws(()=>desk.redirect(a.id,{actor:'QIN',request:'MOVE-3',expected:a.version,store:NH,note:'越岗'}),
    {code:'wrong-desk'});
  const done=settle(desk,receive(desk,a,'TAG-1'),'PAY-1');
  assert.throws(()=>desk.redirect(a.id,{actor:'MEI',request:'MOVE-4',expected:done.claim.version,store:NH,note:'已结束'}),
    {code:'case-closed'});
});

test('分店盘点互不影响，退款按接件门店记录实际归属', t=>{
  const { desk }=setup(t);
  desk.count({actor:'XI',request:'COUNT-1',variant:'YS-73',store:NH,expected:2,counted:5,note:'当地补货'});
  assert.equal(at(desk,'YS-73',NH).stock,5);
  assert.equal(at(desk,'YS-73',WT).stock,4);
  const a=receive(desk,open(desk,'OPEN-1',{unit:'L1:1'}),'TAG-1','verified',{store:NH});
  const paid=settle(desk,a,'PAY-1');
  assert.equal(paid.settlement.delivery,NH);
  assert.equal(desk.lookupPayment('PAY-1').delivery,NH);
  const report=desk.closeout(null,null);
  assert.equal(report.payments[0].store,WT);
  assert.equal(report.payments[0].delivery,NH);
  assert.equal(desk.sale('T-210').history[0].custodyItem.store,NH);
});
