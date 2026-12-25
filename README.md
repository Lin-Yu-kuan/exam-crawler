# 國考刷題神器 (MOEX Exam Bank Chrome Extension)

> 專為中華民國國家考試考生打造的**考選部歷屆試題本機篩選、題型嗅探與自動歸檔 Chrome 擴充套件（Manifest V3）**。
> **完全去伺服器化**：不經過任何雲端主機中轉，直接以使用者自家網路直連考選部，將分類整理好的 PDF 靜默寫入本機硬碟！

---

## 核心特色

1. **完全免伺服器、一段式直連下載**
   - 直接透過 Chrome Extension（Manifest V3）由本機瀏覽器向考選部查詢與下載，徹底避開雲端共用 IP 遭封鎖、海外機房高延遲與伺服器容量瓶頸。
2. **本機任意資料夾靜默直寫 ＋ ZIP 打包雙模式**
   - **資料夾直寫模式（推薦）**：透過瀏覽器原生 File System Access API 授權本機任意資料夾（如 `D:\國考題庫`），批次下載全程不跳另存新檔視窗；支援增量續傳（SHA-256 核對）、**切換歸檔模式後一鍵原地搬移既有檔案並清除空資料夾**、以及官方更新比對。
   - **打包 ZIP 模式（備援）**：免授權硬碟資料夾，下載完成後於瀏覽器直接打包為單一 `國考題庫_YYYYMMDD_HHMMSS.zip` 下載。
3. **三欄多向交叉收斂 ＋ 4 大共同科目家族速查**
   - 「考試」、「類科」、「科目」三欄即時互相收斂，並內建國文、法學知識與英文、公民與英文、英文／外國文（英文）4 組家族預設，自動排除子字串偽陽性。
4. **試卷層級去重（`paper-v1`）與 PDF 首頁題型嗅探**
   - 跨類科共用之同一試卷僅發送一次網路請求並共用實體檔案，大幅節省時間與磁碟空間。
   - 於獨立 Web Worker（5 秒硬逾時保護）抽取 PDF 首頁前 300 字元判定申論／測驗／混合題型，不阻塞畫面。
5. **獨立全頁工作台 ＋ 考選部官網快捷入口**
   - 點擊瀏覽器工具列插件圖示，或在考選部「考畢試題查詢平臺」右下角點擊「國考刷題神器」快捷按鈕，即可開啟寬敞的獨立全頁工作台分頁。

---

## 安裝與使用方式（Chrome / Edge / Brave）

### 一般考生快速安裝（推薦｜免安裝 Node.js、免指令）

1. 前往 [GitHub Releases 最新發行版](https://github.com/Lin-Yu-kuan/exam-crawler/releases/latest)，下載最新的擴充套件壓縮檔（`moex-exam-bank-extension-v*.zip`）。
2. 將下載的 ZIP 檔案**解壓縮**到電腦中的任意固定資料夾（例如 `D:\國考刷題神器`，之後請勿刪除該資料夾）。
3. 開啟 Chrome 的 `chrome://extensions/`（或 Edge 的 `edge://extensions/`、Brave 的 `brave://extensions/`）。
4. 開啟右上角的 **「開發人員模式」**。
5. 點擊 **「載入未封裝項目」**，選取剛剛解壓縮出來的資料夾（內含 `manifest.json`）。
6. 點擊瀏覽器右上角工具列的 **國考刷題神器** 圖示，即可開啟全頁工作台！

### 開發者自行建置（從原始碼）

若需修改程式碼或自行編譯，需先安裝 Node.js 20+：

```powershell
npm install
npm run build
```

建置完成後，所有擴充套件檔案皆輸出至 `dist/` 目錄，再透過上述「載入未封裝項目」選取 `dist` 資料夾即可。

---

## 開發、測試與發布

```powershell
# 型別檢查
npm run typecheck

# 執行 Vitest 自動化測試（含真實考選部 HTML 與 7 份官方 PDF Fixtures 驗證）
npm test

# 生產建置（輸出至 dist/）
npm run build
```

### 自動建置與發布（GitHub Actions）

本專案已設定 [`.github/workflows/release.yml`](.github/workflows/release.yml)，於推送版本標籤（例如 `v2.0.0`，須與 `package.json` 及 `public/manifest.json` 的版號一致）或於 GitHub Actions 手動觸發時，自動執行型別檢查、單元測試、建置並將 ZIP 發布至 GitHub Releases：

```powershell
git tag v2.0.0
git push origin v2.0.0
```

---

## 授權條款

本專案採 MIT 授權條款釋出。
考選部試題與解答之著作權與公開資訊權限均屬中華民國考選部所有。
