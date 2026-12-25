# Google Apps Script 後端部署步驟

1. 開啟試算表 `PM多專案工時統計_資料庫_v1`：
   https://docs.google.com/spreadsheets/d/1NhsArXirkVtEaNFWJ7lrLQLgY181fCLNKXv29-rUT38/edit
2. 點選上方選單：**擴充功能 → Apps Script**。
3. 將 `gas/Code.gs` 完整程式碼貼入預設的 `程式碼.gs`（覆蓋原內容）並按下 **Ctrl+S** 儲存。
4. 點選右上角：**部署 → 新增部署作業**。
5. 類型選擇 **網頁應用程式（Web app）**：
   - **說明**：`PM工時統計 API v1`
   - **執行身分**：**我（peterwcg@gmail.com）**
   - **誰可以存取**：**任何人（知道連結的使用者）**
6. 點選 **部署**，首次部署完成授權後，複製產生的 **網頁應用程式 URL**（格式為 `https://script.google.com/macros/s/.../exec`）。
7. 開啟 PWA 右上角「⚙️ 連線設定」，貼上該 GAS Web App URL 並關閉「Mock 測試模式」，點擊「立即同步」即可正式啟用！

## 資安與避坑說明
- 前端 `POST` 一律使用 `Content-Type: text/plain;charset=utf-8`，完全避開瀏覽器 CORS `OPTIONS` 預檢失敗問題。
- `Code.gs` 僅讀寫 `Raw_Time_Logs`、`Master_Projects`、`Master_Work_Items`，**絕不觸碰 `大表資料` 分頁**。
- `Client_Code`（J 欄）寫入前強制設為純文字格式 `@`，確保 `007`、`018`、`027`、`053`、`063`、`074` 前導零永不遺失。
