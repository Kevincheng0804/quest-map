'use strict';
// Claude 桌面版的待辦清單不是 TodoWrite，而是 MCP 工具 mcp__ccd_turn__update_plan（每次送整份清單）。
// 格式沒有公開，所以這裡盡量寬鬆地讀：找到清單陣列、每項找出文字與狀態。
const isPlanTool = name => /(?:^|__)(?:update_plan|todo_?write|write_todos)$/i.test(String(name || '')) && String(name) !== 'TodoWrite';

const normStatus = raw => {
  const s = String(raw == null ? '' : raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (/^(in_?progress|doing|active|running|current|started)$/.test(s)) return 'in_progress';
  if (/^(completed?|done|finished|success(?:ful)?|checked|ok)$/.test(s)) return 'completed';
  if (/^(cancel(?:l?ed)?|deleted|removed|skipped|abandoned)$/.test(s)) return 'deleted';
  return 'pending';
};
const firstText = (o, keys) => { for (const k of keys) if (typeof o[k] === 'string' && o[k].trim()) return o[k].trim(); return ''; };

// 回傳 [{ content, status, description?, activeForm? }]，讀不出來回傳 null
function planItems(input) {
  if (!input || typeof input !== 'object') return null;
  let list = null;
  for (const k of ['plan', 'todos', 'steps', 'items', 'tasks', 'checklist']) if (Array.isArray(input[k])) { list = input[k]; break; }
  if (!list) list = Object.values(input).find(v => Array.isArray(v) && v.length && v.every(x => typeof x === 'string' || (x && typeof x === 'object'))) || null;
  if (!list) return null;
  const out = list.map(x => {
    if (typeof x === 'string') return { content: x.trim(), status: 'pending' };
    if (!x || typeof x !== 'object') return null;
    const content = firstText(x, ['step', 'content', 'title', 'text', 'name', 'subject', 'task', 'label', 'description']);
    const status = normStatus(x.status != null ? x.status : (x.state != null ? x.state : (x.completed || x.done || x.checked ? 'completed' : '')));
    return { content, status, description: firstText(x, ['description', 'details', 'detail']) || undefined, activeForm: firstText(x, ['activeForm', 'active_form']) || undefined };
  }).filter(x => x && x.content);
  return out.length ? out : null;
}
module.exports = { isPlanTool, planItems, normStatus };
