// cargo build --offline --locked --manifest-path live/Cargo.toml
// node --test live/review.test.cjs
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

test('loopback restart exposes the boundary without counting the stop as a recovery', { timeout: 20000 }, async t => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  const base = 'http://127.0.0.1:' + port;
  const binary = process.env.OB_TEST_BIN || join(__dirname, 'target', 'debug', 'orangebee-live' + (process.platform === 'win32' ? '.exe' : ''));
  const env = { ...process.env, OB_PORT: String(port) };
  delete env.OB_EDGE_DIR;
  delete env.OB_ALARM_DIR;
  const proc = spawn(binary, [], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { if (proc.exitCode == null) proc.kill(); });
  const [line] = await Promise.race([once(proc.stdout,'data'), once(proc,'exit').then(() => ['exit']), once(proc,'error').then(([e]) => { throw e; })]);
  assert.match(line.toString(), /loopback bench/);
  async function call(path, payload = {}) {
    const res = await fetch(base + path, {
      method: 'POST', signal: AbortSignal.timeout(3000),
      headers: { Origin: base, 'X-Edge-Request':'manual', 'Content-Type':'application/json' },
      body: JSON.stringify(payload)
    });
    assert.equal(res.status, 200);
    return res.json();
  }
  async function control(action) {
    const { device, generation, channel } = (await call('/catalog')).rows[0];
    assert.equal(device.bench, true);
    const outcome = await call('/control', { channel, generation, action, profile: device, confirmed: true });
    assert.equal(outcome.ok, true, outcome.error);
  }
  const snapshot = async () => (await call('/plant', { review: true })).rows[0];
  async function ask(question) {
    const res = await fetch(base + '/snapshot-stream', {
      method: 'POST', signal: AbortSignal.timeout(3000),
      headers: { Origin: base, 'X-Edge-Request': 'manual', 'Content-Type': 'application/json' },
      body: JSON.stringify({question})
    });
    assert.equal(res.status, 200);
    const lines = (await res.text()).trim().split('\n').map(s => JSON.parse(s));
    assert.equal(lines.at(-1).done, true);
    return lines.slice(1, -1).map(r => r.text).join('\n');
  }
  async function nextSample() {
    const end = Date.now() + 6000;
    do {
      const row = await snapshot();
      if (row.review.frames.length) return row;
      await delay(40);
    } while (Date.now() < end);
    assert.fail('Loopback bench did not supply a sample');
  }
  assert.match(await ask('采集复盘'), /暂无本轮采样/);
  await control('start');
  const first = await nextSample();
  assert.equal(first.review.boundary, null);
  assert.equal(first.review.lastGap, null);
  assert.match(await ask('最近有重新采集吗？'), /没有可核对的轮次切换/);
  await control('stop');
  const stopped = await snapshot();
  assert.deepEqual(stopped.review.frames, []);
  assert.equal(stopped.review.boundary, null);
  assert.equal(stopped.review.lastGap, null);
  assert.match(await ask('采集复盘'), /暂无本轮采样/);
  await control('start');
  const current = await nextSample();
  const { boundary, frames, recoveries, issues } = current.review;
  assert.equal(boundary.previous.epoch, first.generation);
  assert.equal(boundary.previous.seq, stopped.seq);
  assert.equal(boundary.current.epoch, current.generation);
  assert.equal(boundary.current.seq, frames[0].seq);
  assert.equal(boundary.current.received, frames[0].received);
  assert.equal(boundary.current.source, null);
  assert.equal(frames[0].gap, false);
  assert.equal(current.review.lastGap, null);
  assert.equal(recoveries, 0);
  assert.equal(issues, 0);
  const message = await ask('最近有重新采集吗？');
  assert.match(message, /ST02.*第 1 轮.*第 3 轮/);
  assert.match(message, /本轮.*异常 0 帧/);
  assert.match(message, /停机时长/);
  assert.match(await ask('采集复盘，帮我关闭报警'), /没有执行操作/);
  assert.match(await ask('采集复盘，能交货吗'), /无法判断/);
  t.diagnostic(JSON.stringify({boundary, recoveries, issues}));
  const exit = once(proc,'exit');
  assert.equal((await call('/exit', {confirm:true})).ok, true);
  assert.equal((await exit)[0], 0);
});

