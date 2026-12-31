/**
 * PM 多專案工時統計 PWA — Google Apps Script 後端 API (Code.gs)
 * 對應試算表：PM多專案工時統計_資料庫_v1
 * Spreadsheet ID：1NhsArXirkVtEaNFWJ7lrLQLgY181fCLNKXv29-rUT38
 *
 * 資安與架構規範：
 * 1. 絕對不寫入、不覆寫「大表資料」分頁（由試算表公式自動連動）。
 * 2. CORS 避坑：前端 POST 一律使用 Content-Type: text/plain;charset=utf-8，本腳本以 JSON.parse(e.postData.contents) 解析。
 * 3. 冪等性防呆：寫入 Raw_Time_Logs 前先檢查 A 欄 Log_ID，重複則直接回傳 { ok: true, duplicate: true }。
 * 4. 前導零保護：Master_Projects 讀取使用 getDisplayValues()；寫入 Raw_Time_Logs J 欄（Client_Code）強制純文字格式（'@'）並保留前導零（如 007, 018, 027）。
 */

const SPREADSHEET_ID = "1NhsArXirkVtEaNFWJ7lrLQLgY181fCLNKXv29-rUT38";
const SHEET_RAW_LOGS = "Raw_Time_Logs";
const SHEET_PROJECTS = "Master_Projects";
const SHEET_WORK_ITEMS = "Master_Work_Items";
const DEFAULT_STAFF_NAME = "愷蓁";
const TZ = "Asia/Taipei";

