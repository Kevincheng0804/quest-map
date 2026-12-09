'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isPlanTool, planItems, normStatus } = require('../plan-tool');
const { createSession } = require('../state');
const { createStats } = require('../stats');

test('isPlanTool：桌面版的 update_plan 與同類名稱；TodoWrite 另外處理', () => {
  assert.ok(isPlanTool('mcp__ccd_turn__update_plan'));
  assert.ok(isPlanTool('update_plan'));
  assert.ok(isPlanTool('mcp__x__write_todos'));
  assert.equal(isPlanTool('TodoWrite'), false);
  assert.equal(isPlanTool('Bash'), false);
  assert.equal(isPlanTool(undefined), false);
});

test('planItems：各種可能的格式都讀得出文字與狀態', () => {
  assert.deepEqual(planItems({ plan: [{ step: '甲', status: 'completed' }, { step: '乙', status: 'in_progress' }, { step: '丙', status: 'pending' }] }).map(x => [x.content, x.status]), [['甲', 'completed'], ['乙', 'in_progress'], ['丙', 'pending']]);
  assert.deepEqual(planItems({ todos: [{ content: 'a', status: 'in-progress', activeForm: 'doing a' }] })[0].activeForm, 'doing a');
  assert.deepEqual(planItems({ steps: ['x', 'y'] }).map(x => x.status), ['pending', 'pending']);
  assert.deepEqual(planItems({ explanation: 'why', items: [{ title: 't', done: true }] })[0].status, 'completed');
  assert.deepEqual(planItems({ whatever: [{ text: 'z', state: 'Done' }] })[0], { content: 'z', status: 'completed', description: undefined, activeForm: undefined });
  assert.equal(planItems({ plan: [] }), null);
  assert.equal(planItems({ plan: [{ foo: 1 }] }), null);
  assert.equal(planItems(null), null);
  assert.equal(planItems('x'), null);
  assert.equal(normStatus('IN PROGRESS'), 'in_progress'); assert.equal(normStatus('Canceled'), 'deleted'); assert.equal(normStatus(undefined), 'pending');
});

const ev = (tool, input) => ({ hook_event_name: 'PostToolUse', tool_name: tool, tool_input: input });
const PLAN_MD = '# 計畫：做事\n\n## 要改的地方\n1. 計畫甲\n2. 計畫乙\n3. 計畫丙\n';

test('桌面版的清單工具：換掉計畫骨架，勾選狀態跟著變', () => {
  const s = createSession();
  s.handle({ hook_event_name: 'UserPromptSubmit', prompt: '做一個專案' });
  s.handle(ev('ExitPlanMode', { plan: PLAN_MD }));
  assert.deepEqual(s.plan().levels.map(l => l.title), ['計畫甲', '計畫乙', '計畫丙']);
  const T = 'mcp__ccd_turn__update_plan';
  s.handle(ev(T, { plan: [{ step: '建立骨架', status: 'completed' }, { step: '抓資料', status: 'completed' }, { step: '寫模擬器', status: 'in_progress' }, { step: '跑訓練', status: 'pending' }] }));
  let p = s.plan();
  assert.deepEqual(p.levels.map(l => [l.title, l.status]), [['建立骨架', 'done'], ['抓資料', 'done'], ['寫模擬器', 'doing'], ['跑訓練', 'todo']]);
  s.handle(ev(T, { plan: [{ step: '建立骨架', status: 'completed' }, { step: '抓資料', status: 'completed' }, { step: '寫模擬器', status: 'completed' }, { step: '跑訓練', status: 'in_progress' }] }));
  p = s.plan();
  assert.deepEqual(p.levels.map(l => l.status), ['done', 'done', 'done', 'doing']);
  assert.ok(p.levels.every(l => l.status !== 'cancel'));
});

test('桌面版的清單工具：讀不出清單時不清掉計畫骨架；已用 quest_plan 的對話忽略它', () => {
  const s = createSession();
  s.handle({ hook_event_name: 'UserPromptSubmit', prompt: 'x' });
  s.handle(ev('ExitPlanMode', { plan: PLAN_MD }));
  s.handle(ev('mcp__ccd_turn__update_plan', { weird: 'format' }));
  assert.equal(s.plan().levels.length, 3);
  const q = createSession();
  q.handle({ hook_event_name: 'UserPromptSubmit', prompt: 'x' });
  q.applyPlan({ goal: 'g', steps: [{ title: '甲', status: 'in_progress' }] }, true);
  q.handle(ev('mcp__ccd_turn__update_plan', { plan: [{ step: '別的', status: 'pending' }] }));
  assert.deepEqual(q.plan().levels.map(l => l.title), ['甲']);
});

test('stats：清單類工具只記欄位名稱與狀態字，不含內容', () => {
  const st = createStats(() => 1);
  st.record('hook', { hook_event_name: 'PostToolUse', tool_name: 'mcp__ccd_turn__update_plan', tool_input: { explanation: '祕密說明', plan: [{ step: '祕密步驟', status: 'completed' }, { step: 'b', status: 'pending' }] } });
  st.record('hook', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } });
  const sh = st.snapshot().toolShapes;
  assert.deepEqual(Object.keys(sh), ['mcp__ccd_turn__update_plan']);
  assert.deepEqual(sh['mcp__ccd_turn__update_plan'].itemKeys, ['step', 'status']);
  assert.deepEqual(sh['mcp__ccd_turn__update_plan'].statuses.sort(), ['completed', 'pending']);
  assert.ok(!JSON.stringify(sh).includes('祕密'));
});
