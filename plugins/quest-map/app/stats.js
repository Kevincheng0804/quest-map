'use strict';
// 記下地圖程式收到了什麼，給 GET /stats 用（排查「事件有沒有送到」）。只放在記憶體裡，不寫檔、不含指令內容。
function createStats(now = Date.now, version = null) {
  const S = { since: now(), events: {}, sessions: new Set(), recent: [], lastPing: null, probes: [], hookVersions: {}, shapes: {} };
  // 清單類工具（名字有 plan／todo／task）的資料「長相」：只記欄位名稱與狀態字，不記任何內容，排查新工具格式用
  const shapeOf = input => {
    if (!input || typeof input !== 'object') return null;
    const keys = Object.keys(input).slice(0, 12);
    const arr = Object.values(input).find(v => Array.isArray(v) && v.length && typeof v[0] === 'object' && v[0]);
    const itemKeys = arr ? Object.keys(arr[0]).slice(0, 12) : [];
    const statuses = arr ? [...new Set(arr.map(x => x && x.status).filter(s => typeof s === 'string' && s.length <= 16))].slice(0, 8) : [];
    return { keys, itemKeys, statuses };
  };
  const bump = key => { S.events[key] = (S.events[key] || 0) + 1; };
  return {
    // kind：'hook' | 'describe' | 'progress'
    record(kind, data) {
      data = data || {};
      const key = kind === 'hook'
        ? `${data.hook_event_name || '?'}${data.tool_name ? ':' + data.tool_name : ''}`
        : `mcp:${kind}`;
      bump(key);
      if (data.session_id) S.sessions.add(data.session_id);
      if (kind === 'hook' && data.tool_name && /plan|todo|task/i.test(data.tool_name) && data.tool_name !== 'ExitPlanMode' && data.tool_name !== 'EnterPlanMode') {
        const sh = shapeOf(data.tool_input);
        if (sh && Object.keys(S.shapes).length < 12) S.shapes[data.tool_name] = { ...sh, count: ((S.shapes[data.tool_name] || {}).count || 0) + 1 };
      }
      if (kind === 'hook') {   // 這個事件是哪一版的 hook 送的（更新後舊的對話仍用舊 hook）；沒找到任務檔時的診斷
        const v = String(data.hook || 'old').slice(0, 20);
        S.hookVersions[v] = (S.hookVersions[v] || 0) + 1;
        if (data.spec_probe && typeof data.spec_probe === 'object') {
          const p = data.spec_probe;
          S.probes.push({ at: new Date(now()).toISOString(), hook: v, root: p.root || null, roots: p.roots, names: p.names, known: Array.isArray(p.known) ? p.known.slice(0, 12) : [], started: p.started, worktree: !!p.worktree, foundButUnreadable: !!p.foundButUnreadable });
          if (S.probes.length > 5) S.probes.shift();
        }
      }
      S.recent.push({ at: new Date(now()).toISOString(), event: key, project_dir: data.project_dir || null, cwd: data.cwd || null });
      if (S.recent.length > 8) S.recent.shift();
    },
    ping(info) {
      info = info || {};
      bump('mcp:quest_ping');
      S.lastPing = { at: new Date(now()).toISOString(), platform: info.platform || null, host: info.host || null, node: info.node || null, project_dir: info.project_dir || null, cwd: info.cwd || null };
    },
    snapshot() {
      return { version, since: new Date(S.since).toISOString(), events: { ...S.events }, sessions: S.sessions.size, lastPing: S.lastPing, recent: [...S.recent], hookVersions: { ...S.hookVersions }, specProbe: [...S.probes], toolShapes: JSON.parse(JSON.stringify(S.shapes)) };
    }
  };
}
module.exports = { createStats };
