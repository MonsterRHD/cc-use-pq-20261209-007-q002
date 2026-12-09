import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { start } from '../app.js';
import { monitor, startBrowser, viewport, network } from './profiling.js';
import { compile } from './compile.js';

const ENTRY_BUDGET = 11 * 1024;
const WT = '梧桐路店';
const NH = '南河街店';
const clock = () => new Date('2026-12-09T04:00:00Z');

async function session(browser, directory, name, mode, assets, prepare) {
  const database = join(directory, name + '-' + mode + '.json');
  const { origin, server, clerk } = await start({ port:0, database, assets, clock });
  if (prepare) prepare(clerk);
  const probe = await monitor(browser);
  const marks = {};
  const ctx = { ...probe, origin, mode, marks,
    mark: async phase => { marks[phase] = await probe.stats(); } };
  return { ctx, server, probe };
}

async function openExchange(ctx) {
  const { page } = ctx;
  await page.goto(ctx.origin + '/?mode=' + ctx.mode);
  await ctx.ready('queue');
  await ctx.mark('queue');
  await page.getByRole('link', { name:'T-210', exact:true }).click();
  await ctx.ready('sale');
  await ctx.mark('sale');
  await page.getByRole('combobox', { name:'办理方式', exact:true }).selectOption('exchange');
  await page.getByRole('combobox', { name:'换货规格', exact:true }).selectOption('YS-80');
  await page.getByRole('textbox', { name:'申请说明' }).fill('洗后发现问题');
  await page.getByRole('button', { name:'登记售后' }).click();
  await ctx.ready('case');
  await ctx.mark('claim');
}

async function receiveAt(ctx, store) {
  const { page } = ctx;
  await page.getByRole('combobox', { name:'交回门店' }).selectOption(store);
  await page.getByRole('textbox', { name:'保管签' }).fill('TAG-01');
  await page.getByRole('textbox', { name:'验收说明' }).fill('小票与实物一致');
  await page.getByRole('button', { name:'登记验收' }).click();
  await page.getByText('已验待结', { exact:true }).waitFor();
  await ctx.ready('case');
}

async function settle(ctx, reference) {
  const { page } = ctx;
  await page.getByRole('textbox', { name:'结算号' }).fill(reference);
  await page.getByRole('textbox', { name:'结算说明' }).fill('核对后办理');
  await page.getByRole('button', { name:'确认结算' }).click();
  await page.getByRole('link', { name:reference, exact:true }).waitFor();
  await ctx.ready('case');
}

const byStore = sites => Object.fromEntries(sites.map(site => [site.store, site]));

async function scenarioLocal(browser, directory, mode, assets) {
  const { ctx, server, probe } = await session(browser, directory, 'local', mode, assets);
  const { page } = ctx;
  try {
    await openExchange(ctx);
    await receiveAt(ctx, NH);
    await page.getByRole('row').filter({ hasText:NH }).getByText('可交付', { exact:true }).waitFor();
    await page.getByRole('combobox', { name:'改约门店' }).selectOption(NH);
    await page.getByRole('textbox', { name:'改约说明' }).fill('家长在南河街店领取');
    await page.getByRole('button', { name:'确认改约' }).click();
    await page.getByText('到南河街店结算并交付换出商品').waitFor();
    await ctx.ready('case');
    await ctx.mark('redirect');
    await settle(ctx, 'PAY-01');
    await page.getByText('已由南河街店交付换出商品').waitFor();
    await ctx.mark('payment');
    await page.getByRole('link', { name:'库存与保管', exact:true }).click();
    await ctx.ready('stock');
    const row = page.getByRole('row').filter({ hasText:'TAG-01' });
    await row.getByText('办理交接', { exact:true }).click();
    await row.getByRole('textbox', { name:'实物交接说明' }).fill('移入退回品隔离柜');
    await row.getByRole('button', { name:'确认交接' }).click();
    await row.getByText('已隔离', { exact:true }).waitFor();
    await ctx.ready('stock');
    await ctx.mark('stock');
    const result = await page.evaluate(async () => {
      const get = async path => (await fetch(path)).json();
      const [claim, sale, shelf, payment, journal] = await Promise.all([
        get('/api/case/A1'), get('/api/sale/T-210'), get('/api/stock/YS-80'),
        get('/api/payments/PAY-01'), get('/api/journal/YS-80'),
      ]);
      return { claim, sale, shelf, payment, journal };
    });
    assert.equal(result.claim.delivery, NH);
    assert.equal(result.claim.custodyItem.store, NH);
    assert.equal(result.claim.settlement.delivery, NH);
    assert.equal(result.claim.status, 'completed');
    const stores = byStore(result.shelf.stores);
    assert.equal(stores[WT].stock, 1);
    assert.equal(stores[NH].stock, 0);
    assert.equal(result.sale.history[0].delivery, NH);
    assert.equal(result.sale.history[0].custodyItem.store, NH);
    assert.equal(result.payment.delivery, NH);
    const legs = byStore(result.journal.stores);
    assert.equal(legs[NH].rows[0].label, 'PAY-01');
    assert.equal(legs[WT].rows.length, 0);
    return { marks: ctx.marks, result };
  } finally {
    await probe.context.close();
    await new Promise(done => server.close(done));
  }
}

