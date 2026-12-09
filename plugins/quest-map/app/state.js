'use strict';
// 把 Claude Code 的 hook 事件，翻成闖關地圖要的計畫 JSON。
const path = require('path');
const { t: tr, all } = require('./i18n');
const { parsePlan } = require('./plan-md');
const { isPlanTool, planItems } = require('./plan-tool');

const short = (s, n) => {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
// 兩個標題像不像（用相鄰兩字的重疊比例），用來分辨「改措辭」和「換成別件事」
const grams = t => { const g = new Set(); t = t.toLowerCase().replace(/\s+/g, ''); for (let i = 0; i < t.length - 1; i++) g.add(t.slice(i, i + 2)); return g; };
const alike = (a, b) => { const x = grams(a), y = grams(b); let n = 0; x.forEach(g => { if (y.has(g)) n++; }); return n / Math.max(Math.min(x.size, y.size), 1) >= 0.5; };
// 使用者送出的文字常被桌面版或編輯器塞了一些不是使用者打的內容（系統提示、編輯器狀態、排程任務標籤），
// 顯示前先拿掉，地圖上才會是使用者自己的話。其他原樣保留，不猜別的標籤。
// 清完以後剩什麼；清完是空的回傳 ''（只有系統訊息）
function stripPrompt(text) {
  let t = String(text == null ? '' : text);
  const sched = t.match(/^\s*<scheduled-task\s+name="([^"]*)"/);
  if (sched) return tr('prompt.sched', { name: sched[1] });
  t = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ');
  const open = t.indexOf('<system-reminder>');
  if (open >= 0) t = t.slice(0, open);   // 沒收尾的：從那裡切到結尾
  t = t.replace(/<(ide_[a-z_]+)>[\s\S]*?<\/\1>/g, ' ');
  t = t.replace(/<\/?pasted_content\b[^>]*>/g, ' ');   // 使用者貼上的內容：標籤拿掉，留下裡面的字
  // Claude Code 自己塞進來的訊息（背景工作通知、子代理／隊友訊息等），不是使用者打的
  t = t.replace(/<((?:task|agent|teammate|subagent|system)-[a-z-]+)\b[^>]*>[\s\S]*?<\/\1>/g, ' ');
  t = t.replace(/^\s*<(?:task|agent|teammate|subagent|system)-[a-z-]+\b[^>]*>[\s\S]*$/, ' ');   // 沒收尾的：整段丟掉
  return t.replace(/\s+/g, ' ').trim();
}
const cleanPrompt = text => stripPrompt(text) || tr('prompt.system');
const baseName = p => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop();

// Bash 指令只分類、不顯示內容（指令裡可能有密碼或金鑰）
const BASH_KINDS = [
  [/\b(jest|vitest|pytest|mocha|rspec|phpunit)\b|\b(npm|yarn|pnpm|bun)\s+(run\s+)?test\b|\b(go|cargo)\s+test\b|\bnode\s+--test\b/i, 'act.test'],
  [/\b(npm|yarn|pnpm|bun|pip3?|poetry|brew|apt(-get)?|cargo|gem|composer)\s+(install|add|i)\b/i, 'act.install'],
  [/\bgit\s+commit\b/i, 'act.commit'],
  [/\bgit\s+push\b/i, 'act.push'],
  [/\b(npm|yarn|pnpm|bun)\s+(run\s+)?(start|dev|serve|preview)\b|\bhttp\.server\b|\bserve\b/i, 'act.serve'],
  [/\b(tsc|webpack)\b|\bvite\s+build\b|\b(next|cargo)\s+build\b|\b(npm|yarn|pnpm|bun)\s+(run\s+)?build\b/i, 'act.build']
];
// 工具 → 一句白話的「現在在做什麼」。只用檔名，不用完整路徑；不認得的工具回傳 null（不更新）。
function activityOf(tool, input) {
  input = input || {};
  const f = short(baseName(input.file_path || input.path || input.notebook_path), 28);
  const mk = (k, name) => ({ text: tr(k, { f: name }), k, f: name });
  switch (tool) {
    case 'Read': return f ? mk('act.read', f) : mk('act.read0');
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return f ? mk('act.edit', f) : mk('act.edit0');
    case 'Write': return f ? mk('act.write', f) : mk('act.write0');
    case 'Grep': case 'Glob': return mk('act.search');
    case 'WebFetch': case 'WebSearch': return mk('act.web');
    case 'Task': case 'Agent': return mk('act.agent');
    case 'Bash': { const cmd = String(input.command || ''); const hit = BASH_KINDS.find(([re]) => re.test(cmd)); return mk(hit ? hit[1] : 'act.cmd'); }
    default: return null;
  }
}
// 工具跑完後改成過去式，留到下一個動作開始：Claude 想下一步的那幾秒，泡泡還看得到剛剛做了什麼
const pastOf = a => ({ text: tr(a.k + '.done', { f: a.f }), k: a.k, f: a.f, done: true });
// 動過哪個檔案（只記有改動的工具）
function touchedOf(tool, input) {
  input = input || {};
  const name = short(baseName(input.file_path || input.path || input.notebook_path), 28);
  if (!name) return null;
  if (tool === 'Edit' || tool === 'MultiEdit' || tool === 'NotebookEdit') return { verb: tr('touch.edit'), name };
  if (tool === 'Write') return { verb: tr('touch.write'), name };
  return null;
}
// Claude 收尾訊息的第一句白話：去掉 markdown 符號、標題、清單符號
function summaryOf(msg) {
  const raw = String(msg || '').replace(/(?:[A-Za-z]:)?(?:[\\/][^\s,，。；;:：()（）「」`]+){2,}/g, m => baseName(m)).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const body = raw.filter(l => !/^#{1,6}\s/.test(l));   // 標題不當總結，除非整段只有標題
  const lines = (body.length ? body : raw).map(l => l
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^(#{1,6}|[-*+>]|\d+[.)])\s+/, '')
    .replace(/[*_`~]/g, '').trim()).filter(Boolean);
  const line = /[:：]$/.test(lines[0] || '') && lines[1] ? lines[0] + lines[1] : (lines[0] || '');
  const m = line.match(/^(.{6,}?)(?:[。！？!?]|\.(?=\s|$))/);
  return short(m ? m[1] : line.replace(/[。！？!?.:：]+$/, ''), 60);
}
const MAP = { pending: 'todo', in_progress: 'doing', completed: 'done', deleted: 'cancel' };

