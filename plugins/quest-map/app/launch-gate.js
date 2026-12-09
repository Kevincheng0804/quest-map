'use strict';
// 要不要因為這一句話自動打開地圖：排程任務、只有系統訊息（背景通知等）、空的都不開。
// 地圖改成「使用者真的送出第一句話」才自動打開；只是切到某個專案、還沒打字，不會跳出來。
const { stripPrompt } = require('./state');
function autoLaunchAllowed(payload) {
  if (!payload || payload.hook_event_name !== 'UserPromptSubmit') return false;
  const prompt = String(payload.prompt || '');
  if (/^\s*<scheduled-task\b/.test(prompt) && !process.env.QUEST_PET_SHOW_SCHEDULED) return false;
  return !!stripPrompt(prompt);
}
module.exports = { autoLaunchAllowed };