async function scenarioOrigin(browser, directory, mode, assets) {
  const { ctx, server, probe } = await session(browser, directory, 'origin', mode, assets, clerk => {
    clerk.count({ actor:'XI', request:'COUNT-OUT', variant:'YS-80', store:NH,
      expected:1, counted:0, note:'当地暂时售罄' });
  });
  const { page } = ctx;
  try {
    await openExchange(ctx);
    await receiveAt(ctx, NH);
    await page.getByRole('row').filter({ hasText:NH }).getByText('暂不可', { exact:true }).waitFor();
    await page.getByText('其它门店暂无可交付库存').waitFor();
    await settle(ctx, 'PAY-01');
    await page.getByText('已由梧桐路店交付换出商品').waitFor();
    await ctx.mark('payment');
    await page.getByRole('link', { name:'柜台', exact:true }).click();
    await ctx.ready('queue');
    await page.getByRole('link', { name:'T-210', exact:true }).click();
    await ctx.ready('sale');
    await page.getByRole('combobox', { name:'单件' }).selectOption('L1:2');
    await page.getByRole('textbox', { name:'申请说明' }).fill('另一件退回');
    await page.getByRole('button', { name:'登记售后' }).click();
    await ctx.ready('case');
    await page.getByRole('textbox', { name:'保管签' }).fill('TAG-02');
    await page.getByRole('textbox', { name:'验收说明' }).fill('复核原件无误');
    await page.getByRole('button', { name:'登记验收' }).click();
    await page.getByText('已验待结', { exact:true }).waitFor();
    await ctx.ready('case');
    await settle(ctx, 'PAY-02');
    await page.getByRole('link', { name:'对账', exact:true }).click();
    await ctx.ready('closeout');
    await ctx.mark('closeout');
    assert.equal(await page.getByRole('link', { name:'PAY-02', exact:true }).count(), 1);
    const result = await page.evaluate(async () => {
      const get = async path => (await fetch(path)).json();
      const [claim, shelf, payment, recon, stock] = await Promise.all([
        get('/api/case/A1'), get('/api/stock/YS-80'), get('/api/payments/PAY-01'),
        get('/api/closeout'), get('/api/stock'),
      ]);
      return { claim, shelf, payment, recon: recon.totals, custody: stock.items };
    });
    assert.equal(result.claim.delivery, WT);
    assert.equal(result.claim.custodyItem.store, NH);
    const stores = byStore(result.shelf.stores);
    assert.equal(stores[WT].stock, 0);
    assert.equal(stores[NH].stock, 0);
    assert.equal(result.payment.delivery, WT);
    assert.deepEqual(result.recon, { cases:2, refunds:1, refunded:6000, exchanges:1 });
    assert.equal(result.custody.find(item => item.tag === 'TAG-01').store, NH);
    assert.equal(result.custody.find(item => item.tag === 'TAG-02').store, WT);
    return { marks: ctx.marks, result };
  } finally {
    await probe.context.close();
    await new Promise(done => server.close(done));
  }
}

