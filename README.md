# 拚座 PinZo

高鐵分段購票的座位搭配與估價。非官方網站，不代訂、不收款。

- 網站每小時（台灣時間 05:23–23:23）自動向交通部 TDX 取得資料。
- 改聯絡信箱或可查天數：編輯 `config.json`。
- 發公告：編輯 `announcements.json`。
- 手動更新：Actions → 更新拚座資料 → Run workflow。
- TDX 密碼只放在 Settings → Secrets and variables → Actions，不要寫進任何檔案。

資料來源：交通部運輸資料流通服務平臺（TDX），依政府資料開放授權條款第 1 版利用。