test('the handover dialog remains accessible outside hidden tabs and the bot links to review', () => {
  const read = name => require('node:fs').readFileSync(join(__dirname, '..', 'target', name), 'utf8');
  const live = read('OrangeBee-Live.html');
  const pos = live.indexOf('<dialog id="briefBox10"');
  assert.ok(pos > 0);
  const before = live.slice(0, pos);
  assert.equal((before.match(/<section\b/g) || []).length, (before.match(/<\/section>/g) || []).length);
  assert.match(live, /id="runChanges8"/);
  assert.match(read('OrangeBee-Bot.html'), /'采集复盘','quality'/);
});

// Run the shipped view function against a minimal document, including its export action.
test('quality view explains the latest receive gap and exports the same evidence', () => {
  const js = require('node:fs').readFileSync(join(__dirname, 'suite.js'), 'utf8');
  const start = js.indexOf('function quality8()');
  const end = js.indexOf('const size9=', start);
  assert.ok(start >= 0 && end > start);
  function make(tag, text, cls) {
    return { tag, textContent: text ?? '', className: cls, children: [], style: {},
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = nodes; }
    };
  }
  const elements = {qualityRows:make('div'), saveQuality:make('button')};
  let saved;
  const ctx = {
    $: id => elements[id], gridTable: (_, rows) => rows, make, action: () => make('button'),
    label5: () => '本机', stamp: String, runChanges8() {}, channels: [{device:{bench:true}}],
    save5: (file, data) => { saved = {file, data}; }
  };
  const render = require('node:vm').runInNewContext(js.slice(start, end) + '\nquality8', ctx);
  const text = el => el.textContent + el.children.map(text).join('');
  const gap = {previousSeq:1, seq:4, previousReceived:1000, received:5401,
    missingCount:2, intervalMs:4401, limitMs:4400, clockReversed:false, overLimit:true};
  function draw(detail, frames = [{seq:4,received:5401,state:'full',gap:true},
                                  {seq:5,received:6401,state:'full',gap:false}]) {
    ctx.boards = [{name:'ST02',channel:0,generation:1,review:{
      frames,issues:1,recoveries:1,timed:2,p95Us:20,lastGap:detail
    }}];
    render();
    return elements.qualityRows.children[0][0][2];
  }
  const record = draw(gap);
  assert.match(text(record), /第 4 帧/);
  assert.match(text(record), /跳过 2 个序号/);
  assert.match(text(record), /4401 ms.*4400 ms/);
  assert.doesNotMatch(text(record), /丢包|停机|复产/);
  const strip = record.children.find(el => el.className === 'qualityStrip');
  assert.match(strip.children[0].title, /跳过 2 个序号/);
  assert.doesNotMatch(strip.children[1].title, /跳过|间隔异常/);
  ctx.boards = [];
  elements.saveQuality.onclick();
  assert.equal(saved.file, 'OrangeBee-quality.json');
  assert.deepEqual(saved.data.rows[0].lastGap, gap);

  const reversed = draw({...gap, missingCount:0, previousSeq:3, previousReceived:5500,
    clockReversed:true, intervalMs:null, overLimit:false});
  assert.match(text(reversed), /接收时钟倒退/);
  assert.doesNotMatch(text(reversed), /跳过|0 ms|超过|负数/);
  // No carryover when the reported frame has rolled off or belongs to an older sample.
  assert.equal(text(draw(gap, [{seq:5,received:6401,state:'full',gap:false}])), '');
  assert.equal(text(draw({...gap, received:5200})), '');
  assert.equal(text(draw(null, [])), '');
  const legacy = draw(undefined);
  assert.equal(legacy.className, 'qualityStrip');
  assert.match(legacy.children[0].title, /间隔异常/);
});