async function scenarioHeld(browser, directory, mode, assets) {
  const { ctx, server, probe } = await session(browser, directory, 'held', mode, assets, clerk => {
    clerk.saleEntry({ actor:'QIN', request:'SALE-NH', id:'T-300', store:NH, sold:'2026-12-08',
      lines:[{ id:'L1', variant:'YS-73', quantity:1, paid:7000 }] });
    clerk.claimEntry({ actor:'MEI', request:'OPEN-RIVAL', sale:'T-300', unit:'L1:1', reason:'wash',
      remedy:'exchange', replacement:'YS-80', note:'当地顾客换货预留' });
  });
  const { page } = ctx;
  try {
    await openExchange(ctx);
    await receiveAt(ctx, NH);
    await page.getByRole('row').filter({ hasText:NH }).getByText('暂不可', { exact:true }).waitFor();
    await page.getByText('其它门店暂无可交付库存').waitFor();
    const attempt = await page.evaluate(async () => {
      const post = (path, body) => fetch(path, { method:'POST',
        headers:{ 'content-type':'application/json' }, body:JSON.stringify(body) });
      const claim = await (await fetch('/api/case/A2')).json();
      const failed = await post('/api/case/A2/delivery', { actor:'MEI', request:'MOVE-FAIL',
        expected:claim.version, store:'南河街店', note:'尝试改约' });
      const rival = await post('/api/case', { actor:'MEI', request:'OPEN-LATE', sale:'T-211',
        unit:'L1:1', reason:'wash', remedy:'exchange', replacement:'YS-80', note:'另一顾客申请' });
      const after = await (await fetch('/api/case/A2')).json();
      return { failed:{ status:failed.status, body:await failed.json() },
        rival:{ status:rival.status, body:await rival.json() }, after };
    });
    assert.equal(attempt.failed.status, 409);
    assert.equal(attempt.failed.body.code, 'no-stock');
    assert.equal(attempt.rival.status, 409);
    assert.equal(attempt.rival.body.code, 'no-stock');
    assert.equal(attempt.after.delivery, WT);
    assert.equal(attempt.after.hold.active, true);
    await settle(ctx, 'PAY-01');
    await page.getByText('已由梧桐路店交付换出商品').waitFor();
    await ctx.mark('payment');
    const result = await page.evaluate(async () => {
      const get = async path => (await fetch(path)).json();
      const [claim, rival, shelf, payment] = await Promise.all([
        get('/api/case/A2'), get('/api/case/A1'), get('/api/stock/YS-80'), get('/api/payments/PAY-01'),
      ]);
      return { claim, rival, shelf, payment };
    });
    const stores = byStore(result.shelf.stores);
    assert.equal(stores[WT].stock, 0);
    assert.equal(stores[NH].stock, 1);
    assert.equal(stores[NH].held, 1);
    assert.equal(result.rival.hold.active, true);
    assert.equal(result.payment.delivery, WT);
    return { marks: ctx.marks, result };
  } finally {
    await probe.context.close();
    await new Promise(done => server.close(done));
  }
}

const directory = await mkdtemp(join(tmpdir(), 'junior-garment-'));
let browser;
try {
  const assets = join(directory, 'assets');
  await compile(assets);
  browser = await startBrowser();
  const local = await scenarioLocal(browser, directory, 'default', assets);
  const localSingle = await scenarioLocal(browser, directory, 'single', assets);
  const origin = await scenarioOrigin(browser, directory, 'default', assets);
  const held = await scenarioHeld(browser, directory, 'default', assets);
  assert.deepEqual(local.result, localSingle.result);
  assert.ok(local.marks.queue.bytes < localSingle.marks.queue.bytes * 0.6);
  assert.ok(local.marks.sale.bytes > local.marks.queue.bytes);
  for (const run of [local, localSingle, origin, held]) {
    assert.ok(Object.values(run.marks).every(phase => !phase.overflow && phase.bytes > 0));
  }
  for (const run of [local, origin, held]) {
    assert.ok(run.marks.queue.bytes <= ENTRY_BUDGET,
      '冷移动默认入口到小票可选的脚本传输超出 11 KiB');
  }
  console.log(JSON.stringify({ browser:browser.version(), viewport, network,
    budget:{ entry:ENTRY_BUDGET },
    scenarios:{
      '有货·当地换出':{ default:local.marks, single:localSingle.marks },
      '无货·原店领取':origin.marks,
      '当地最后一件已被预留':held.marks,
    },
    reduction:1 - local.marks.queue.bytes / localSingle.marks.queue.bytes,
    business:{
      equivalent:true,
      localDelivery:local.result.payment.delivery,
      originDelivery:origin.result.payment.delivery,
      heldDelivery:held.result.payment.delivery,
      closeout:origin.result.recon,
    },
  }, null, 2));
} finally {
  if (browser) await browser.close();
  await rm(directory, { recursive:true, force:true });
}