// 要請使用者動手的事：待辦項目開頭加 【你來做】（或 [YOU]），地圖畫成只有使用者打得開的門，做完由 Claude 驗證後才標完成
const USER_MARK = /^\s*(?:【\s*(?:你來做|你要做|等你)\s*】|\[\s*(?:you|user|你來做)\s*\])\s*/i;
const splitUser = t => { const s = String(t == null ? '' : t); return USER_MARK.test(s) ? { title: s.replace(USER_MARK, ''), user: true } : { title: s, user: false }; };
// 還沒被改過的預設文字，顯示時跟著目前語言走（切換語言後待命畫面也會換）
const dflt = (v, key) => all(key).includes(v) ? tr(key) : v;
function createSession() {
  const S = {
    round: 1, world: tr('world.idle'), goal: tr('goal.idle'), pastWorlds: [], finalGoal: tr('final.default'),
    userSaid: '', aiSays: tr('says.idle'),
    levels: [], solo: 'todo', prompted: false, waitingFor: null, waitId: null, waitPrev: null,
    project: '', seq: 0, taskSeq: 0, toast: null, labels: new Map(), prog: new Map(),
    specAmbiguous: 0,   // Spectra 有幾個進行中的變更、還沒對上是哪一個
    pendingSaid: null,   // 計畫進行中、還沒被認領的使用者的話
    promptSeq: 0,   // 使用者說過幾句話（判斷「你來做」的項目有沒有等到使用者回報）
    waitSince: null,   // 從什麼時候開始在等使用者（毫秒時間）
    chat: false,   // 來自 Cowork／聊天（沒有 hooks），進度全靠 Claude 回報
    activity: null, touched: new Map(), summary: ''   // 現在在做什麼、這次動過的檔案（依關卡）、收尾的一句話
  };
  // Claude 透過 MCP 工具補上的白話名稱：用待辦原文或任務編號對應
  const norm = t => splitUser(t).title.trim().toLowerCase();   // 比對時不看「你來做」標記
  const disp = l => {
    const b = S.labels.get(norm(l.title)) || S.labels.get(l.id);
    const out = b ? { ...l, title: b.title || l.title, plain: b.plain || l.plain, tech: b.tech || l.tech } : { ...l };
    if (l.user && (out.status === 'doing' || out.status === 'adjust')) { out.status = 'wait'; out.reason = tr('reason.user'); }   // 輪到使用者：不用偵測，等他回來說做好了、Claude 驗證
    const st = stepsOf(l);
    if (st) out.steps = st.names.map((title, i) => ({ title, done: l.status === 'done' || i < st.done }));
    return out;
  };
  // 一個任務裡的小步驟：名稱來自 describe_quest，做完幾步來自 quest_progress
  const stepsOf = l => {
    const b = S.labels.get(norm(l.title)) || S.labels.get(l.id);
    const p = S.prog.get(l.id);
    const total = Math.max((b && b.steps ? b.steps.length : 0), (p && p.total) || 0);
    if (!total) return null;
    const names = Array.from({ length: total }, (_, i) => (b && b.steps && b.steps[i]) || tr('step.n', { n: i + 1 }));
    return { names, total, done: Math.min((p && p.done) || 0, total) };
  };
  const real = () => S.levels.filter(l => l.status !== 'cancel');
  // 沒有待辦清單的小任務也當成一關，Claude 補的白話名稱和小步驟就掛在它身上
  const soloLv = () => ({ id: 'solo' + S.round, title: tr('level.solo'), status: S.solo });
  const quote = () => S.chat ? tr('quote.chat') : ((S.pendingSaid || S.userSaid) ? tr('quote.said', { said: S.pendingSaid || S.userSaid }) : tr('quote.plain'));
  const working = () => S.levels.find(l => l.status === 'doing') || S.levels.find(l => l.status === 'adjust');

  function clearWait() {
    if (!S.waitingFor) return false;
    const l = S.levels.find(x => x.id === S.waitId);
    if (l && l.status === 'wait') { l.status = S.waitPrev || 'doing'; delete l.reason; if (l.keepReason) l.reason = l.keepReason; }
    if (S.solo === 'wait') S.solo = 'doing';
    S.waitingFor = null; S.waitId = null; S.waitPrev = null; S.waitSince = null;
    return true;
  }
  function setWait(text) {
    clearWait();
    const l = working() || S.levels.find(x => x.status === 'todo');
    if (l) {
      S.waitId = l.id; S.waitPrev = l.status === 'todo' ? 'doing' : l.status;
      l.keepReason = l.reason; l.status = 'wait'; l.reason = tr('reason.wait');
    } else { S.solo = 'wait'; }
    S.waitingFor = text; S.waitSince = Date.now();
    S.aiSays = tr('says.door');
  }
  function archive() {
    S.specBound = false; S.bound = null;
    const r = real();
    S.pastWorlds.push({ name: S.world, summary: r.length ? r.map(l => disp(l).title).join(tr('sep')) : S.goal });
    S.pendingSaid = null;
    if (S.pastWorlds.length > 60) S.pastWorlds.shift();   // 最多留 60 個已完成的世界，編號靠 round 推算不受影響
    S.round++; S.levels = []; S.solo = 'doing';
    S.world = short(S.userSaid, 9) || tr('world.round', { n: S.round }); S.goal = short(S.userSaid, 36) || S.world;
  }
  const allDone = () => { const r = real(); return r.length > 0 && r.every(l => l.status === 'done'); };
  function say() {
    const cur = working();
    const name = cur && disp(cur).title;
    const st = cur && stepsOf(cur);
    const at = st && st.done < st.total ? tr('step.at', { i: st.done + 1, n: st.total, name: st.names[st.done] }) : '';
    if (cur) S.aiSays = cur.status === 'adjust' ? tr('says.rework', { name, at }) : tr('says.fight', { name, at });
    else if (!S.levels.length && S.prompted && S.solo === 'doing' && S.labels.has(soloLv().id)) {
      const sl = disp(soloLv()), sst = stepsOf(sl);
      const sat = sst && sst.done < sst.total ? tr('step.at', { i: sst.done + 1, n: sst.total, name: sst.names[sst.done] }) : '';
      S.aiSays = tr('says.working', { name: sl.title, at: sat });
    }
    else if (allDone()) S.aiSays = tr('says.worldDone');
  }
  function setToast(added, cancelled, rework) {
    const parts = [added && tr('toast.added', { n: added }), cancelled && tr('toast.cancelled', { n: cancelled }), rework && tr('toast.rework', { n: rework })].filter(Boolean);
    if (parts.length) S.toast = tr('toast.prefix') + parts.join(tr('sep.toast'));
    if (parts.length && S.pendingSaid) { S.userSaid = S.pendingSaid; S.pendingSaid = null; }   // 這句話改了計畫：顯然跟任務有關
  }
  const nextStatus = (old, raw) => {
    const st = MAP[raw] || 'todo';
    if (old && (old.status === 'done' || old.status === 'adjust') && st !== 'done' && st !== 'cancel') return 'adjust';
    return st;
  };

  function onPrompt(raw) {
    if (!stripPrompt(raw)) return;   // 只有系統訊息（例如背景工作的通知）：不當成使用者說話，不開新一輪
    S.promptSeq++;
    const text = cleanPrompt(raw);
    clearWait();
    S.activity = null; S.touched.clear(); S.summary = '';
    // 計畫進行中：這句話先「待定」，不蓋掉「你剛剛說」。等它讓計畫變動、或 Claude 帶 said 認領，才算跟任務有關
    const inPlan = S.prompted && S.levels.length > 0 && !allDone();
    if (inPlan) S.pendingSaid = short(text, 60);
    else { S.userSaid = short(text, 60); S.pendingSaid = null; }
    S.levels.forEach(l => { delete l.isNew; });
    const fresh = !S.prompted;
    const finished = allDone() || (S.levels.length === 0 && S.prompted && S.solo === 'done');
    if (finished) archive();
    else if (fresh) { S.world = short(text, 9); S.goal = short(text, 36); S.solo = 'doing'; }
    S.prompted = true;
    S.aiSays = (fresh || finished) ? tr('says.received') : tr('says.heard');
  }

  // TodoWrite：每次都給整份清單，用內容比對前後差異
  function onTodos(list, keepWait) {
    if (!Array.isArray(list)) return;
    if (!keepWait) clearWait();   // 規格任務檔的重讀不該把「等你同意」解除
    const nameOf = t => splitUser(t.content || t.subject || '').title;
    if (allDone() && list.length && !list.some(t => S.levels.some(l => l.title === nameOf(t)))) archive();
    const old = S.levels, oldActive = real(), hadPlan = oldActive.length > 0;
    const byTitle = new Map(oldActive.map(l => [l.title, l]));
    const newTitles = new Set(list.map(t => nameOf(t)));
    const used = new Set();
    let added = 0, rework = 0, cancelled = 0;
    const next = list.map((t, i) => {
      const title = nameOf(t) || tr('step.item', { n: i + 1 }), isUser = t.user || splitUser(t.content || t.subject).user;
      let o = byTitle.get(title);
      // 只是改措辭：同一個位置、清單一樣長，就當同一關，安靜更新
      if (!o && oldActive.length === list.length && oldActive[i] && !newTitles.has(oldActive[i].title) && alike(oldActive[i].title, title)) o = oldActive[i];
      if (o) used.add(o.id);
      // 「你來做」的項目：Claude 不能自己標完成。一定要輪到使用者（標成進行中）之後、使用者又說過話，才算他回報、Claude 驗證過
      let rawStatus = t.status, askedAt = o ? o.askedAt : undefined;
      if (isUser) {
        if (rawStatus === 'in_progress' && askedAt === undefined) askedAt = S.promptSeq;
        if (rawStatus === 'completed' && !(askedAt !== undefined && S.promptSeq > askedAt)) { rawStatus = 'in_progress'; if (askedAt === undefined) askedAt = S.promptSeq; }
      }
      const status = nextStatus(o, rawStatus);
      const lv = { id: o ? o.id : 't' + (++S.seq), title, status, plain: t.description || t.activeForm || title, tech: tr(S.chat ? 'tech.chat' : 'tech.code', { title }) };
      if (isUser) { lv.user = true; if (askedAt !== undefined) lv.askedAt = askedAt; }
      if (o && o.isNew) lv.isNew = true;
      if (o && o.reason && status !== 'done') lv.reason = o.reason;
      if (!o && hadPlan) { lv.isNew = true; lv.reason = tr('reason.new', { quote: quote() }); added++; }
      if (status === 'adjust' && (!o || o.status !== 'adjust')) { lv.reason = tr('reason.rework', { quote: quote() }); rework++; }
      return lv;
    });
    // 從清單消失的：做完的留著，沒做完的算「已拆除」，放回原本的位置附近
    old.forEach((o, i) => {
      if (used.has(o.id)) return;
      if (o.status !== 'cancel' && o.status !== 'done') { o.status = 'cancel'; o.reason = tr('reason.cancel', { quote: quote() }); delete o.isNew; cancelled++; }
      const before = old.slice(0, i).reverse().find(x => next.some(n => n.id === x.id));
      next.splice(before ? next.findIndex(n => n.id === before.id) + 1 : 0, 0, o);
    });
    S.levels = next;
    setToast(added, cancelled, rework);
    say();
  }

  // TaskCreate / TaskUpdate：一次一筆
  function findId(resp) {
    if (resp == null) return null;
    const s = typeof resp === 'string' ? resp : JSON.stringify(resp);
    const m = s.match(/"(?:id|taskId|task_id)"\s*:\s*"?([\w-]+)/) || s.match(/[Tt]ask #?(\d+)/);
    return m ? m[1] : null;
  }
  function onTaskCreate(input, resp) {
    clearWait();
    if (allDone()) archive();
    const started = S.levels.some(l => l.status !== 'todo');
    let id = findId(resp);
    if (id && /^\d+$/.test(id)) S.taskSeq = Math.max(S.taskSeq, +id); else if (!id) id = String(++S.taskSeq);
    if (S.levels.some(l => l.id === 'k' + id)) return;
    const sp = splitUser(input.subject || input.content || '');
    const title = sp.title || tr('step.item', { n: id });
    const lv = { id: 'k' + id, title, ...(sp.user ? { user: true } : {}), status: 'todo', plain: input.description || input.activeForm || title, tech: tr('tech.task', { id, title }) };
    if (started) { lv.isNew = true; lv.reason = tr('reason.new', { quote: quote() }); setToast(1, 0, 0); }
    S.levels.push(lv);
  }
  function onTaskUpdate(input) {
    clearWait();
    const l = S.levels.find(x => x.id === 'k' + (input.taskId ?? input.id));
    if (!l) return;
    if (input.subject) l.title = input.subject;
    if (input.description) l.plain = input.description;
    if (!input.status) return;
    let raw = input.status;
    if (l.user) {   // 同 TodoWrite：使用者說過話之後，「你來做」的項目才能標完成
      if (raw === 'in_progress' && l.askedAt === undefined) l.askedAt = S.promptSeq;
      if (raw === 'completed' && !(l.askedAt !== undefined && S.promptSeq > l.askedAt)) { raw = 'in_progress'; if (l.askedAt === undefined) l.askedAt = S.promptSeq; }
    }
    const st = nextStatus(l, raw);
    if (st === 'cancel' && l.status !== 'cancel') { l.reason = tr('reason.cancel', { quote: quote() }); delete l.isNew; setToast(0, 1, 0); }
    else if (st === 'adjust' && l.status !== 'adjust') { l.reason = tr('reason.rework', { quote: quote() }); setToast(0, 0, 1); }
    else if (st === 'done') delete l.reason;
    l.status = st;
    say();
  }

  function onNotification(e) {
    const type = e.notification_type || '', msg = String(e.message || '');
    const needsUser = type === 'permission_prompt' || type === 'elicitation_dialog' || (!type && /permission|needs your|waiting for your/i.test(msg));
    if (needsUser) {
      const tool = (msg.match(/permission to use (.+?)\.?$/i) || [])[1];
      setWait(tool ? tr('wait.tool', { tool }) : tr('wait.msg', { msg: short(msg, 60) }));
    } else if (type === 'idle_prompt' && !S.waitingFor) {
      S.aiSays = tr('says.waitNext');
    }
  }
  function onStop(e) {
    S.pendingSaid = null;   // 這一輪都沒被認領的話，不是任務的一部分
    clearWait();
    S.activity = null;
    const asked = /[?？]\s*$/.test(String(e.last_assistant_message || '').trim());
    if (asked) { setWait(tr('wait.asked')); return; }
    // 完成以計畫為準：Stop 只代表 Claude 停下來。有清單就要所有關卡（含使用者中途加的分支）都通關；沒有清單才用 Stop 當完成。
    S.summary = summaryOf(e.last_assistant_message);
    if (S.levels.length === 0) { if (S.prompted) S.solo = 'done'; S.aiSays = S.summary ? tr('says.doneSolo', { summary: S.summary }) : tr('says.doneSolo0'); }
    else if (allDone()) S.aiSays = S.summary ? tr('says.worldAll', { summary: S.summary }) : tr('says.worldAll0');
    else S.aiSays = tr('says.stopped');
  }

  // 一杯水 = 一個任務。Claude Code 不會說一個任務做到幾成，所以用「這個任務已經動了幾次工具」估水位：
  // 越做越接近九成，真正完成才倒滿。
  const cupId = () => { const w = working() || S.levels.find(l => l.id === S.waitId); return w ? w.id : (S.levels.length ? null : 'solo'); };
  function tick() {
    const id = cupId();
    if (!id || (id === 'solo' && S.solo === 'todo')) return false;
    if (S.tickId !== id) { S.tickId = id; S.ticks = 0; }
    S.ticks++;
    return true;
  }
  function cupFill() {
    if (S.levels.length ? allDone() : S.solo === 'done') return 1;
    const id = cupId();
    if (!id) return 0;
    const ticks = id === S.tickId ? S.ticks : 0;
    const lv = id === 'solo' ? soloLv() : S.levels.find(l => l.id === id);
    const st = lv && stepsOf(lv);
    // 有回報小步驟：水位照「做完幾步」精確地漲，目前這一步裡面再用工具次數慢慢補一點（最多補到這一步的八成）
    if (st) return Math.min(0.96, (st.done + Math.min(0.8, 1 - Math.exp(-ticks / 8))) / st.total);
    // 沒回報：退回用工具次數估，最多九成
    const est = Math.min(0.9, 1 - Math.exp(-ticks / 10));
    return S.chat ? Math.max(0.3, est) : est;   // 聊天沒有工具事件可以估，進行中的那一步固定從 0.3 起跳
  }

  // 把 Claude 給的 task（任務編號、清單第幾項、或項目原文）對到關卡；沒給就是目前這一關
  function resolve(task) {
    if (!S.levels.length) return soloLv();   // 沒有清單：只有單一任務，不管 task 寫什麼都是它
    const key = norm(task);
    if (!key) return working() || S.levels.find(l => l.id === S.waitId) || null;
    if (/^\d+$/.test(key)) return S.levels.find(l => l.id === 'k' + key) || real()[Number(key) - 1] || null;
    return S.levels.find(l => norm(l.title) === key || norm(disp(l).title) === key) || null;
  }

  // Claude 認領這句話：非空就顯示它濃縮過的版本；空字串表示只是閒聊，丟掉
  function applySaid(x) {
    if (x === undefined || x === null) return;
    const s = String(x).trim();
    if (s) S.userSaid = short(s, 60);
    S.pendingSaid = null;
  }
  function describe(d) {
    applySaid(d.said);
    if (d.world) S.world = short(d.world, 12);
    if (d.goal) S.goal = short(d.goal, 40);
    if (d.finalGoal) S.finalGoal = short(d.finalGoal, 12);
    (Array.isArray(d.levels) ? d.levels : []).forEach(x => {
      const key = norm(x.task);
      if (!key && S.levels.length) return;
      const steps = Array.isArray(x.steps) ? x.steps.map(t => short(t, 24)).filter(Boolean).slice(0, 8) : undefined;
      const lv = resolve(x.task);
      // 還沒看到這個項目（工具比清單早到）：先用它給的編號或原文記著
      const at = lv ? (lv.id.startsWith('k') || lv.id.startsWith('solo') ? lv.id : norm(lv.title)) : (/^\d+$/.test(key) ? 'k' + key : key);
      const old = S.labels.get(at) || {};
      S.labels.set(at, { title: (x.title && short(splitUser(x.title).title, 16)) || old.title, plain: x.plain || old.plain, tech: x.tech || old.tech, steps: steps && steps.length ? steps : old.steps });
    });
    say();
    return true;
  }

  // quest_progress：這個任務的小步驟做完了幾步
  function progress(d) {
    const lv = resolve(d.task);
    if (!lv) return false;
    const done = Math.max(0, Math.floor(Number(d.done) || 0));
    const total = Math.max(0, Math.floor(Number(d.total) || 0));
    const before = S.prog.get(lv.id) || { done: 0, total: 0 };
    S.prog.set(lv.id, { done, total: total || before.total });
    // 進到下一步：這一步裡的估算歸零重來
    if (done !== before.done && lv.id === cupId()) { S.tickId = lv.id; S.ticks = 0; }
    say();
    return true;
  }

  // 記下動過的檔案，歸在目前進行的關卡；沒有清單就歸在單一任務
  function recordTouched(tool, input) {
    const t = touchedOf(tool, input);
    if (!t) return false;
    const key = (S.levels.length ? cupId() : 'solo') || '_';
    const list = S.touched.get(key) || [];
    if (list.some(x => x.name === t.name)) return false;
    list.push(t); S.touched.set(key, list);
    return true;
  }

  function handle(e) {
    if (e.cwd && !S.project) S.project = path.basename(e.cwd);
    const tool = e.tool_name, input = e.tool_input || {};
    if (e.spec_ambiguous !== undefined) S.specAmbiguous = S.bound ? 0 : Number(e.spec_ambiguous) || 0;   // 有好幾個進行中的變更、還不確定是哪一個
    const planTool = isPlanTool(tool);   // Claude 桌面版的清單工具（mcp__ccd_turn__update_plan）
    const isTodoTool = tool === 'TodoWrite' || tool === 'TaskCreate' || tool === 'TaskUpdate' || planTool;
    if ((S.specBound || S.bound === 'quest') && isTodoTool) return false;   // 這個對話以規格任務檔（或 quest_plan）為準
    const spec = e.spec_tasks && S.prompted && e.hook_event_name !== 'UserPromptSubmit' && e.hook_event_name !== 'Notification' ? onSpecTasks(e.spec_tasks) : false;
    switch (e.hook_event_name) {
      case 'SessionStart': return true;
      case 'UserPromptSubmit': onPrompt(e.prompt || ''); if (e.spec_tasks) onSpecTasks(e.spec_tasks); return true;
      case 'PreToolUse': {
        // 工具要開始跑：只更新「現在在做什麼」。清單類工具（TodoWrite、Task*）等 PostToolUse 才處理，不然會重複建關卡
        const a = S.prompted ? activityOf(tool, input) : null;   // 還沒下過指令時不顯示動作
        if (!a || (S.activity && S.activity.text === a.text)) return spec;
        S.activity = a;
        return true;
      }
      case 'PostToolUse': {
        if (tool === 'ExitPlanMode') {   // 計畫模式的計畫被核准
          const md = e.plan_md || input.plan;
          const ok = md && S.prompted ? onPlanMd(String(md)) : false;
          return clearWait() || ok;
        }
        if (isTodoTool) {
          if (planTool && !planItems(input)) return false;   // 讀不出清單就當沒這回事，不要清掉計畫骨架
          if (S.bound === 'plan') resetFromPlan();   // 真正的待辦清單來了，換掉計畫骨架
          if (!S.bound) S.bound = 'todo';
          const was = cupId();
          if (tool === 'TodoWrite') onTodos(input.todos);
          else if (planTool) onTodos(planItems(input));
          else if (tool === 'TaskCreate') onTaskCreate(input, e.tool_response);
          else onTaskUpdate(input);
          if (cupId() !== was) S.activity = null;   // 換到另一關了，上一關的動作不要帶過來
          return true;
        }
        const a = S.prompted ? activityOf(tool, input) : null, before = S.activity && S.activity.text;
        const rec = S.prompted && recordTouched(tool, input);
        if (a) S.activity = pastOf(a);   // 清單類工具回傳 null，維持上一個動作
        const cleared = clearWait();
        return tick() || cleared || rec || spec || (!!a && before !== S.activity.text);
      }
      case 'PostToolUseFailure': {
        // 工具失敗時 Claude Code 只發這個、不發 PostToolUse。沒處理的話，按了同意但工具失敗，橘色會一直卡著
        if (isTodoTool || !S.prompted) return false;
        const before = S.activity && S.activity.text;
        const cleared = clearWait();
        { const k = e.is_interrupt ? 'act.interrupted' : 'act.failed'; S.activity = { text: tr(k), k, done: true }; }
        return cleared || before !== S.activity.text;
      }
      case 'Notification': onNotification(e); return true;
      case 'Stop': onStop(e); return true;
      default: return false;
    }
  }

  function build() {
    const levels = S.levels.length ? S.levels.map(({ keepReason, ...l }) => disp(l)) : [disp({
      id: 'solo' + S.round, title: S.prompted ? tr('level.solo') : tr('level.start'), status: S.solo,
      plain: S.prompted ? (S.specAmbiguous ? tr('solo.ambiguous', { n: S.specAmbiguous }) : tr('solo.plain')) : tr('solo.plain0'),
      tech: S.chat ? tr('tech.chat0') : tr('tech.code0'),
      ...(S.solo === 'wait' ? { reason: tr('reason.wait') } : {})
    })];
    const complete = S.levels.length ? allDone() : S.solo === 'done';
    // 沒有白話說明時，才用 Claude 收尾的那句話當說明；有的話保留白話，總結只放在泡泡
    if (complete && S.summary && !S.levels.length && !S.labels.has('solo' + S.round)) levels[0].plain = S.summary;
    // 這次動過的檔案：掛在對應的關卡上；沒有對應關卡的掛在第一個還沒開始的關卡，再沒有就掛最後一關
    const act = levels.filter(l => l.status !== 'cancel');
    for (const [key, list] of S.touched) {
      const target = key === 'solo' ? levels[0] : (levels.find(l => l.id === key) || act.find(l => l.status === 'todo') || act[act.length - 1]);
      if (target && list.length) target.touched = [...(target.touched || []), ...list.map(x => ({ ...x }))];
    }
    // 要使用者動手的關：沒有權限提示在等時，用它當「在等你」的內容
    const userWait = !S.waitingFor ? levels.find(l => l.user && l.status === 'wait') : null;
    const waitingFor = S.waitingFor || (userWait ? tr('wait.user', { title: userWait.title }) : null);
    const waiting = !!waitingFor;
    const cur = working(), curName = cur && disp(cur).title;
    const now = S.activity ? tr(S.activity.done ? 'now.done' : 'now.doing', { text: S.activity.text }) : '';
    const label = curName || (!S.levels.length && S.prompted && S.labels.has('solo' + S.round) ? levels[0].title : '');
    const aiSays = now && !waiting
      ? (label ? tr('says.inLevel', { label, now }) : now)
      : S.aiSays;
    const p = {
      round: S.round, world: dflt(S.world, 'world.idle'), goal: dflt(S.goal, 'goal.idle'), pastWorlds: S.pastWorlds, finalGoal: dflt(S.finalGoal, 'final.default'),
      source: S.chat ? 'chat' : 'code',
      userSaid: S.userSaid || tr('said.none'), aiSays: dflt(aiSays, 'says.idle'), activity: waiting || !S.activity ? null : (S.activity.done ? { text: S.activity.text, done: true } : { text: S.activity.text }),
      summary: complete ? S.summary : '', levels,
      waitingFor, waitSince: S.waitingFor ? S.waitSince : null, waitKind: S.waitingFor ? 'approval' : userWait ? 'user' : null, choice: null, toast: S.toast, project: S.project, cup: cupFill()
    };
    return p;
  }
  // plan() 會把通知「用掉」，只給畫面顯示的那個對話用；peek() 只看不動，給清單和提醒用
  function plan() { const p = build(); S.toast = null; return p; }
  const peek = () => build();
  // ---------- Cowork／聊天：Claude 自己回報整份計畫 ----------
  const STEP_STATUS = { pending: 'pending', todo: 'pending', in_progress: 'in_progress', doing: 'in_progress', completed: 'completed', done: 'completed', deleted: 'deleted' };
  // 規格工具的任務檔（tasks.md）：分組是一關、勾選項是小步驟。綁定後以它為準，忽略 TodoWrite
  function onSpecTasks(d) {
    const groups = (d && Array.isArray(d.groups) ? d.groups : []).filter(g => g && g.items && g.items.length);
    if (!groups.length) return false;
    const flat = groups.length === 1 && !groups[0].title;
    const seen = new Set();
    const uniq = t => { let x = t, k = 2; while (seen.has(x)) x = `${t} (${k++})`; seen.add(x); return x; };
    const units = flat ? groups[0].items.map(i => ({ title: uniq(short(i.text, 24)), items: null, done: i.done }))
      : groups.map((g, i) => ({ title: uniq(short(g.title || tr('step.item', { n: i + 1 }), 24)), items: g.items, done: g.items.every(x => x.done) }));
    const first = units.findIndex(u => !u.done);
    const todos = units.map((u, i) => ({ content: u.title, status: u.done ? 'completed' : i === first ? 'in_progress' : 'pending' }));
    if (S.bound === 'plan') resetFromPlan();
    const wasBound = S.specBound;
    S.specBound = true; S.bound = 'spec'; S.specAmbiguous = 0;
    onTodos(todos, true);
    if (d.name && !wasBound) S.world = short(d.name, 12);   // 第一次綁定：世界名稱用任務資料夾名稱
    if (!flat) units.forEach(u => {
      const lv = S.levels.find(l => l.title === u.title);
      if (!lv) return;
      S.labels.set(norm(u.title), { title: u.title, tech: tr('tech.spec', { title: u.title }), steps: u.items.map(x => short(x.text, 24)) });
      S.prog.set(lv.id, { done: u.items.filter(x => x.done).length, total: u.items.length });
    });
    return true;
  }
  // 計畫模式核准的計畫：暫時的路線圖（骨架）。之後有真正的待辦清單、quest_plan 或規格任務檔，就整個換掉
  function resetFromPlan() { S.levels = []; S.labels.clear(); S.prog.clear(); S.specBound = false; S.bound = null; }
  function onPlanMd(md) {
    if (S.bound === 'todo' || S.bound === 'spec' || S.bound === 'quest') return false;
    const parsed = parsePlan(md);
    if (!parsed.levels.length) return false;
    const levels = parsed.levels.slice();
    if (parsed.verify) levels.push({ title: tr('plan.verify'), steps: [] });
    S.bound = 'plan';
    onTodos(levels.map((l, i) => ({ content: short(l.title, 24), status: i === 0 ? 'in_progress' : 'pending' })), true);
    levels.forEach(l => {
      const lv = S.levels.find(x => x.title === short(l.title, 24));
      if (!lv || !l.steps.length) return;
      S.labels.set(norm(lv.title), { title: lv.title, steps: l.steps.map(x => short(x, 24)) });
      S.prog.set(lv.id, { done: 0, total: l.steps.length });
    });
    if (parsed.title) { S.world = short(parsed.title, 12); S.goal = short(parsed.title, 40); }
    return true;
  }
  function startChat(goal) {
    S.chat = true;
    if (!S.prompted) { S.prompted = true; if (S.solo === 'todo') S.solo = 'doing'; }
    if (goal) {
      S.userSaid = short(goal, 60); S.goal = short(goal, 36);
      if (all('world.idle').includes(S.world)) S.world = short(goal, 9);
    }
  }
  // 每次都收到整份清單，沿用 TodoWrite 的比對邏輯：新增、拆除、回頭修、完成判定都不用另外寫
  // asCode：Claude Code 的對話也可以用 quest_plan（例如它沒有待辦清單工具時）。但同一輪只認一個來源：已經用待辦清單或規格任務檔，就不收
  function applyPlan(d, asCode) {
    applySaid(d.said);
    if (asCode) {
      if (S.bound === 'todo' || S.bound === 'spec') return false;
      if (S.bound === 'plan') resetFromPlan();
      S.bound = 'quest';
      if (!S.prompted) { S.prompted = true; if (S.solo === 'todo') S.solo = 'doing'; }
      if (d.goal) S.goal = short(d.goal, 36);
    } else startChat(d.goal);
    const steps = Array.isArray(d.steps) ? d.steps : [];
    const todos = steps.filter(x => x && x.title).map(x => { const sp = splitUser(x.title); return { content: short(sp.title, 24), user: sp.user, status: STEP_STATUS[x.status] || 'pending', description: x.plain }; });
    if (todos.length) onTodos(todos); else clearWait();
    if (d.world) S.world = short(d.world, 12);
    if (d.waiting_for) setWait(short(d.waiting_for, 120));
    if (d.summary) S.summary = short(d.summary, 60);
    if (S.levels.length && allDone()) S.aiSays = S.summary ? tr('says.taskDone', { summary: S.summary }) : tr('says.taskDone0');
    return true;
  }
  return { handle, plan, peek, describe, progress, startChat, applyPlan, isFresh: () => !S.prompted && !S.levels.length && !S.waitingFor };
}

// ---------- 多個 Claude Code 視窗 ----------
const STALE_MS = 6 * 3600e3;   // 這麼久沒動靜的對話從清單移除
// 比對資料夾：統一斜線、去掉結尾斜線；Windows 路徑不分大小寫
const dirKey = p => { p = String(p || '').replace(/\\/g, '/').replace(/\/+$/, ''); return /^[a-z]:/i.test(p) ? p.toLowerCase() : p; };

// 每個對話各記一份進度。畫面顯示「使用者選的那個」，沒選過就跟著最近有動靜的。
function createHub() {
  const entries = new Map();   // session_id → { id, s, dir, last, seq }
  const ignored = new Set();   // 排程任務的對話編號：地圖完全不理它們（使用者不想在地圖上看到排程任務）
  let ignoredTotal = 0;
  let seq = 0, lastActive = null, selected = null;
  const idle = createSession();
  const ordered = () => [...entries.values()].sort((a, b) => a.seq - b.seq);

  function drop(id) {
    entries.delete(id);
    if (selected === id) selected = null;
    if (lastActive === id) {
      const next = [...entries.values()].sort((a, b) => b.last - a.last)[0];
      lastActive = next ? next.id : null;
    }
  }
  const make = (id, now) => { const en = { id, s: createSession(), dir: '', last: now, seq: ++seq }; entries.set(id, en); return en; };
  // 沒有專案資料夾的 MCP 呼叫（Cowork、聊天）：歸到最近的聊天任務。絕對不能貼到 Claude Code 的對話上
  function chatEntry(now) {
    let en = [...entries.values()].filter(e => e.chat).sort((a, b) => b.last - a.last)[0];
    if (!en) { en = make('chat:main', now); en.chat = true; en.s.startChat(''); }
    return en;
  }
  // 還沒說過話、也沒有任何動靜的對話（剛開、接續舊對話前的空殼）不列出來、不當主角，等它第一次動作才出現
  const active = () => ordered().filter(x => !x.s.isFresh());
  const shown = () => entries.get(selected) || (entries.has(lastActive) && !entries.get(lastActive).s.isFresh() ? entries.get(lastActive) : null)
    || active().sort((a, b) => b.last - a.last)[0] || null;

  // 顯示名稱：資料夾名稱，重複的加編號（club-signup、club-signup #2）
  function names() {
    const used = new Map(), out = new Map();
    for (const en of active()) {
      const base = en.chat ? (en.title ? `Cowork・${short(en.title, 10)}` : 'Cowork')
        : /scratch-workspaces[\\/]/.test(en.dir) ? tr('name.scratch')   // 桌面版沒選資料夾時建的暫存資料夾，名稱看不懂
        : (baseName(en.dir) || tr('name.chat'));
      const n = (used.get(base) || 0) + 1;
      used.set(base, n);
      out.set(en.id, n > 1 ? `${base} #${n}` : base);
    }
    return out;
  }

  // MCP 工具沒有對話編號，用專案資料夾對起來；同資料夾有好幾個就取最近有動靜的；對不到就用目前顯示的
  function pick(d) {
    const key = dirKey(d && (d.project_dir || d.cwd));
    if (key) {
      const same = ordered().filter(en => dirKey(en.dir) === key).sort((a, b) => b.last - a.last);
      if (same.length) return same[0];
    }
    return shown();
  }

  return {
    handle(e, now = Date.now()) {
      const id = e.session_id || 'default';
      if (ignored.has(id)) return false;   // 排程任務之後的所有事件（工具、權限提示、結束）都不處理
      if (e.hook_event_name === 'UserPromptSubmit' && /^\s*<scheduled-task\b/.test(String(e.prompt || '')) && !process.env.QUEST_PET_SHOW_SCHEDULED) {
        if (ignored.size >= 500) ignored.delete(ignored.values().next().value);
        ignored.add(id); ignoredTotal++;
        const had = entries.has(id);
        if (had) drop(id);   // 先前因為 SessionStart 建了空的對話，現在移除
        return had;
      }
      if (e.hook_event_name === 'SessionEnd') {
        if (!entries.has(id)) return false;
        drop(id);
        return true;
      }
      for (const en of ordered()) if (now - en.last > STALE_MS && en.id !== id) drop(en.id);
      let en = entries.get(id), isNew = false;
      if (!en) { en = make(id, now); isNew = true; }
      const dir = e.project_dir || (en.dir ? '' : e.cwd);
      if (dir) en.dir = dir;
      // 新對話開始時，同資料夾、從沒說過話的舊對話多半是換了編號卻沒送結束事件（接續舊對話等），直接清掉，免得清單多一列
      if (isNew && en.dir) {
        const key = dirKey(en.dir);
        for (const x of ordered()) if (x !== en && !x.chat && dirKey(x.dir) === key && x.s.isFresh()) drop(x.id);
      }
      const changed = en.s.handle(e);
      if (changed) { en.last = now; lastActive = id; }
      return changed || isNew;
    },
    describe(d, now = Date.now()) {
      if (d && d.chat) { const en = chatEntry(now); const ok = en.s.describe(d); en.last = now; lastActive = en.id; return ok; }
      const en = pick(d); return en ? en.s.describe(d) : false;
    },
    progress(d, now = Date.now()) {
      if (d && d.chat) { const en = chatEntry(now); const ok = en.s.progress(d); en.last = now; lastActive = en.id; return ok; }
      const en = pick(d); return en ? en.s.progress(d) : false;
    },
    // Cowork／聊天用 quest_plan 回報整份計畫。Claude Code 裡的狀態由 hooks 同步，不收這個，免得重複建關卡
    chatPlan(d, now = Date.now()) {
      if (d && !d.chat) {   // Claude Code 的對話：沒有待辦清單工具時，Claude 用 quest_plan 回報整份計畫
        const en = pick(d);
        if (!en || en.chat || !en.s.applyPlan(d, true)) return false;
        en.last = now; lastActive = en.id;
        return true;
      }
      if (!d || !d.chat) return false;
      for (const x of ordered()) if (now - x.last > STALE_MS) drop(x.id);
      const id = 'chat:' + String(d.task_id || 'main').slice(0, 40);
      let en = entries.get(id);
      const ph = entries.get('chat:main');
      if (!en && ph && ph.chat && !ph.planned) { entries.delete('chat:main'); ph.id = id; entries.set(id, ph); en = ph; }   // 先前只補過白話的空任務，接手過來
      if (!en) { en = make(id, now); en.chat = true; }
      en.planned = true;
      if (d.goal) en.title = String(d.goal);
      const ok = en.s.applyPlan(d);
      en.last = now; lastActive = id;
      return ok;
    },
    // 使用者在清單點選；之後畫面固定顯示它，直到它結束
    // 診斷用：地圖目前認得哪些對話（不含指令、檔案或你說的話）。peek 不會用掉通知
    ignoredCount: () => ignoredTotal,
    list() {
      const nm = names();
      return ordered().map(x => { const s = summarize(x.s.peek()); return { name: nm.get(x.id) || '(' + (baseName(x.dir) || '?') + ')', ...(x.s.isFresh() ? { fresh: true } : {}), done: s.done, total: s.total, waiting: s.waiting, chat: !!x.chat, lastAt: new Date(x.last).toISOString() }; });
    },
    select(id) {
      if (id === null) { selected = null; return true; }
      const en = entries.get(id);
      if (!en) return false;
      selected = id;
      en.s.plan();   // 丟掉它還沒顯示過的舊通知
      return true;
    },
    plan() {
      const en = shown(), nm = names();
      const p = (en ? en.s : idle).plan();
      if (en) p.project = nm.get(en.id);
      p.sessions = active().map(x => ({ id: x.id, name: nm.get(x.id), ...summarize(x.s.peek()) }));
      p.selected = en ? en.id : null;
      p.pinned = !!(selected && entries.has(selected));
      return p;
    }
  };
}

// 邊緣水位和小把手要用的摘要：進度、是不是在等你（任何一個對話在等都算）、水位
function summarize(plan) {
  const act = plan.levels.filter(l => l.status !== 'cancel');
  const done = act.filter(l => l.status === 'done').length;
  let waiting = act.some(l => l.status === 'wait');
  const mood = waiting ? 'wait'
    : act.length && done === act.length ? 'happy'
    : act.some(l => l.status === 'doing' || l.status === 'adjust') ? 'work' : 'sleep';
  const cup = Number.isFinite(plan.cup) ? plan.cup : (act.length && done === act.length ? 1 : 0);
  // 水位 = 整個世界的進度：已通關的關數，加上目前這一關的進度（cup），除以總關數。全部完成才滿，進行中最多 97%
  const total = act.length, complete = total > 0 && done === total;
  const fill = complete ? 1 : total ? Math.min(0.97, (done + Math.min(Math.max(cup, 0), 0.96)) / total) : 0;
  const list = plan.sessions || [];
  const me = list.find(x => x.id === plan.selected);
  const other = list.find(x => x.waiting && x.id !== plan.selected);
  let waitingFor = plan.waitingFor || null, waitingName = null;
  if (waiting) {
    if (list.length > 1 && me) { waitingName = me.name; if (waitingFor) waitingFor = `${me.name}：${waitingFor}`; }
  } else if (other) {
    waiting = true; waitingName = other.name;
    waitingFor = `${other.name}：${other.waitingFor || tr('wait.default')}`;
  }
  return { done, total: act.length, waiting, waitingFor, waitingName, mood, cup, fill, others: Math.max(list.length - 1, 0) };
}

module.exports = { stripPrompt, setLang: require('./i18n').setLang, createHub, createSession, summarize, activityOf, summaryOf, cleanPrompt };