function getDbSpreadsheet_() {
  try {
    const active = SpreadsheetApp.getActiveSpreadsheet();
    if (active && active.getId() === SPREADSHEET_ID) return active;
  } catch (err) {
    // 獨立部署情境改用 openById
  }
  return SpreadsheetApp.openById(SPREADSHEET_ID);
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function parseBool_(val) {
  if (typeof val === "boolean") return val;
  const s = String(val || "").trim().toUpperCase();
  return s === "TRUE" || s === "1" || s === "YES" || s === "Y";
}

function formatYmd_(dateObj) {
  return Utilities.formatDate(dateObj, TZ, "yyyy-MM-dd");
}

function formatServerTime_(dateObj) {
  return Utilities.formatDate(dateObj, TZ, "yyyy-MM-dd HH:mm:ss");
}

/**
 * 處理 GET 請求
 * 支援：?action=bootstrap&date=YYYY-MM-DD
 */
function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    const action = String(params.action || "bootstrap").trim();
    if (action === "ping") {
      return jsonOut_({ ok: true, serverTime: formatServerTime_(new Date()) });
    }
    if (action === "bootstrap") {
      const reqDate = String(params.date || "").trim();
      const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(reqDate) ? reqDate : formatYmd_(new Date());
      return jsonOut_(handleBootstrap_(targetDate));
    }
    return jsonOut_({ ok: false, error: "不支援的 GET action：" + action });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

/**
 * 處理 POST 請求（前端 Content-Type 固定 text/plain;charset=utf-8，避免 OPTIONS preflight）
 * 支援：action = "append_log"
 */
function doPost(e) {
  try {
    const rawBody = e && e.postData && e.postData.contents ? e.postData.contents : "";
    if (!rawBody) {
      return jsonOut_({ ok: false, error: "空的請求內容" });
    }
    const body = JSON.parse(rawBody);
    const action = String(body.action || "").trim();

    if (action === "append_log") {
      return jsonOut_(handleAppendLog_(body.payload || {}));
    }
    if (action === "update_log") {
      return jsonOut_(handleUpdateLog_(body.payload || {}));
    }
    if (action === "delete_log") {
      return jsonOut_(handleDeleteLog_(body.payload || {}));
    }
    return jsonOut_({ ok: false, error: "不支援的 POST action：" + action });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

/**
 * GET ?action=bootstrap&date=YYYY-MM-DD
 */
function handleBootstrap_(targetDate) {
  const ss = getDbSpreadsheet_();
  const now = new Date();
  const cutoffMs = now.getTime() - 30 * 24 * 60 * 60 * 1000;

  // 1. 讀取近 30 天 Raw_Time_Logs，統計專案與工作項目頻率、當日紀錄與各專案最近 5 筆不重複說明
  const logSheet = ss.getSheetByName(SHEET_RAW_LOGS);
  const projectUsage30d = {};
  const workItemUsage30d = {};
  const workItemLastUsed = {}; // { workItemName: "YYYY-MM-DD HH:mm" }
  const projectWorkItemUsage30d = {}; // { clientCategory||clientCode: { workItemName: count } }
  const todayLogs = [];
  const recentDescMap = {}; // { clientCode: [desc1..5] }
  const comboMap = {}; // { comboKey: { count, lastUsedAt, ... } }
  let topCombos = [];

  if (logSheet && logSheet.getLastRow() > 1) {
    const numRows = logSheet.getLastRow() - 1;
    const logVals = logSheet.getRange(2, 1, numRows, 18).getDisplayValues();

    // 由舊到新掃描，最後反轉確保最新優先
    for (let i = 0; i < logVals.length; i++) {
      const r = logVals[i];
      const logId = String(r[0] || "").trim();
      if (!logId) continue;
      const workDate = String(r[1] || "").trim().replace(/\//g, "-");
      const clientCategory = String(r[8] || "").trim();
      const clientCode = String(r[9] || "").trim();
      const projStatKey = clientCategory + "||" + clientCode;
      const workItemName = String(r[11] || "").trim();
      const workDesc = String(r[12] || "").trim();

      // 檢查是否在近 30 天內
      let in30d = false;
      if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(workDate)) {
        const parts = workDate.split("-");
        const normYmd = parts[0] + "-" + parts[1].padStart(2, "0") + "-" + parts[2].padStart(2, "0");
        const dtMs = Date.parse(normYmd + "T00:00:00+08:00");
        if (!isNaN(dtMs) && dtMs >= cutoffMs) {
          in30d = true;
        }
        if (normYmd === targetDate) {
          todayLogs.push({
            logId: logId,
            workDate: normYmd,
            execMonth: String(r[2] || "").trim(),
            startTime: String(r[3] || "").trim(),
            endTime: String(r[4] || "").trim(),
            durationMins: Number(r[5]) || 0,
            durationHours: Number(r[6]) || 0,
            workType: String(r[7] || "").trim(),
            clientCategory: String(r[8] || "").trim(),
            clientCode: clientCode,
            clientNameManual: String(r[10] || "").trim(),
            workItemName: workItemName,
            workDescription: workDesc,
            staffName: String(r[13] || "").trim() || DEFAULT_STAFF_NAME,
            recordMode: String(r[14] || "").trim(),
            isInterruption: parseBool_(r[15]),
            wipStatus: String(r[16] || "").trim(),
            extraNote: String(r[17] || "").trim(),
            syncStatus: "synced"
          });
        }
      }

      // 記錄每個工作項目「最後使用時間」（涵蓋所有歷史紀錄，作為次數同分或無次數時的排序依據）
      if (workItemName && /^\d{4}-\d{1,2}-\d{1,2}$/.test(workDate)) {
        const dp = workDate.split("-");
        const ymdKey = dp[0] + "-" + dp[1].padStart(2, "0") + "-" + dp[2].padStart(2, "0");
        const tmRaw = String(r[4] || r[3] || "00:00").trim().slice(0, 5);
        const tsKey = ymdKey + " " + (/^\d{2}:\d{2}$/.test(tmRaw) ? tmRaw : "00:00");
        if (!workItemLastUsed[workItemName] || tsKey > workItemLastUsed[workItemName]) {
          workItemLastUsed[workItemName] = tsKey;
        }
      }

      // 累計全歷史「完整設定組合」頻率，供前端左下方 Top 10 一鍵直開計時
      if ((clientCode || clientCategory) && workItemName) {
        const manualNmRow = String(r[10] || "").trim();
        const comboKey = [clientCategory, clientCode, manualNmRow, workItemName].join("||");
        let tsKeyCombo = "";
        if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(workDate)) {
          const dp2 = workDate.split("-");
          const ymd2 = dp2[0] + "-" + dp2[1].padStart(2, "0") + "-" + dp2[2].padStart(2, "0");
          const tm2 = String(r[4] || r[3] || "00:00").trim().slice(0, 5);
          tsKeyCombo = ymd2 + " " + (/^\d{2}:\d{2}$/.test(tm2) ? tm2 : "00:00");
        }
        if (!comboMap[comboKey]) {
          comboMap[comboKey] = {
            clientCategory: clientCategory,
            clientCode: clientCode,
            clientNameManual: manualNmRow,
            workType: String(r[7] || "").trim() || "外部專案",
            workItemName: workItemName,
            workDescription: workDesc && workDesc !== workItemName ? workDesc : "",
            count: 0,
            lastUsedAt: tsKeyCombo
          };
        }
        comboMap[comboKey].count += 1;
        if (!tsKeyCombo || tsKeyCombo >= comboMap[comboKey].lastUsedAt) {
          comboMap[comboKey].lastUsedAt = tsKeyCombo;
          if (workDesc && workDesc !== workItemName) {
            comboMap[comboKey].workDescription = workDesc;
          }
        }
      }

      if (in30d) {
        if (clientCode) {
          projectUsage30d[projStatKey] = (projectUsage30d[projStatKey] || 0) + 1;
          if (workItemName) {
            if (!projectWorkItemUsage30d[projStatKey]) projectWorkItemUsage30d[projStatKey] = {};
            projectWorkItemUsage30d[projStatKey][workItemName] =
              (projectWorkItemUsage30d[projStatKey][workItemName] || 0) + 1;
          }
        }
        if (workItemName) {
          workItemUsage30d[workItemName] = (workItemUsage30d[workItemName] || 0) + 1;
        }
      }
    }

    // 由最新往回擷取每個「專案類別||專案代號」最近 5 筆不重複 Work_Description，以及歷史手動名稱選項（manualNameHistory）與最新預設屬性（manualNameMetaMap）
    const manualNameHistory = [];
    const manualNameMetaMap = {};
    for (let i = logVals.length - 1; i >= 0; i--) {
      const r = logVals[i];
      const wt = String(r[7] || "").trim();
      const cat = String(r[8] || "").trim();
      const code = String(r[9] || "").trim();
      const statKey = cat + "||" + code;
      const manualNm = String(r[10] || "").trim();
      if (manualNm && manualNameHistory.length < 40 && manualNameHistory.indexOf(manualNm) === -1) {
        manualNameHistory.push(manualNm);
      }
      if (manualNm && (wt || cat)) {
        const upCode = code.toUpperCase();
        const codeKey = (upCode === "ALL" || upCode === "公司") ? (upCode + "||" + manualNm) : "";
        if (codeKey && !manualNameMetaMap[codeKey]) {
          manualNameMetaMap[codeKey] = {
            workType: wt || "內部行政",
            clientCategory: cat || "行政"
          };
        }
        if (!manualNameMetaMap[manualNm]) {
          manualNameMetaMap[manualNm] = {
            workType: wt || "內部行政",
            clientCategory: cat || "行政"
          };
        }
      }
      const desc = String(r[12] || "").trim();
      const itemName = String(r[11] || "").trim();
      if (!code || !desc || desc === itemName) continue;
      if (!recentDescMap[statKey]) recentDescMap[statKey] = [];
      if (recentDescMap[statKey].length < 5 && recentDescMap[statKey].indexOf(desc) === -1) {
        recentDescMap[statKey].push(desc);
      }
    }
  }

  // 2. 讀取 Master_Projects（僅回傳 Is_Active === true，getDisplayValues 保留前導零）
  const projSheet = ss.getSheetByName(SHEET_PROJECTS);
  const projects = [];
  if (projSheet && projSheet.getLastRow() > 1) {
    const pVals = projSheet.getRange(2, 1, projSheet.getLastRow() - 1, 7).getDisplayValues();
    for (let i = 0; i < pVals.length; i++) {
      const r = pVals[i];
      const isActive = parseBool_(r[6]);
      if (!isActive) continue;
      const clientCategory = String(r[0] || "").trim();
      const clientCode = String(r[1] || "").trim();
      const clientName = String(r[2] || "").trim();
      const projStatKey = clientCategory + "||" + clientCode;
      if (!clientCode && !clientName) continue;
      projects.push({
        clientCategory: clientCategory,
        clientCode: clientCode,
        clientName: clientName,
        defaultWorkType: String(r[3] || "").trim() || "外部專案",
        requireManualName: parseBool_(r[4]),
        sortWeight: Number(r[5]) || 9999,
        isActive: true,
        usageCount30d: projectUsage30d[projStatKey] || 0,
        topWorkItems30d: projectWorkItemUsage30d[projStatKey] || {}
      });
    }
  }
  projects.sort(function (a, b) {
    if (b.usageCount30d !== a.usageCount30d) return b.usageCount30d - a.usageCount30d;
    return a.sortWeight - b.sortWeight;
  });

  // 3. 讀取 Master_Work_Items（完整 27 項，依 Col_Order 排序）
  const itemSheet = ss.getSheetByName(SHEET_WORK_ITEMS);
  const workItems = [];
  if (itemSheet && itemSheet.getLastRow() > 1) {
    const wVals = itemSheet.getRange(2, 1, itemSheet.getLastRow() - 1, 5).getDisplayValues();
    for (let i = 0; i < wVals.length; i++) {
      const r = wVals[i];
      const standardName = String(r[1] || "").trim();
      if (!standardName) continue;
      workItems.push({
        colOrder: Number(r[0]) || (i + 1),
        standardName: standardName,
        shortLabel: String(r[2] || "").trim() || standardName,
        colorGroup: String(r[3] || "").trim() || "淺藍",
        defaultQuickSort: Number(r[4]) || (i + 1),
        usageCount30d: workItemUsage30d[standardName] || 0,
        lastUsedAt: workItemLastUsed[standardName] || ""
      });
    }
  }
  workItems.sort(function (a, b) {
    if (b.usageCount30d !== a.usageCount30d) return b.usageCount30d - a.usageCount30d;
    const ta = String(a.lastUsedAt || "");
    const tb = String(b.lastUsedAt || "");
    if (tb !== ta) return tb.localeCompare(ta);
    return a.colOrder - b.colOrder;
  });

  todayLogs.reverse(); // 最新一筆置頂

    topCombos = Object.keys(comboMap)
      .map(function (k) { return comboMap[k]; })
      .sort(function (a, b) {
        if (b.count !== a.count) return b.count - a.count;
        return String(b.lastUsedAt || "").localeCompare(String(a.lastUsedAt || ""));
      })
      .slice(0, 10);

  return {
    ok: true,
    serverTime: formatServerTime_(now),
    date: targetDate,
    projects: projects,
    workItems: workItems,
    todayLogs: todayLogs,
    recentDescriptionsByCode: recentDescMap,
    manualNameHistory: typeof manualNameHistory !== "undefined" ? manualNameHistory : [],
    manualNameMetaMap: typeof manualNameMetaMap !== "undefined" ? manualNameMetaMap : {},
    topCombos: topCombos
  };
}

/**
 * POST action="append_log"
 * 具 LockService 併發保護、Log_ID 冪等性檢查、Client_Code 前導零保護
 */
function handleAppendLog_(payload) {
  const logId = String(payload.logId || "").trim();
  if (!logId) {
    return { ok: false, error: "缺少必填欄位 logId" };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = getDbSpreadsheet_();
    const sheet = ss.getSheetByName(SHEET_RAW_LOGS);
    if (!sheet) {
      return { ok: false, error: "找不到工作表：" + SHEET_RAW_LOGS };
    }

    // 冪等性檢查：掃描 A 欄 Log_ID 是否已存在
    const lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      const existingIds = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
      for (let i = existingIds.length - 1; i >= 0; i--) {
        if (String(existingIds[i][0] || "").trim() === logId) {
          return { ok: true, duplicate: true, logId: logId };
        }
      }
    }

    const workDate = String(payload.workDate || formatYmd_(new Date())).trim();
    const execMonth = String(payload.execMonth || workDate.slice(0, 7)).trim();
    const startTime = String(payload.startTime || "").trim();
    const endTime = String(payload.endTime || "").trim();
    const durationMins = Number(payload.durationMins) || 0;
    const durationHours =
      payload.durationHours !== undefined && payload.durationHours !== null && payload.durationHours !== ""
        ? Number(payload.durationHours)
        : Math.round((durationMins / 60) * 100) / 100;
    const workType = String(payload.workType || "外部專案").trim();
    const clientCategory = String(payload.clientCategory || "").trim();
    const clientCodeRaw = String(payload.clientCode || "").trim();
    const clientNameManual = String(payload.clientNameManual || "").trim();
    const workItemName = String(payload.workItemName || "").trim();
    const workDescription = String(payload.workDescription || "").trim() || workItemName;
    const staffName = String(payload.staffName || "").trim() || DEFAULT_STAFF_NAME;
    const recordMode = String(payload.recordMode || "即時").trim();
    const isInterruption = parseBool_(payload.isInterruption);
    const wipStatus = String(payload.wipStatus || "已完成").trim();
    const extraNote = String(payload.extraNote || "").trim();

    const targetRow = lastRow + 1;
    const rowData = [[
      logId,
      workDate,
      execMonth,
      startTime,
      endTime,
      durationMins,
      durationHours,
      workType,
      clientCategory,
      clientCodeRaw,
      clientNameManual,
      workItemName,
      workDescription,
      staffName,
      recordMode,
      isInterruption,
      wipStatus,
      extraNote
    ]];

    // 先設定 J 欄（Client_Code）與 A/B/C/D/E 欄為純文字格式 '@'，確保 007、018、027 前導零絕不遺失
    sheet.getRange(targetRow, 1, 1, 5).setNumberFormat("@");
    sheet.getRange(targetRow, 10, 1, 1).setNumberFormat("@");
    sheet.getRange(targetRow, 1, 1, 18).setValues(rowData);

    return {
      ok: true,
      duplicate: false,
      logId: logId,
      rowNum: targetRow,
      serverTime: formatServerTime_(new Date())
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * POST action="update_log"
 * 依 Log_ID 原地更新既有紀錄（供「今日」清單編輯補充或變更資料，保留 Client_Code 前導零）
 */
function handleUpdateLog_(payload) {
  const logId = String(payload.logId || "").trim();
  if (!logId) {
    return { ok: false, error: "缺少必填欄位 logId" };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = getDbSpreadsheet_();
    const sheet = ss.getSheetByName(SHEET_RAW_LOGS);
    if (!sheet) {
      return { ok: false, error: "找不到工作表：" + SHEET_RAW_LOGS };
    }

    const lastRow = sheet.getLastRow();
    let targetRow = -1;
    let existingRow = null;
    if (lastRow > 1) {
      const allRows = sheet.getRange(2, 1, lastRow - 1, 18).getDisplayValues();
      for (let i = allRows.length - 1; i >= 0; i--) {
        if (String(allRows[i][0] || "").trim() === logId) {
          targetRow = i + 2;
          existingRow = allRows[i];
          break;
        }
      }
    }
    if (targetRow === -1) {
      // 若雲端尚未有該筆（例如離線尚未送達），自動降級為新增
      return handleAppendLog_(payload);
    }

    const workDate = String(payload.workDate || existingRow[1] || formatYmd_(new Date())).trim();
    const execMonth = String(payload.execMonth || workDate.slice(0, 7)).trim();
    const startTime = String(payload.startTime !== undefined ? payload.startTime : existingRow[3]).trim();
    const endTime = String(payload.endTime !== undefined ? payload.endTime : existingRow[4]).trim();
    const durationMins = Number(payload.durationMins !== undefined ? payload.durationMins : existingRow[5]) || 0;
    const durationHours =
      payload.durationHours !== undefined && payload.durationHours !== null && payload.durationHours !== ""
        ? Number(payload.durationHours)
        : Math.round((durationMins / 60) * 100) / 100;
    const workType = String(payload.workType !== undefined ? payload.workType : existingRow[7]).trim() || "外部專案";
    const clientCategory = String(payload.clientCategory !== undefined ? payload.clientCategory : existingRow[8]).trim();
    const clientCodeRaw = String(payload.clientCode !== undefined ? payload.clientCode : existingRow[9]).trim();
    const clientNameManual = String(payload.clientNameManual !== undefined ? payload.clientNameManual : existingRow[10]).trim();
    const workItemName = String(payload.workItemName !== undefined ? payload.workItemName : existingRow[11]).trim();
    const workDescription = String(payload.workDescription !== undefined ? payload.workDescription : existingRow[12]).trim() || workItemName;
    const staffName = String(payload.staffName || existingRow[13] || DEFAULT_STAFF_NAME).trim();
    const recordMode = String(payload.recordMode || existingRow[14] || "即時").trim();
    const isInterruption = payload.isInterruption !== undefined ? parseBool_(payload.isInterruption) : parseBool_(existingRow[15]);
    const wipStatus = String(payload.wipStatus || existingRow[16] || "已完成").trim();
    const extraNote = String(payload.extraNote !== undefined ? payload.extraNote : existingRow[17]).trim();

    const rowData = [[
      logId,
      workDate,
      execMonth,
      startTime,
      endTime,
      durationMins,
      durationHours,
      workType,
      clientCategory,
      clientCodeRaw,
      clientNameManual,
      workItemName,
      workDescription,
      staffName,
      recordMode,
      isInterruption,
      wipStatus,
      extraNote
    ]];

    sheet.getRange(targetRow, 1, 1, 5).setNumberFormat("@");
    sheet.getRange(targetRow, 10, 1, 1).setNumberFormat("@");
    sheet.getRange(targetRow, 1, 1, 18).setValues(rowData);

    return {
      ok: true,
      updated: true,
      logId: logId,
      rowNum: targetRow,
      serverTime: formatServerTime_(new Date())
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * POST action="delete_log"
 * 依 Log_ID 刪除既有紀錄（供編輯視窗雙層確認後執行）
 */
function handleDeleteLog_(payload) {
  const logId = String(payload.logId || "").trim();
  if (!logId) {
    return { ok: false, error: "缺少必填欄位 logId" };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = getDbSpreadsheet_();
    const sheet = ss.getSheetByName(SHEET_RAW_LOGS);
    if (!sheet) {
      return { ok: false, error: "找不到工作表：" + SHEET_RAW_LOGS };
    }

    const lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      const existingIds = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
      for (let i = existingIds.length - 1; i >= 0; i--) {
        if (String(existingIds[i][0] || "").trim() === logId) {
          const targetRow = i + 2;
          sheet.deleteRow(targetRow);
          return { ok: true, deleted: true, logId: logId, rowNum: targetRow };
        }
      }
    }
    return { ok: true, deleted: false, notFound: true, logId: logId };
  } finally {
    lock.releaseLock();
  }
}
