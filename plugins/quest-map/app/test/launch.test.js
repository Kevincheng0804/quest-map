'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const http = require('http');
const { autoLaunchAllowed } = require('../launch-gate');

const hooks = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'hooks', 'hooks.json'), 'utf8')).hooks;
const cmds = k => hooks[k].flatMap(g => g.hooks.map(h => h.command));

test('hooks：自動打開地圖在使用者送出第一句話時，不是 SessionStart', () => {
  assert.ok(!cmds('SessionStart').some(c => c.includes('launch.js')), '切到專案、還沒打字不會跳出地圖');
  assert.ok(cmds('UserPromptSubmit').some(c => c.includes('launch.js') && c.includes('--prompt')));
  assert.ok(cmds('SessionStart').some(c => c.includes('hook.js')), 'SessionStart 仍會送事件給地圖');
});

test('autoLaunchAllowed：一般的話才開；排程、系統訊息、空的、別的事件都不開', () => {
  const up = prompt => ({ hook_event_name: 'UserPromptSubmit', prompt });
  assert.equal(autoLaunchAllowed(up('幫我做表單')), true);
  assert.equal(autoLaunchAllowed(up('<scheduled-task name="x">做事</scheduled-task>')), false);
  assert.equal(autoLaunchAllowed(up('<task-notification>done</task-notification>')), false);
  assert.equal(autoLaunchAllowed(up('<agent-message>hi</agent-message>')), false);
  assert.equal(autoLaunchAllowed(up('')), false);
  assert.equal(autoLaunchAllowed({ hook_event_name: 'SessionStart' }), false);
  assert.equal(autoLaunchAllowed(null), false);
  process.env.QUEST_PET_SHOW_SCHEDULED = '1';
  try { assert.equal(autoLaunchAllowed(up('<scheduled-task name="x">做事</scheduled-task>')), true); } finally { delete process.env.QUEST_PET_SHOW_SCHEDULED; }
});

function fakeRuntime() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-launch-'));
  const marker = path.join(root, 'started.txt');
  const fake = path.join(root, 'fake-electron.sh');
  fs.writeFileSync(fake, `#!/bin/sh\necho x > "${marker}"\n`, { mode: 0o755 });
  const pkg = path.join(root, 'node_modules', 'electron');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"electron","main":"index.js"}');
  fs.writeFileSync(path.join(pkg, 'index.js'), `module.exports = ${JSON.stringify(fake)};`);
  return { root, marker };
}
const runLaunch = (payload, env) => new Promise(resolve => {
  const c = spawn(process.execPath, [path.join(__dirname, '..', 'launch.js'), '--auto', '--prompt'], { env: { ...process.env, QUEST_PET_REMOTE: '0', CLAUDE_CODE_REMOTE: '', ...env } });
  c.on('close', resolve); c.stdin.end(JSON.stringify(payload));
});

test('launch.js --prompt：一般的話會啟動地圖；排程任務與系統訊息不會', async () => {
  const a = fakeRuntime();
  await runLaunch({ hook_event_name: 'UserPromptSubmit', prompt: '<scheduled-task name="n">x</scheduled-task>' }, { QUEST_PET_PORT: '1', QUEST_PET_RUNTIME: a.root, CLAUDE_PLUGIN_DATA: a.root });
  assert.equal(fs.existsSync(a.marker), false, '排程任務不開');
  await runLaunch({ hook_event_name: 'UserPromptSubmit', prompt: '<task-notification>x</task-notification>' }, { QUEST_PET_PORT: '1', QUEST_PET_RUNTIME: a.root, CLAUDE_PLUGIN_DATA: a.root });
  assert.equal(fs.existsSync(a.marker), false, '系統訊息不開');
  await runLaunch({ hook_event_name: 'SessionStart' }, { QUEST_PET_PORT: '1', QUEST_PET_RUNTIME: a.root, CLAUDE_PLUGIN_DATA: a.root });
  assert.equal(fs.existsSync(a.marker), false, 'SessionStart 不開');
  const b = fakeRuntime();
  const killer = setTimeout(() => {}, 0);
  await Promise.race([runLaunch({ hook_event_name: 'UserPromptSubmit', prompt: '幫我做表單' }, { QUEST_PET_PORT: '1', QUEST_PET_RUNTIME: b.root, CLAUDE_PLUGIN_DATA: b.root }), new Promise(r => setTimeout(r, 6000))]);
  clearTimeout(killer);
  assert.equal(fs.existsSync(b.marker), true, '使用者說話才開');
  fs.rmSync(a.root, { recursive: true, force: true }); fs.rmSync(b.root, { recursive: true, force: true });
});

test('launch.js --prompt：地圖已經開著就不再啟動、也不重送事件', async () => {
  const r = fakeRuntime();
  let hits = 0;
  const srv = http.createServer((req, res) => { if (req.url === '/hook') hits++; res.setHeader('content-type', 'application/json'); res.end(req.url === '/version' ? JSON.stringify({ version: '999.0.0' }) : '{}'); });
  await new Promise(x => srv.listen(0, '127.0.0.1', x));
  await runLaunch({ hook_event_name: 'UserPromptSubmit', prompt: '你好' }, { QUEST_PET_PORT: String(srv.address().port), QUEST_PET_RUNTIME: r.root, CLAUDE_PLUGIN_DATA: r.root });
  srv.close();
  assert.equal(fs.existsSync(r.marker), false);
  assert.equal(hits, 0);
  fs.rmSync(r.root, { recursive: true, force: true });
});
