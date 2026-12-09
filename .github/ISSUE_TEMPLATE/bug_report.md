---
name: 回報問題 / Bug report
about: 地圖沒有出現、畫面不對、進度不動
title: ''
labels: ''
assignees: ''
---

## 發生什麼事
（用一兩句話說明；可以附截圖，先遮掉不想公開的內容）

## 你期待的是
（例如：應該出現分組關卡）

## 環境
- 外掛版本（開 `http://127.0.0.1:47600/version` 看）：
- 作業系統（Windows／macOS／Linux）：
- 在哪裡用（Claude Code 命令列／Claude 桌面版 Code 分頁／Cowork／Spectra 等）：
- 這個對話是在更新外掛之後才開的嗎？

## 診斷資料（建議貼，不含你說的話、指令或檔案內容）
打開 `http://127.0.0.1:47600/stats`，貼上 `events`、`sessionList`，如果跟 Spectra 有關再加 `specBound`、`specProbe`、`hookVersions`。
貼之前請看一遍，`sessionList` 與 `specProbe` 裡有你的資料夾名稱，不想公開的請改掉。

```
（貼在這裡）
```
