# 拼座 PinZo

高鐵分段購票的座位搭配與估價。非官方網站，不代訂、不收款。

- 台灣時間 05:37–23:37 每小時自動檢查一次。備援票況：當天約每 3 小時更新，其他日期每天更新一次。
- 用戶查詢時，網頁會透過 Google Apps Script（`config.json` 的 `relay`）取得最新票況，連不上就用備援票況。
- 票價寫在 `template.html`，每週自動和 TDX 核對一次。不一樣時 GitHub 會寄信通知，需要手動修改。
- 改聯絡信箱或可查天數：編輯 `config.json`。
- TDX 點數：`config.json` 的 `points` 是定時更新每月可用的點數（免費 3 點扣掉中間人的 0.9 點）。估算用到八成時，Google 監控會寄信。升級方案後要一起調高這裡和中間人的上限。
- 分享到 LINE 等軟體時的預覽圖是 `share.png`（1200×630）。
- 發公告：編輯 `announcements.json`。
- 手動更新：Actions → 更新拼座資料 → Run workflow。
- 每次更新前會先檢查排座位算得對不對（`plan-check.mjs`）；網站檔案改過時，還會檢查版面和功能（`check.mjs`）。沒通過就不更新網站，GitHub 會寄信通知。
- 如果是刻意修改排序規則，`plan-check.mjs` 裡的規則和答案也要一起改。
- TDX 密碼只放在 Settings → Secrets and variables → Actions，不要寫進任何檔案。

資料來源：交通部運輸資料流通服務平臺（TDX），依政府資料開放授權條款第 1 版利用。
