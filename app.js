(() => {
  "use strict";

  const STORAGE_KEYS = {
    CACHE: "app_cache_v1",
    ACTIVE: "active_timer",
    WIP: "wip_paused_list",
    QUEUE: "sync_queue",
    SETTINGS: "pm_tracker_settings_v1",
    CUSTOM_MANUAL_NAMES: "custom_manual_names_v1"
  };

  const MAX_WIP = 3;
  const PROJECT_CATEGORIES = ["全部", "代位", "道援", "汽週", "代位專席", "行政", "非工時"];
  const WORK_TYPE_OPTIONS = ["內部專案", "外部專案", "內部行政", "外部行政", "法定休息"];
  const CLIENT_CATEGORY_OPTIONS = ["代位", "道援", "汽週", "代位專席", "行政", "非工時"];
  const MANUAL_NAME_PRESETS = ["代位", "道援", "機接", "全公司例行", "內部跨部門", "主管交辦", "新專案評估"];

  function isManualNameRequired(proj) {
    if (!proj) return false;
    const code = String(proj.clientCode || "").trim().toUpperCase();
    return !!(proj.requireManualName || code === "ALL" || code === "公司");
  }

  function findSpecialProject(code) {
    const target = String(code || "").trim().toUpperCase();
    const list = getProjects();
    return (
      list.find((p) => String(p.clientCode || "").trim().toUpperCase() === target && p.clientCategory === "行政") ||
      list.find((p) => String(p.clientCode || "").trim().toUpperCase() === target) ||
      {
        clientCategory: "行政",
        clientCode: code,
        clientName: code === "ALL" ? "全專案共用" : "公司內部事項",
        defaultWorkType: "內部行政",
        requireManualName: true,
        sortWeight: code === "ALL" ? 301 : 302,
        isActive: true,
        usageCount30d: 0,
        topWorkItems30d: {},
      }
    );
  }

  function getMasterSpecialMetaMap(code) {
    const target = String(code || "").trim().toUpperCase();
    const map = {};
    getProjects().forEach((p) => {
      if (String(p.clientCode || "").trim().toUpperCase() !== target) return;
      const nm = String(p.clientName || "").trim();
      if (!nm || nm === "全專案共用" || nm === "公司內部事項") return;
      if (!map[nm]) {
        map[nm] = {
          clientCategory: String(p.clientCategory || "").trim() || "行政",
          defaultWorkType: String(p.defaultWorkType || "").trim() || "內部行政",
        };
      }
    });
    return map;
  }

  function findSpecialMeta(code, manualName) {
    const nm = String(manualName || "").trim();
    const targetCode = String(code || "").trim().toUpperCase();

    // 1. 優先依照「歷史項目」最新紀錄自動預填（先查雲端 manualNameMetaMap，再查今日剛新增紀錄）
    if (nm) {
      const todayMatch = (state.todayLogs || []).find((l) => {
        const lCode = String(l.clientCode || "").trim().toUpperCase();
        return String(l.clientNameManual || "").trim() === nm && (!targetCode || lCode === targetCode);
      }) || (state.todayLogs || []).find((l) => String(l.clientNameManual || "").trim() === nm);
      if (todayMatch && (todayMatch.workType || todayMatch.clientCategory)) {
        return {
          defaultWorkType: String(todayMatch.workType || "內部行政").trim(),
          clientCategory: String(todayMatch.clientCategory || "行政").trim(),
        };
      }

      const histMeta = (state.cache && state.cache.manualNameMetaMap) || {};
      const byCodeKey = targetCode ? histMeta[`${targetCode}||${nm}`] : null;
      const foundHist = byCodeKey || histMeta[nm];
      if (foundHist && (foundHist.workType || foundHist.clientCategory)) {
        return {
          defaultWorkType: String(foundHist.workType || "內部行政").trim(),
          clientCategory: String(foundHist.clientCategory || "行政").trim(),
        };
      }
    }

    // 2. 其次依 Master_Projects 對應預設
    if (code && nm) {
      const map = getMasterSpecialMetaMap(code);
      if (map[nm]) return map[nm];
    }

    // 3. 最後退回特殊專案基底預設
    const base = findSpecialProject(code);
    return {
      clientCategory: String(base.clientCategory || "行政").trim(),
      defaultWorkType: String(base.defaultWorkType || "內部行政").trim(),
    };
  }

  function getManualNameOptions(filterCode) {
    const target = String(filterCode || "").trim().toUpperCase();
    const localCustom = loadJson(STORAGE_KEYS.CUSTOM_MANUAL_NAMES, []);
    const cloudHist = (state.cache && Array.isArray(state.cache.manualNameHistory)) ? state.cache.manualNameHistory : [];

    // 若指定 ALL 或 公司，優先僅列出該代碼對應之 Master_Projects 子項目（避免 ALL 與公司混雜）
    const masterList = [];
    const otherMasterSet = new Set();
    getProjects()
      .filter((p) => isSpecialCode(p))
      .forEach((p) => {
        const nm = String(p.clientName || "").trim();
        if (!nm || nm === "全專案共用" || nm === "公司內部事項") return;
        const pCode = String(p.clientCode || "").trim().toUpperCase();
        if (!target || pCode === target) {
          masterList.push(nm);
        } else {
          otherMasterSet.add(nm);
        }
      });

    const seen = new Set();
    const out = [];
    const pool = target
      ? [...masterList, ...(Array.isArray(localCustom) ? localCustom : []), ...cloudHist]
      : [...(Array.isArray(localCustom) ? localCustom : []), ...cloudHist, ...masterList, ...MANUAL_NAME_PRESETS];

    for (const raw of pool) {
      const s = String(raw || "").trim();
      if (!s || seen.has(s)) continue;
      if (target && otherMasterSet.has(s) && !masterList.includes(s)) continue;
      seen.add(s);
      out.push(s);
    }
    return out;
  }

  function renderWorkTypeAndCategorySelects(wtSelectId, catSelectId, currentWt, currentCat) {
    const wtSel = document.getElementById(wtSelectId);
    const catSel = document.getElementById(catSelectId);
    if (wtSel) {
      const wtList = [...WORK_TYPE_OPTIONS];
      const wtVal = String(currentWt || "").trim() || "內部行政";
      if (!wtList.includes(wtVal)) wtList.push(wtVal);
      wtSel.innerHTML = wtList.map((opt) => `<option value="${escapeHtml(opt)}">${escapeHtml(opt)}</option>`).join("");
      wtSel.value = wtVal;
    }
    if (catSel) {
      const catList = [...CLIENT_CATEGORY_OPTIONS];
      const catVal = String(currentCat || "").trim() || "行政";
      if (!catList.includes(catVal)) catList.push(catVal);
      catSel.innerHTML = catList.map((opt) => `<option value="${escapeHtml(opt)}">${escapeHtml(opt)}</option>`).join("");
      catSel.value = catVal;
    }
  }

  function buildProjectSelectOptionsHtml() {
    const allProj = findSpecialProject("ALL");
    const compProj = findSpecialProject("公司");
    const normals = getProjects().filter((p) => !isSpecialCode(p));
    const head = [
      `<option value="${escapeHtml(getProjectKey(allProj))}">ALL</option>`,
      `<option value="${escapeHtml(getProjectKey(compProj))}">公司</option>`,
    ];
    const body = normals.map(
      (p) => `<option value="${escapeHtml(getProjectKey(p))}">${escapeHtml(p.clientCode)} ${escapeHtml(p.clientName)} (${escapeHtml(p.clientCategory)})</option>`
    );
    return head.concat(body).join("");
  }

  function saveCustomManualName(name) {
    const s = String(name || "").trim();
    if (!s) return;
    const prev = loadJson(STORAGE_KEYS.CUSTOM_MANUAL_NAMES, []);
    const arr = Array.isArray(prev) ? prev : [];
    const next = [s, ...arr.filter((x) => String(x || "").trim() !== s)].slice(0, 40);
    saveJson(STORAGE_KEYS.CUSTOM_MANUAL_NAMES, next);
    if (state.cache) {
      const hist = Array.isArray(state.cache.manualNameHistory) ? state.cache.manualNameHistory : [];
      state.cache.manualNameHistory = [s, ...hist.filter((x) => x !== s)].slice(0, 40);
      saveJson(STORAGE_KEYS.CACHE, state.cache);
    }
    renderAllManualQuickChips();
  }

  const MANUAL_NEW_SENTINEL = "__CUSTOM_NEW__";

  function renderManualSelectTo(selectId, inputId, currentVal, filterCode) {
    const sel = document.getElementById(selectId);
    const inp = document.getElementById(inputId);
    if (!sel || !inp) return;
    const opts = getManualNameOptions(filterCode);
    const val = String(currentVal !== undefined ? currentVal : inp.value || "").trim();
    const inList = val && opts.includes(val);
    sel.innerHTML = [
      `<option value="">— 請選擇子項目 —</option>`,
      ...opts.map((opt) => `<option value="${escapeHtml(opt)}">${escapeHtml(opt)}</option>`),
      `<option value="${MANUAL_NEW_SENTINEL}">➕ 新增自訂項目（手動輸入）...</option>`,
    ].join("");

    if (inList) {
      sel.value = val;
      inp.value = val;
      inp.classList.add("hidden");
    } else if (val) {
      sel.value = MANUAL_NEW_SENTINEL;
      inp.value = val;
      inp.classList.remove("hidden");
    } else {
      sel.value = "";
      inp.value = "";
      inp.classList.add("hidden");
    }
  }

  function renderAllManualQuickChips() {
    renderManualSelectTo("sheetPreManualSelect", "sheetPreManualInput");
    renderManualSelectTo("microManualNameSelect", "microManualNameInput");
    renderManualSelectTo("bfManualNameSelect", "bfManualName");
    renderManualSelectTo("intManualNameSelect", "intManualNameInput");
    renderManualSelectTo("editManualNameSelect", "editManualNameInput");
  }

  function getProjectKey(p) {
    if (!p) return "";
    return `${String(p.clientCode || "").trim()}||${String(p.clientCategory || "").trim()}||${String(p.clientName || "").trim()}`;
  }

  function findProjectByKey(keyOrCode) {
    const list = getProjects();
    const raw = String(keyOrCode || "").trim();
    if (!raw) return null;
    const exact = list.find((p) => getProjectKey(p) === raw);
    if (exact) return exact;
    return list.find((p) => String(p.clientCode || "").trim() === raw) || null;
  }

  // 內建 Mock 測試資料（與實際試算表 Master_Projects / Master_Work_Items 結構 100% 一致）
  const MOCK_WORK_ITEMS = [
    { colOrder: 1, standardName: "窗口專案溝通", shortLabel: "窗口專案溝通", colorGroup: "淺藍", defaultQuickSort: 1, usageCount30d: 18 },
    { colOrder: 2, standardName: "發文", shortLabel: "發文", colorGroup: "淺藍", defaultQuickSort: 2, usageCount30d: 9 },
    { colOrder: 3, standardName: "SCS/NNS參數建置檢查", shortLabel: "SCS/NNS檢查", colorGroup: "淺藍", defaultQuickSort: 3, usageCount30d: 14 },
    { colOrder: 4, standardName: "與業務溝通協調", shortLabel: "業務溝通協調", colorGroup: "淺藍", defaultQuickSort: 4, usageCount30d: 11 },
    { colOrder: 5, standardName: "會議(內/外)", shortLabel: "會議(內/外)", colorGroup: "淺藍", defaultQuickSort: 5, usageCount30d: 16 },
    { colOrder: 6, standardName: "FAQ建置", shortLabel: "FAQ建置", colorGroup: "淺藍", defaultQuickSort: 6, usageCount30d: 5 },
    { colOrder: 7, standardName: "案件調查(含音檔側聽)", shortLabel: "案件調查", colorGroup: "淺藍", defaultQuickSort: 7, usageCount30d: 12 },
    { colOrder: 8, standardName: "流程圖", shortLabel: "流程圖", colorGroup: "淺藍", defaultQuickSort: 8, usageCount30d: 3 },
    { colOrder: 9, standardName: "各類手冊檔案", shortLabel: "各類手冊檔案", colorGroup: "淺藍", defaultQuickSort: 9, usageCount30d: 4 },
    { colOrder: 10, standardName: "製作(溝通)線上宣導", shortLabel: "線上宣導", colorGroup: "淺藍", defaultQuickSort: 10, usageCount30d: 6 },
    { colOrder: 11, standardName: "MIS溝通&系統設定調整", shortLabel: "MIS與系統設定", colorGroup: "淺藍", defaultQuickSort: 11, usageCount30d: 8 },
    { colOrder: 12, standardName: "據點資料修正/緊急聯絡人修正", shortLabel: "據點與聯絡人修正", colorGroup: "淺藍", defaultQuickSort: 12, usageCount30d: 7 },
    { colOrder: 13, standardName: "官網確認", shortLabel: "官網確認", colorGroup: "淺橘", defaultQuickSort: 13, usageCount30d: 5 },
    { colOrder: 14, standardName: "報表相關", shortLabel: "報表相關", colorGroup: "淺橘", defaultQuickSort: 14, usageCount30d: 13 },
    { colOrder: 15, standardName: "新訓授課(錄影/通關/結訓/交接)", shortLabel: "新訓授課", colorGroup: "亮黃", defaultQuickSort: 15, usageCount30d: 6 },
    { colOrder: 16, standardName: "在職訓(開新線/新專案)授課(錄影/通關/結訓/交接)", shortLabel: "在職訓授課", colorGroup: "亮黃", defaultQuickSort: 16, usageCount30d: 4 },
    { colOrder: 17, standardName: "回訓授課(錄影/通關/結訓/交接)", shortLabel: "回訓授課", colorGroup: "亮黃", defaultQuickSort: 17, usageCount30d: 3 },
    { colOrder: 18, standardName: "其他訓練授課(錄影/通關/結訓/交接)", shortLabel: "其他訓練授課", colorGroup: "亮黃", defaultQuickSort: 18, usageCount30d: 2 },
    { colOrder: 19, standardName: "訓練行政作業(包含排備課/教材/月考/課後測驗相關/結案/交接)", shortLabel: "訓練行政作業", colorGroup: "亮黃", defaultQuickSort: 19, usageCount30d: 5 },
    { colOrder: 20, standardName: "被授課-參與各類(含線上)訓練課程(通關/課後測驗/交接)", shortLabel: "被授課參與訓練", colorGroup: "亮黃", defaultQuickSort: 20, usageCount30d: 2 },
    { colOrder: 21, standardName: "外單位溝通(除業務之外的所有單位)", shortLabel: "外單位溝通", colorGroup: "淺藍", defaultQuickSort: 21, usageCount30d: 4 },
    { colOrder: 22, standardName: "個人工作項目", shortLabel: "個人工作項目", colorGroup: "淺橘", defaultQuickSort: 22, usageCount30d: 7 },
    { colOrder: 23, standardName: "行政庶務", shortLabel: "行政庶務", colorGroup: "淺藍", defaultQuickSort: 23, usageCount30d: 6 },
    { colOrder: 24, standardName: "進線", shortLabel: "進線", colorGroup: "淺藍", defaultQuickSort: 24, usageCount30d: 3 },
    { colOrder: 25, standardName: "稽核相關", shortLabel: "稽核相關", colorGroup: "淺橘", defaultQuickSort: 25, usageCount30d: 5 },
    { colOrder: 26, standardName: "支援公司事項", shortLabel: "支援公司事項", colorGroup: "淺藍", defaultQuickSort: 26, usageCount30d: 4 },
    { colOrder: 27, standardName: "休息(休假)", shortLabel: "休息(休假)", colorGroup: "淺藍", defaultQuickSort: 27, usageCount30d: 1 }
  ];

  const MOCK_PROJECTS = [
    { clientCategory: "代位", clientCode: "007", clientName: "KIA", defaultWorkType: "外部專案", requireManualName: false, sortWeight: 1, isActive: true, usageCount30d: 24, topWorkItems30d: { "窗口專案溝通": 9, "案件調查(含音檔側聽)": 6, "報表相關": 5, "會議(內/外)": 4 } },
    { clientCategory: "代位", clientCode: "027", clientName: "HTW", defaultWorkType: "外部專案", requireManualName: false, sortWeight: 2, isActive: true, usageCount30d: 21, topWorkItems30d: { "案件調查(含音檔側聽)": 8, "窗口專案溝通": 6, "據點資料修正/緊急聯絡人修正": 4, "報表相關": 3 } },
    { clientCategory: "代位", clientCode: "053", clientName: "LEXUS", defaultWorkType: "外部專案", requireManualName: false, sortWeight: 3, isActive: true, usageCount30d: 17, topWorkItems30d: { "窗口專案溝通": 7, "SCS/NNS參數建置檢查": 5, "會議(內/外)": 3, "官網確認": 2 } },
    { clientCategory: "代位", clientCode: "074", clientName: "BMW", defaultWorkType: "外部專案", requireManualName: false, sortWeight: 5, isActive: true, usageCount30d: 15, topWorkItems30d: { "案件調查(含音檔側聽)": 6, "窗口專案溝通": 5, "與業務溝通協調": 2, "報表相關": 2 } },
    { clientCategory: "代位", clientCode: "063", clientName: "車美仕", defaultWorkType: "外部專案", requireManualName: false, sortWeight: 4, isActive: true, usageCount30d: 11, topWorkItems30d: {} },
    { clientCategory: "代位", clientCode: "018", clientName: "JLR", defaultWorkType: "外部專案", requireManualName: false, sortWeight: 6, isActive: true, usageCount30d: 9, topWorkItems30d: {} },
    { clientCategory: "代位", clientCode: "126", clientName: "富邦產險", defaultWorkType: "外部專案", requireManualName: false, sortWeight: 103, isActive: true, usageCount30d: 6, topWorkItems30d: {} },
    { clientCategory: "道援", clientCode: "Q00", clientName: "全鋒汽車宅配", defaultWorkType: "外部專案", requireManualName: false, sortWeight: 201, isActive: true, usageCount30d: 5, topWorkItems30d: {} },
    { clientCategory: "汽週", clientCode: "517", clientName: "歐力士租賃", defaultWorkType: "外部專案", requireManualName: false, sortWeight: 106, isActive: true, usageCount30d: 4, topWorkItems30d: {} },
    { clientCategory: "代位專席", clientCode: "154", clientName: "和泰產險", defaultWorkType: "外部專案", requireManualName: false, sortWeight: 104, isActive: true, usageCount30d: 3, topWorkItems30d: {} },
    { clientCategory: "行政", clientCode: "ALL", clientName: "全專案共用", defaultWorkType: "內部行政", requireManualName: true, sortWeight: 301, isActive: true, usageCount30d: 10, topWorkItems30d: { "報表相關": 4, "會議(內/外)": 3, "行政庶務": 2, "個人工作項目": 1 } },
    { clientCategory: "行政", clientCode: "公司", clientName: "公司內部事項", defaultWorkType: "內部行政", requireManualName: true, sortWeight: 302, isActive: true, usageCount30d: 8, topWorkItems30d: {} },
    { clientCategory: "非工時", clientCode: "OFF", clientName: "休息 / 休假", defaultWorkType: "非工時", requireManualName: false, sortWeight: 999, isActive: true, usageCount30d: 2, topWorkItems30d: { "休息(休假)": 2 } }
  ];

  const MOCK_RECENT_DESC = {
    "007": ["確認據點聯絡人異動", "月報異常案件覆核", "週會簡報資料整理"],
    "027": ["夜勤錯誤案件音檔側聽", "保固條例宣導更新", "車主投訴追蹤"],
    "053": ["SCS 參數上線前檢查", "窗口確認下月排程"],
    "074": ["中鎂服務中心輪值電話核對", "汎德內部通報追蹤"],
    "ALL": ["11 月工時與 QA 錯誤數回填", "代位新系統需求討論"]
  };

  // 預設正式 GAS Web App API 端點（已部署並通過 bootstrap 實測驗證）
  const DEFAULT_GAS_URL = "https://script.google.com/macros/s/AKfycbzQkptOKsWc-t7TBJv4qvxQLZZftYrRB6DL0reXFYTAa_Izi79OgVDt1wNbWzyGZLal3A/exec";

  // 狀態容器
  const savedSettings = loadJson(STORAGE_KEYS.SETTINGS, null);
  const initSettings = savedSettings && savedSettings.gasUrl
    ? savedSettings
    : { gasUrl: DEFAULT_GAS_URL, staffName: (savedSettings && savedSettings.staffName) || "愷蓁", mockMode: false };

  const state = {
    settings: initSettings,
    cache: loadJson(STORAGE_KEYS.CACHE, null),
    activeTimer: loadJson(STORAGE_KEYS.ACTIVE, null),
    wipList: loadJson(STORAGE_KEYS.WIP, []),
    syncQueue: loadJson(STORAGE_KEYS.QUEUE, []),
    todayLogs: [],
    activeTab: "timer",
    selectedCat: "全部",
    searchText: "",
    sheetProject: null,
    pendingNewTaskAfterConverge: null,
    isSyncing: false
  };

  // 工具函式
  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {
      // 忽略私密模式配額例外
    }
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function taipeiNowParts(dateObj = new Date()) {
    const fmt = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Taipei",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    });
    const parts = Object.fromEntries(fmt.formatToParts(dateObj).map((p) => [p.type, p.value]));
    return {
      ymd: `${parts.year}-${parts.month}-${parts.day}`,
      ym: `${parts.year}-${parts.month}`,
      hm: `${parts.hour}:${parts.minute}`,
      hms: `${parts.hour}:${parts.minute}:${parts.second}`
    };
  }

  function generateLogId() {
    const p = taipeiNowParts();
    const rand = Math.random().toString(36).slice(2, 7).toUpperCase();
    return `LOG-${p.ymd.replace(/-/g, "")}-${p.hms.replace(/:/g, "")}-${rand}`;
  }

  function formatDurationClock(totalSecs) {
    const s = Math.max(0, Math.floor(totalSecs));
    const hh = String(Math.floor(s / 3600)).padStart(2, "0");
    const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
    const ss = String(s % 60).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }

  function getActiveElapsedSec(timerObj) {
    if (!timerObj) return 0;
    const base = Number(timerObj.accumulatedSec) || 0;
    const startMs = Date.parse(timerObj.startTimeISO);
    const live = isNaN(startMs) ? 0 : Math.max(0, Math.floor((Date.now() - startMs) / 1000));
    return base + live;
  }

  function getColorGroupClass(colorGroup) {
    if (colorGroup === "淺橘") return "grp-orange";
    if (colorGroup === "亮黃") return "grp-yellow";
    return "grp-blue";
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function getProjects() {
    const list = (state.cache && Array.isArray(state.cache.projects) && state.cache.projects.length)
      ? state.cache.projects
      : MOCK_PROJECTS;
    return [...list].filter((p) => p.isActive !== false).sort((a, b) => {
      if ((b.usageCount30d || 0) !== (a.usageCount30d || 0)) {
        return (b.usageCount30d || 0) - (a.usageCount30d || 0);
      }
      return (a.sortWeight || 9999) - (b.sortWeight || 9999);
    });
  }

  function getWorkItems() {
    const list = (state.cache && Array.isArray(state.cache.workItems) && state.cache.workItems.length)
      ? state.cache.workItems
      : MOCK_WORK_ITEMS;
    return [...list].sort((a, b) => (a.colOrder || 0) - (b.colOrder || 0));
  }

  function getWorkItemsSorted() {
    const list = (state.cache && Array.isArray(state.cache.workItems) && state.cache.workItems.length)
      ? state.cache.workItems
      : MOCK_WORK_ITEMS;
    return [...list].sort((a, b) => {
      const ca = Number(a.usageCount30d || 0);
      const cb = Number(b.usageCount30d || 0);
      if (cb !== ca) return cb - ca;
      const ta = String(a.lastUsedAt || "");
      const tb = String(b.lastUsedAt || "");
      if (tb !== ta) return tb.localeCompare(ta);
      return (a.colOrder || 0) - (b.colOrder || 0);
    });
  }

  function getCategoryCodeKey(cat, code) {
    return `${String(cat || "").trim()}||${String(code || "").trim()}`;
  }

  function getRecentDescriptions(projOrKey) {
    const map = (state.cache && state.cache.recentDescriptionsByCode) || MOCK_RECENT_DESC;
    if (projOrKey && typeof projOrKey === "object") {
      const catCodeKey = getCategoryCodeKey(projOrKey.clientCategory, projOrKey.clientCode);
      if (Array.isArray(map[catCodeKey])) return map[catCodeKey];
      return [];
    }
    const raw = String(projOrKey || "").trim();
    return Array.isArray(map[raw]) ? map[raw] : [];
  }

  function ensureInitialCache() {
    if (!state.cache) {
      state.cache = {
        projects: MOCK_PROJECTS,
        workItems: MOCK_WORK_ITEMS,
        recentDescriptionsByCode: MOCK_RECENT_DESC,
        todayLogs: []
      };
      saveJson(STORAGE_KEYS.CACHE, state.cache);
    }
    state.todayLogs = Array.isArray(state.cache.todayLogs) ? state.cache.todayLogs : [];
  }

  // ===== 後端 API 溝通（嚴守 text/plain;charset=utf-8 CORS 規範）=====
  async function fetchBootstrapSilent() {
    if (state.settings.mockMode || !state.settings.gasUrl) {
      updateTopbarStatus();
      return;
    }
    if (!navigator.onLine) {
      updateTopbarStatus();
      return;
    }
    try {
      const today = taipeiNowParts().ymd;
      const sep = state.settings.gasUrl.includes("?") ? "&" : "?";
      const url = `${state.settings.gasUrl}${sep}action=bootstrap&date=${encodeURIComponent(today)}`;
      const resp = await fetch(url, { method: "GET" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (!data.ok) throw new Error(data.error || "bootstrap 失敗");

      state.cache = {
        projects: data.projects || [],
        workItems: data.workItems || [],
        recentDescriptionsByCode: data.recentDescriptionsByCode || {},
        manualNameHistory: data.manualNameHistory || [],
        manualNameMetaMap: data.manualNameMetaMap || {},
        topCombos: data.topCombos || [],
        todayLogs: data.todayLogs || [],
        updatedAt: data.serverTime || taipeiNowParts().hms
      };
      state.todayLogs = mergeLogsWithQueue(state.cache.todayLogs);
      saveJson(STORAGE_KEYS.CACHE, state.cache);
      renderAll();
    } catch (err) {
      showToast(`背景同步略過：${String(err.message || err).slice(0, 36)}`);
    } finally {
      updateTopbarStatus();
    }
  }

  async function flushSyncQueue() {
    if (state.isSyncing || state.syncQueue.length === 0) {
      updateTopbarStatus();
      return;
    }
    if (state.settings.mockMode || !state.settings.gasUrl) {
      // Mock 模式：直接標記已同步（模擬成功）
      const syncedIds = new Set(state.syncQueue.map((q) => q.logId));
      state.syncQueue = [];
      saveJson(STORAGE_KEYS.QUEUE, state.syncQueue);
      state.todayLogs = state.todayLogs.map((l) =>
        syncedIds.has(l.logId) ? { ...l, syncStatus: "synced" } : l
      );
      if (state.cache) {
        state.cache.todayLogs = state.todayLogs;
        saveJson(STORAGE_KEYS.CACHE, state.cache);
      }
      renderTodayView();
      updateTopbarStatus();
      return;
    }
    if (!navigator.onLine) {
      updateTopbarStatus();
      return;
    }

    state.isSyncing = true;
    updateTopbarStatus();
    const remaining = [];
    let successCount = 0;

    for (const payload of state.syncQueue) {
      try {
        const actionName = payload._action || "append_log";
        const cleanPayload = { ...payload };
        delete cleanPayload._action;
        const resp = await fetch(state.settings.gasUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({ action: actionName, payload: cleanPayload })
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const res = await resp.json();
        if (!res.ok) throw new Error(res.error || "寫入失敗");
        successCount++;
        state.todayLogs = state.todayLogs.map((l) =>
          l.logId === payload.logId ? { ...l, syncStatus: "synced" } : l
        );
      } catch {
        remaining.push(payload);
      }
    }

    state.syncQueue = remaining;
    saveJson(STORAGE_KEYS.QUEUE, state.syncQueue);
    if (state.cache) {
      state.cache.todayLogs = state.todayLogs;
      saveJson(STORAGE_KEYS.CACHE, state.cache);
    }
    state.isSyncing = false;
    renderTodayView();
    updateTopbarStatus();
    if (successCount > 0) {
      showToast(`已同步 ${successCount} 筆工時至試算表`);
    }
  }

  function mergeLogsWithQueue(serverLogs) {
    const map = new Map();
    for (const s of serverLogs || []) {
      map.set(s.logId, { ...s, syncStatus: "synced" });
    }
    const today = taipeiNowParts().ymd;
    for (const q of state.syncQueue) {
      if (q.workDate === today && !map.has(q.logId)) {
        map.set(q.logId, { ...q, syncStatus: "pending" });
      }
    }
    return [...map.values()].sort((a, b) => String(b.startTime || "").localeCompare(String(a.startTime || "")));
  }

  function enqueueAndOptimisticRecord(payload) {
    // 1. 樂觀更新本地頻率與歷史說明
    if (state.cache && payload.clientCode) {
      const p = (state.cache.projects || []).find(
        (x) =>
          x.clientCode === payload.clientCode &&
          x.clientCategory === payload.clientCategory
      );
      if (p) {
        p.usageCount30d = (p.usageCount30d || 0) + 1;
        if (payload.workItemName) {
          p.topWorkItems30d = p.topWorkItems30d || {};
          p.topWorkItems30d[payload.workItemName] = (p.topWorkItems30d[payload.workItemName] || 0) + 1;
        }
      }
      if (payload.workItemName && Array.isArray(state.cache.workItems)) {
        const wi = state.cache.workItems.find((w) => w.standardName === payload.workItemName);
        if (wi) {
          wi.usageCount30d = Number(wi.usageCount30d || 0) + 1;
          const tm = String(payload.endTime || payload.startTime || "00:00").trim().slice(0, 5);
          const tsKey = `${payload.workDate || taipeiNowParts().ymd} ${/^\d{2}:\d{2}$/.test(tm) ? tm : "00:00"}`;
          if (!wi.lastUsedAt || tsKey > wi.lastUsedAt) wi.lastUsedAt = tsKey;
        }
      }
      if (payload.workDescription && payload.workDescription !== payload.workItemName) {
        state.cache.recentDescriptionsByCode = state.cache.recentDescriptionsByCode || {};
        const catCodeKey = getCategoryCodeKey(payload.clientCategory, payload.clientCode);
        const arr = state.cache.recentDescriptionsByCode[catCodeKey] || [];
        const nextArr = [payload.workDescription, ...arr.filter((x) => x !== payload.workDescription)].slice(0, 5);
        state.cache.recentDescriptionsByCode[catCodeKey] = nextArr;
      }
    }

    // 2. 寫入 sync_queue 與今日列表
    state.syncQueue.push(payload);
    saveJson(STORAGE_KEYS.QUEUE, state.syncQueue);
    const today = taipeiNowParts().ymd;
    if (payload.workDate === today) {
      state.todayLogs = [{ ...payload, syncStatus: "pending" }, ...state.todayLogs];
      if (state.cache) {
        state.cache.todayLogs = state.todayLogs;
        saveJson(STORAGE_KEYS.CACHE, state.cache);
      }
    }

    renderAll();
    // 背景非同步送出
    setTimeout(() => flushSyncQueue(), 120);
  }

  function buildPayloadFromTask(taskObj, wipStatus = "已完成", extraNote = "") {
    const endDate = new Date();
    const endParts = taipeiNowParts(endDate);
    const elapsedSec = getActiveElapsedSec(taskObj);
    const durationMins = Math.max(1, Math.round(elapsedSec / 60));
    const durationHours = Math.round((durationMins / 60) * 100) / 100;
    const startObj = new Date(Date.parse(taskObj.firstStartISO || taskObj.startTimeISO) || Date.now());
    const startParts = taipeiNowParts(startObj);
    const proj = taskObj.project || {};
    const item = taskObj.workItem || {};
    const standardName = item.standardName || "個人工作項目";
    const desc = String(taskObj.workDescription || "").trim() || standardName;

    return {
      logId: generateLogId(),
      workDate: endParts.ymd,
      execMonth: endParts.ym,
      startTime: startParts.hm,
      endTime: endParts.hm,
      durationMins,
      durationHours,
      workType: proj.defaultWorkType || "外部專案",
      clientCategory: proj.clientCategory || "",
      clientCode: String(proj.clientCode || ""),
      clientNameManual: String(taskObj.clientNameManual || "").trim(),
      workItemName: standardName,
      workDescription: desc,
      staffName: state.settings.staffName || "愷蓁",
      recordMode: taskObj.isTempInterrupt ? "插單" : "即時",
      isInterruption: Boolean(taskObj.isInterruption || taskObj.isTempInterrupt),
      wipStatus,
      extraNote
    };
  }

  // ===== 核心計時與 WIP 上限 3 狀態機 =====
  function startNewTaskFlow(newTaskDraft) {
    // 若目前有計時中任務，需轉入 WIP 掛起；若 WIP 已滿 3 項則強制收斂
    if (state.activeTimer && state.wipList.length >= MAX_WIP) {
      state.pendingNewTaskAfterConverge = newTaskDraft;
      openWipConvergeModal();
      return false;
    }

    if (state.activeTimer) {
      pauseActiveTimerSilent();
    }

    const nowIso = new Date().toISOString();
    state.activeTimer = {
      ...newTaskDraft,
      firstStartISO: newTaskDraft.firstStartISO || nowIso,
      startTimeISO: nowIso,
      accumulatedSec: Number(newTaskDraft.accumulatedSec) || 0
    };
    saveJson(STORAGE_KEYS.ACTIVE, state.activeTimer);
    renderTimerCard();
    renderWipTray();
    return true;
  }

  function pauseActiveTimerSilent() {
    if (!state.activeTimer) return;
    const pausedItem = {
      ...state.activeTimer,
      accumulatedSec: getActiveElapsedSec(state.activeTimer),
      pausedAtISO: new Date().toISOString()
    };
    state.wipList = [pausedItem, ...state.wipList].slice(0, MAX_WIP);
    state.activeTimer = null;
    saveJson(STORAGE_KEYS.WIP, state.wipList);
    saveJson(STORAGE_KEYS.ACTIVE, null);
  }

  function handlePauseClick() {
    if (!state.activeTimer) return;
    if (state.wipList.length >= MAX_WIP) {
      state.pendingNewTaskAfterConverge = null;
      openWipConvergeModal();
      return;
    }
    pauseActiveTimerSilent();
    renderTimerCard();
    renderWipTray();
    showToast("已暫停並放入掛起列");
  }

  function resumeWipAtIndex(idx) {
    const target = state.wipList[idx];
    if (!target) return;
    const nextWip = state.wipList.filter((_, i) => i !== idx);
    if (state.activeTimer) {
      const swapped = {
        ...state.activeTimer,
        accumulatedSec: getActiveElapsedSec(state.activeTimer),
        pausedAtISO: new Date().toISOString()
      };
      nextWip.unshift(swapped);
    }
    state.wipList = nextWip.slice(0, MAX_WIP);
    state.activeTimer = {
      ...target,
      startTimeISO: new Date().toISOString()
    };
    saveJson(STORAGE_KEYS.WIP, state.wipList);
    saveJson(STORAGE_KEYS.ACTIVE, state.activeTimer);
    renderTimerCard();
    renderWipTray();
    showToast(`已恢復：${target.isTempInterrupt ? "臨時插單" : `${target.project.clientCode} ${target.project.clientName}`}`);
  }

  function handleCompleteClick() {
    if (!state.activeTimer) return;
    if (state.activeTimer.isTempInterrupt) {
      openInterruptSettleModal();
      return;
    }
    const payload = buildPayloadFromTask(state.activeTimer, "已完成");
    state.activeTimer = null;
    saveJson(STORAGE_KEYS.ACTIVE, null);
    enqueueAndOptimisticRecord(payload);
    showToast(`已完成結算（${payload.durationMins} 分鐘）`);
  }

  function handleStartTempInterrupt() {
    const started = startNewTaskFlow({
      project: { clientCategory: "插單", clientCode: "TEMP", clientName: "臨時插單（結算時補選）", defaultWorkType: "外部專案" },
      workItem: { standardName: "", shortLabel: "突發任務處理中" },
      isTempInterrupt: true,
      isInterruption: true,
      workDescription: "",
      clientNameManual: ""
    });
    if (started) {
      showToast("⚡ 臨時插單計時已開跑");
    }
  }

  // ===== UI 渲染 =====
  function updateTopbarStatus() {
    const dot = document.getElementById("onlineDot");
    const modeBadge = document.getElementById("modeBadge");
    const syncText = document.getElementById("syncBadgeText");
    const syncBtn = document.getElementById("syncBadgeBtn");

    const online = navigator.onLine;
    dot.classList.toggle("offline", !online);

    const isMock = state.settings.mockMode || !state.settings.gasUrl;
    modeBadge.textContent = isMock ? "Mock 測試" : "正式連線";
    modeBadge.classList.toggle("live", !isMock);

    const qLen = state.syncQueue.length;
    if (state.isSyncing) {
      syncText.textContent = "同步中...";
      syncBtn.classList.remove("pending");
    } else if (!online) {
      syncText.textContent = `離線（待補 ${qLen}）`;
      syncBtn.classList.add("pending");
    } else if (qLen > 0) {
      syncText.textContent = `待補送 ${qLen} 筆`;
      syncBtn.classList.add("pending");
    } else {
      syncText.textContent = "已同步";
      syncBtn.classList.remove("pending");
    }
  }

  function isSpecialCode(projOrCode) {
    const raw = typeof projOrCode === "object" && projOrCode !== null ? projOrCode.clientCode : projOrCode;
    const code = String(raw || "").trim().toUpperCase();
    return code === "ALL" || code === "公司";
  }

  function formatProjectDisplay(proj, clientNameManual) {
    if (!proj) return "";
    const manual = String(clientNameManual || "").trim();
    if (isSpecialCode(proj) && manual) {
      return `${proj.clientCode} · ${manual}`;
    }
    const manualTag = manual ? `（${manual}）` : "";
    return `${proj.clientCode} ${proj.clientName}${manualTag}`;
  }

  function renderTimerCard() {
    const card = document.getElementById("activeTimerCard");
    const pill = document.getElementById("timerStatusPill");
    const startedAt = document.getElementById("timerStartedAt");
    const projRow = document.getElementById("timerProjectRow");
    const itemRow = document.getElementById("timerItemRow");
    const clock = document.getElementById("timerClock");
    const btnComp = document.getElementById("btnCompleteTimer");
    const btnPause = document.getElementById("btnPauseTimer");

    const t = state.activeTimer;
    if (!t) {
      card.className = "timer-card";
      pill.textContent = "待命中";
      startedAt.textContent = "選擇右側專案 2 步開跑";
      projRow.textContent = "尚未開始計時";
      itemRow.textContent = "點選常用專案卡片或「臨時插單」立即啟動";
      clock.textContent = "00:00:00";
      btnComp.disabled = true;
      btnPause.disabled = true;
      return;
    }

    card.className = t.isTempInterrupt ? "timer-card running interrupt" : "timer-card running";
    pill.textContent = t.isTempInterrupt ? "⚡ 臨時插單計時中" : "● 計時進行中";
    const startHM = taipeiNowParts(new Date(Date.parse(t.firstStartISO || t.startTimeISO) || Date.now())).hm;
    startedAt.textContent = `起算 ${startHM}`;
    if (t.isTempInterrupt) {
      projRow.textContent = "⚡ 臨時插單（結算時補選歸屬）";
      itemRow.textContent = "完成後將彈出專案代號與 27 項工作項目補選";
    } else {
      projRow.textContent = formatProjectDisplay(t.project, t.clientNameManual);
      const descPart = t.workDescription ? ` ｜ ${t.workDescription}` : "";
      itemRow.textContent = `${t.workItem.shortLabel}${descPart}`;
    }
    clock.textContent = formatDurationClock(getActiveElapsedSec(t));
    btnComp.disabled = false;
    btnPause.disabled = false;
  }

  function renderWipTray() {
    const tray = document.getElementById("wipTray");
    const counter = document.getElementById("wipCounter");
    counter.textContent = `${state.wipList.length} / ${MAX_WIP}`;
    counter.classList.toggle("full", state.wipList.length >= MAX_WIP);

    if (state.wipList.length === 0) {
      tray.innerHTML = '<div class="wip-empty">目前沒有掛起任務</div>';
      return;
    }

    tray.innerHTML = state.wipList
      .map((item, idx) => {
        const mins = Math.max(1, Math.round((item.accumulatedSec || 0) / 60));
        const title = item.isTempInterrupt
          ? "⚡ 臨時插單"
          : formatProjectDisplay(item.project, item.clientNameManual);
        const sub = item.isTempInterrupt ? "待補選歸屬" : item.workItem.shortLabel;
        return `
          <button class="wip-pill" type="button" data-wip-idx="${idx}">
            <strong>${escapeHtml(title)}</strong>
            <span>${escapeHtml(sub)} · ${mins}m</span>
          </button>`;
      })
      .join("");
  }

  function renderTop4Projects() {
    const grid = document.getElementById("top4ProjectsGrid");
    const top4 = getProjects()
      .filter((p) => !isSpecialCode(p))
      .slice(0, 4);
    grid.innerHTML = top4
      .map(
        (p) => `
        <button class="proj-card-lg" type="button" data-project-key="${escapeHtml(getProjectKey(p))}">
          <div class="proj-code-row">
            <span class="code-badge">${escapeHtml(p.clientCode)}</span>
            <span class="cat-tag">${escapeHtml(p.clientCategory)}</span>
          </div>
          <div class="proj-name-lg">${escapeHtml(p.clientName)}</div>
          <div class="proj-usage-meta">近 30 天 ${p.usageCount30d || 0} 次</div>
        </button>`
      )
      .join("");
  }

  function renderAllProjectsSection() {
    const catTabs = document.getElementById("projectCatTabs");
    catTabs.innerHTML = PROJECT_CATEGORIES.map(
      (cat) => `
        <button class="cat-tab-btn ${state.selectedCat === cat ? "active" : ""}" type="button" data-cat="${escapeHtml(cat)}">
          ${escapeHtml(cat)}
        </button>`
    ).join("");

    const kw = state.searchText.trim().toLowerCase();
    const filtered = getProjects().filter((p) => {
      if (isSpecialCode(p)) return false;
      if (state.selectedCat !== "全部" && p.clientCategory !== state.selectedCat) return false;
      if (!kw) return true;
      return (
        String(p.clientCode).toLowerCase().includes(kw) ||
        String(p.clientName).toLowerCase().includes(kw) ||
        String(p.clientCategory).toLowerCase().includes(kw)
      );
    });

    const listEl = document.getElementById("allProjectsList");
    if (filtered.length === 0) {
      listEl.innerHTML = '<div class="wip-empty">找不到符合的啟用專案</div>';
      return;
    }
    listEl.innerHTML = filtered
      .map(
        (p) => `
        <button class="proj-mini-btn" type="button" data-project-key="${escapeHtml(getProjectKey(p))}">
          <span class="code">${escapeHtml(p.clientCode)} · ${escapeHtml(p.clientCategory)}</span>
          <span class="name">${escapeHtml(p.clientName)}</span>
        </button>`
      )
      .join("");
  }

  // ===== 2 步底部抽屜：選擇工作項目 ➔ 非阻塞微面板 =====
  function openWorkItemSheet(projectKey) {
    const proj = findProjectByKey(projectKey);
    if (!proj) return;
    state.sheetProject = proj;

    document.getElementById("sheetSubtitle").textContent = `${proj.clientCode} ${proj.clientName}（${proj.clientCategory}）`;
    document.getElementById("sheetTitle").textContent = "選擇工作項目（點選即開跑）";
    document.getElementById("sheetStepSelect").classList.remove("hidden");
    document.getElementById("sheetStepMicro").classList.add("hidden");

    const preWrap = document.getElementById("sheetPreManualWrap");
    if (preWrap) {
      if (isManualNameRequired(proj)) {
        preWrap.classList.remove("hidden");
        renderManualSelectTo("sheetPreManualSelect", "sheetPreManualInput", "", proj.clientCode);
        renderWorkTypeAndCategorySelects(
          "sheetPreWorkTypeSelect",
          "sheetPreCategorySelect",
          proj.defaultWorkType || "內部行政",
          proj.clientCategory || "行政"
        );
      } else {
        preWrap.classList.add("hidden");
      }
    }

    const allItems = getWorkItems();
    const projFreq = proj.topWorkItems30d || {};
    const top4Items = [...allItems]
      .sort((a, b) => {
        const fa = projFreq[a.standardName] || 0;
        const fb = projFreq[b.standardName] || 0;
        if (fb !== fa) return fb - fa;
        if ((b.usageCount30d || 0) !== (a.usageCount30d || 0)) return (b.usageCount30d || 0) - (a.usageCount30d || 0);
        return (a.defaultQuickSort || 99) - (b.defaultQuickSort || 99);
      })
      .slice(0, 4);

    document.getElementById("sheetTop4Items").innerHTML = top4Items
      .map(
        (w) => `
        <button class="work-item-btn lg ${getColorGroupClass(w.colorGroup)}" type="button" data-work-item="${escapeHtml(w.standardName)}">
          ${escapeHtml(w.shortLabel)}
        </button>`
      )
      .join("");

    document.getElementById("sheetAll27Items").innerHTML = allItems
      .map(
        (w) => `
        <button class="work-item-btn ${getColorGroupClass(w.colorGroup)}" type="button" data-work-item="${escapeHtml(w.standardName)}">
          ${escapeHtml(w.shortLabel)}
        </button>`
      )
      .join("");

    document.getElementById("workItemSheetBackdrop").classList.remove("hidden");
  }

  function handleSelectWorkItem(standardName) {
    const proj = state.sheetProject;
    const item = getWorkItems().find((w) => w.standardName === standardName);
    if (!proj || !item) return;

    const preManualInp = document.getElementById("sheetPreManualInput");
    const preManualVal = isManualNameRequired(proj) && preManualInp ? preManualInp.value.trim() : "";
    if (preManualVal) saveCustomManualName(preManualVal);

    const preWtSel = document.getElementById("sheetPreWorkTypeSelect");
    const preCatSel = document.getElementById("sheetPreCategorySelect");
    const effectiveProj = isManualNameRequired(proj)
      ? {
          ...proj,
          defaultWorkType: (preWtSel && preWtSel.value) || proj.defaultWorkType || "內部行政",
          clientCategory: (preCatSel && preCatSel.value) || proj.clientCategory || "行政",
        }
      : proj;

    const started = startNewTaskFlow({
      project: effectiveProj,
      workItem: item,
      isTempInterrupt: false,
      isInterruption: false,
      workDescription: "",
      clientNameManual: preManualVal
    });

    if (!started) {
      // 觸發 WIP 滿 3 項強制收斂，先關閉抽屜
      closeWorkItemSheet();
      return;
    }

    // 非阻塞開跑：立即切換為選填微面板
    document.getElementById("sheetTitle").textContent = `${item.shortLabel}（計時中）`;
    document.getElementById("sheetStepSelect").classList.add("hidden");
    document.getElementById("sheetStepMicro").classList.remove("hidden");

    const manualWrap = document.getElementById("microManualNameWrap");
    const manualInput = document.getElementById("microManualNameInput");
    manualInput.value = "";
    if (isManualNameRequired(effectiveProj)) {
      manualWrap.classList.remove("hidden");
      renderManualSelectTo("microManualNameSelect", "microManualNameInput", preManualVal, effectiveProj.clientCode);
      renderWorkTypeAndCategorySelects(
        "microWorkTypeSelect",
        "microCategorySelect",
        effectiveProj.defaultWorkType || "內部行政",
        effectiveProj.clientCategory || "行政"
      );
    } else {
      manualWrap.classList.add("hidden");
    }

    const recent = getRecentDescriptions(proj);
    document.getElementById("microDescInput").value = "";
    document.getElementById("microInterruptToggle").checked = false;
    document.getElementById("microRecentDescChips").innerHTML = recent.length
      ? recent.map((d) => `<button type="button" class="chip-btn" data-desc-chip="${escapeHtml(d)}">${escapeHtml(d)}</button>`).join("")
      : '<span class="panel-hint">尚無近期說明紀錄</span>';
  }

  function saveMicroDetailsToActive() {
    if (!state.activeTimer) return;
    const desc = document.getElementById("microDescInput").value.trim();
    const manual = document.getElementById("microManualNameInput").value.trim();
    const isInt = document.getElementById("microInterruptToggle").checked;
    if (manual) saveCustomManualName(manual);
    if (state.activeTimer.project && isManualNameRequired(state.activeTimer.project)) {
      const mWt = document.getElementById("microWorkTypeSelect");
      const mCat = document.getElementById("microCategorySelect");
      state.activeTimer.project = {
        ...state.activeTimer.project,
        defaultWorkType: (mWt && mWt.value) || state.activeTimer.project.defaultWorkType || "內部行政",
        clientCategory: (mCat && mCat.value) || state.activeTimer.project.clientCategory || "行政",
      };
    }
    state.activeTimer.workDescription = desc;
    state.activeTimer.clientNameManual = manual;
    state.activeTimer.isInterruption = isInt;
    saveJson(STORAGE_KEYS.ACTIVE, state.activeTimer);
    renderTimerCard();
  }

  function closeWorkItemSheet() {
    document.getElementById("workItemSheetBackdrop").classList.add("hidden");
    state.sheetProject = null;
  }

  // ===== WIP 滿 3 項強制收斂 Modal =====
  function openWipConvergeModal() {
    const listEl = document.getElementById("wipConvergeList");
    listEl.innerHTML = state.wipList
      .map((item, idx) => {
        const mins = Math.max(1, Math.round((item.accumulatedSec || 0) / 60));
        const title = item.isTempInterrupt ? "⚡ 臨時插單" : `${item.project.clientCode} ${item.project.clientName}`;
        const sub = item.isTempInterrupt ? "突發插單" : item.workItem.shortLabel;
        return `
          <div class="converge-item">
            <div class="converge-title">${escapeHtml(title)}</div>
            <div class="converge-meta">${escapeHtml(sub)} ｜ 累計 ${mins} 分鐘</div>
            <div class="converge-actions">
              <button type="button" class="btn-mini-ok" data-converge-idx="${idx}" data-converge-action="done">✓ 標記已完成</button>
              <button type="button" class="btn-mini-defer" data-converge-idx="${idx}" data-converge-action="defer">📅 延後至明日待辦</button>
            </div>
          </div>`;
      })
      .join("");
    document.getElementById("wipFullModal").classList.remove("hidden");
  }

  function handleWipConvergeAction(idx, action) {
    const target = state.wipList[idx];
    if (!target) return;
    const wipStatus = action === "done" ? "已完成" : "延後待辦";
    const payload = buildPayloadFromTask(target, wipStatus, action === "defer" ? "WIP滿3項延後明日" : "");
    state.wipList = state.wipList.filter((_, i) => i !== idx);
    saveJson(STORAGE_KEYS.WIP, state.wipList);
    enqueueAndOptimisticRecord(payload);

    document.getElementById("wipFullModal").classList.add("hidden");
    showToast(`已將掛起任務標記為「${wipStatus}」`);

    if (state.pendingNewTaskAfterConverge) {
      const nextDraft = state.pendingNewTaskAfterConverge;
      state.pendingNewTaskAfterConverge = null;
      startNewTaskFlow(nextDraft);
    } else {
      handlePauseClick();
    }
  }

  // ===== 臨時插單強制歸屬補選 Modal =====
  function openInterruptSettleModal() {
    const t = state.activeTimer;
    if (!t) return;
    const mins = Math.max(1, Math.round(getActiveElapsedSec(t) / 60));
    document.getElementById("intModalMeta").textContent = `本次插單累計 ${mins} 分鐘，請補選歸屬專案與工作項目後結算寫入：`;

    const projSel = document.getElementById("intProjectSelect");
    projSel.innerHTML = buildProjectSelectOptionsHtml();
    syncManualNameVisibility(projSel.value, "intManualNameWrap");

    const itemSel = document.getElementById("intWorkItemSelect");
    itemSel.innerHTML = getWorkItemsSorted()
      .map((w) => `<option value="${escapeHtml(w.standardName)}">${escapeHtml(w.shortLabel)} — ${escapeHtml(w.colorGroup)}</option>`)
      .join("");

    document.getElementById("intDescInput").value = "";
    document.getElementById("intManualNameInput").value = "";
    syncManualNameVisibility(projSel.value, "intManualNameWrap");
    document.getElementById("interruptSettleModal").classList.remove("hidden");
  }

  function handleConfirmInterruptSettle() {
    if (!state.activeTimer) return;
    const code = document.getElementById("intProjectSelect").value;
    const stdName = document.getElementById("intWorkItemSelect").value;
    const proj = findProjectByKey(code);
    const item = getWorkItems().find((w) => w.standardName === stdName);
    if (!proj || !item) return;

    const manual = document.getElementById("intManualNameInput").value.trim();
    if (isManualNameRequired(proj) && !manual) {
      showToast("此專案須填寫手動客戶／專案名稱");
      return;
    }
    if (manual) saveCustomManualName(manual);

    const effectiveProj = isManualNameRequired(proj)
      ? {
          ...proj,
          defaultWorkType: (document.getElementById("intWorkTypeSelect")?.value) || proj.defaultWorkType || "內部行政",
          clientCategory: (document.getElementById("intCategorySelect")?.value) || proj.clientCategory || "行政",
        }
      : proj;

    const updatedTask = {
      ...state.activeTimer,
      project: effectiveProj,
      workItem: item,
      clientNameManual: manual,
      workDescription: document.getElementById("intDescInput").value.trim()
    };
    const payload = buildPayloadFromTask(updatedTask, "已完成");
    state.activeTimer = null;
    saveJson(STORAGE_KEYS.ACTIVE, null);
    document.getElementById("interruptSettleModal").classList.add("hidden");
    enqueueAndOptimisticRecord(payload);
    showToast(`⚡ 插單已歸屬至 ${proj.clientCode} ${proj.clientName}（${payload.durationMins}m）`);
  }

  // ===== 補登工時分頁（含時間軸重疊防護）=====
  function initBackfillForm() {
    const now = taipeiNowParts();
    document.getElementById("bfDate").value = now.ymd;
    document.getElementById("bfEndTime").value = now.hm;
    const startDt = new Date(Date.now() - 30 * 60000);
    document.getElementById("bfStartTime").value = taipeiNowParts(startDt).hm;

    const projSel = document.getElementById("bfProjectSelect");
    projSel.innerHTML = buildProjectSelectOptionsHtml();
    syncBackfillProjectTrigger();
    renderBackfillProjectList("");

    const itemSel = document.getElementById("bfWorkItemSelect");
    itemSel.innerHTML = getWorkItemsSorted()
      .map((w) => `<option value="${escapeHtml(w.standardName)}">${escapeHtml(w.shortLabel)} — ${escapeHtml(w.colorGroup)}</option>`)
      .join("");

    syncManualNameVisibility(projSel.value, "bfManualNameWrap");
    renderBackfillRecentChips(projSel.value);
    checkBackfillOverlap();
  }

  function syncManualNameVisibility(projectKey, wrapId) {
    const proj = findProjectByKey(projectKey);
    const wrap = document.getElementById(wrapId);
    if (!wrap) return;
    if (isManualNameRequired(proj)) {
      wrap.classList.remove("hidden");
      const map = {
        bfManualNameWrap: ["bfManualNameSelect", "bfManualName", "bfWorkTypeSelect", "bfCategorySelect"],
        intManualNameWrap: ["intManualNameSelect", "intManualNameInput", "intWorkTypeSelect", "intCategorySelect"],
        editManualNameWrap: ["editManualNameSelect", "editManualNameInput", "editWorkTypeSelect", "editCategorySelect"],
      };
      const cfg = map[wrapId];
      if (cfg) {
        const curInp = document.getElementById(cfg[1]);
        const curVal = curInp ? curInp.value.trim() : "";
        renderManualSelectTo(cfg[0], cfg[1], curVal, proj.clientCode);
        const meta = findSpecialMeta(proj.clientCode, curVal);
        renderWorkTypeAndCategorySelects(cfg[2], cfg[3], meta.defaultWorkType, meta.clientCategory);
      }
      renderAllManualQuickChips();
    } else {
      wrap.classList.add("hidden");
    }
  }

  function syncBackfillProjectTrigger() {
    const sel = document.getElementById("bfProjectSelect");
    const txt = document.getElementById("bfProjectTriggerText");
    if (!sel || !txt) return;
    const opt = sel.options[sel.selectedIndex];
    txt.textContent = opt ? opt.textContent : "請選擇專案";
  }

  function renderBackfillProjectList(keyword) {
    const sel = document.getElementById("bfProjectSelect");
    const list = document.getElementById("bfProjectList");
    if (!sel || !list) return;
    const q = String(keyword || "").trim().toLowerCase();
    const curVal = sel.value;
    const opts = Array.from(sel.options).filter((o) => {
      if (!q) return true;
      return o.textContent.toLowerCase().includes(q) || o.value.toLowerCase().includes(q);
    });
    if (opts.length === 0) {
      list.innerHTML = `<div class="custom-select-empty">找不到符合「${escapeHtml(keyword)}」的專案</div>`;
      return;
    }
    list.innerHTML = opts
      .map(
        (o) =>
          `<button type="button" role="option" class="custom-select-option${o.value === curVal ? " selected" : ""}" data-bf-proj-val="${escapeHtml(o.value)}">${escapeHtml(o.textContent)}</button>`
      )
      .join("");
  }

  function closeBackfillProjectPanel() {
    const panel = document.getElementById("bfProjectPanel");
    const trigger = document.getElementById("bfProjectTrigger");
    if (panel) panel.classList.add("hidden");
    if (trigger) trigger.setAttribute("aria-expanded", "false");
  }

  function renderBackfillRecentChips(projectKey) {
    const proj = findProjectByKey(projectKey);
    const chips = getRecentDescriptions(proj || projectKey);
    const box = document.getElementById("bfRecentChips");
    box.innerHTML = chips
      .map((d) => `<button type="button" class="chip-btn" data-bf-desc="${escapeHtml(d)}">${escapeHtml(d)}</button>`)
      .join("");
  }

  function hmToMins(hm) {
    const m = String(hm || "").match(/^(\d{2}):(\d{2})/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
  }

  function checkBackfillOverlap() {
    const warn = document.getElementById("bfOverlapWarn");
    const dateVal = document.getElementById("bfDate").value;
    const sMin = hmToMins(document.getElementById("bfStartTime").value);
    const eMin = hmToMins(document.getElementById("bfEndTime").value);

    if (sMin < 0 || eMin < 0) {
      warn.classList.add("hidden");
      return { hasError: false };
    }
    if (eMin <= sMin) {
      warn.textContent = "⚠️ 結束時間必須晚於開始時間";
      warn.classList.remove("hidden");
      return { hasError: true, msg: "結束時間必須晚於開始時間" };
    }

    const overlaps = state.todayLogs.filter((l) => {
      if (l.workDate !== dateVal) return false;
      const ls = hmToMins(l.startTime);
      const le = hmToMins(l.endTime);
      return ls >= 0 && le > ls && sMin < le && eMin > ls;
    });

    if (overlaps.length > 0) {
      const first = overlaps[0];
      warn.textContent = `⚠️ 與既有紀錄「${first.startTime}~${first.endTime} ${first.clientCode} ${first.workItemName}」時段重疊，請調整起迄時間`;
      warn.classList.remove("hidden");
      return { hasError: true, msg: "時段與既有紀錄重疊" };
    }

    warn.classList.add("hidden");
    return { hasError: false };
  }

  function handleBackfillSubmit(ev) {
    ev.preventDefault();
    const check = checkBackfillOverlap();
    if (check.hasError) {
      showToast(check.msg);
      return;
    }

    const workDate = document.getElementById("bfDate").value;
    const startTime = document.getElementById("bfStartTime").value;
    const endTime = document.getElementById("bfEndTime").value;
    const durationMins = hmToMins(endTime) - hmToMins(startTime);
    const durationHours = Math.round((durationMins / 60) * 100) / 100;
    const code = document.getElementById("bfProjectSelect").value;
    const stdName = document.getElementById("bfWorkItemSelect").value;
    const proj = findProjectByKey(code);
    const item = getWorkItems().find((w) => w.standardName === stdName);
    if (!proj || !item) return;

    const manual = document.getElementById("bfManualName").value.trim();
    if (isManualNameRequired(proj) && !manual) {
      showToast("此專案須填寫手動客戶／專案名稱");
      return;
    }
    if (manual) saveCustomManualName(manual);

    const desc = document.getElementById("bfDescInput").value.trim() || item.standardName;
    const bfWt = isManualNameRequired(proj) ? (document.getElementById("bfWorkTypeSelect")?.value || proj.defaultWorkType || "內部行政") : (proj.defaultWorkType || "外部專案");
    const bfCat = isManualNameRequired(proj) ? (document.getElementById("bfCategorySelect")?.value || proj.clientCategory || "行政") : (proj.clientCategory || "");
    const payload = {
      logId: generateLogId(),
      workDate,
      execMonth: workDate.slice(0, 7),
      startTime,
      endTime,
      durationMins,
      durationHours,
      workType: bfWt,
      clientCategory: bfCat,
      clientCode: String(proj.clientCode),
      clientNameManual: manual,
      workItemName: item.standardName,
      workDescription: desc,
      staffName: state.settings.staffName || "愷蓁",
      recordMode: "補登",
      isInterruption: document.getElementById("bfInterruptCheck").checked,
      wipStatus: "已完成",
      extraNote: ""
    };

    enqueueAndOptimisticRecord(payload);
    document.getElementById("bfDescInput").value = "";
    document.getElementById("bfInterruptCheck").checked = false;
    showToast(`✅ 已補登 ${proj.clientCode} ${item.shortLabel}（${durationMins}m）`);
    switchTab("today");
  }

  // ===== 今日紀錄分頁 =====
  function renderTodayView() {
    const today = taipeiNowParts().ymd;
    const logs = state.todayLogs.filter((l) => l.workDate === today);
    const totalMins = logs.reduce((acc, l) => acc + (Number(l.durationMins) || 0), 0);

    document.getElementById("todayCountVal").textContent = String(logs.length);
    document.getElementById("todayHoursVal").textContent = `${(totalMins / 60).toFixed(2)} hr`;
    document.getElementById("pendingQueueVal").textContent = String(state.syncQueue.length);

    const listEl = document.getElementById("todayLogsList");
    if (logs.length === 0) {
      listEl.innerHTML = '<div class="wip-empty">今日尚無工時紀錄，請回到「計時」開始第一個任務</div>';
      return;
    }

    listEl.innerHTML = logs
      .map((l) => {
        const isSynced = l.syncStatus === "synced";
        const intTag = l.isInterruption ? '<span class="sync-tag pending">⚡ 插單</span>' : "";
        const deferTag = l.wipStatus === "延後待辦" ? '<span class="sync-tag pending">延後待辦</span>' : "";
        return `
          <article class="log-card">
            <div class="log-main">
              <div class="log-top">
                <span class="code-badge">${escapeHtml(l.clientCode)}</span>
                <span class="log-time">${escapeHtml(l.startTime)}–${escapeHtml(l.endTime)} (${l.durationMins}m)</span>
                ${intTag}
                ${deferTag}
              </div>
              <div class="log-title">${
                isSpecialCode(l.clientCode)
                  ? `${escapeHtml(l.clientCode)}${l.clientNameManual ? ` · ${escapeHtml(l.clientNameManual)}` : (l.clientCategory ? ` · ${escapeHtml(l.clientCategory)}` : "")}｜${escapeHtml(l.workItemName)}`
                  : `${escapeHtml(l.clientCategory ? `[${l.clientCategory}] ` : "")}${escapeHtml(l.workItemName)}${l.clientNameManual ? ` · ${escapeHtml(l.clientNameManual)}` : ""}`
              }</div>
              <div class="log-desc">${escapeHtml(l.workDescription)}${l.extraNote ? `｜備註：${escapeHtml(l.extraNote)}` : ""}</div>
            </div>
            <div class="log-side-actions">
              <span class="sync-tag ${isSynced ? "synced" : "pending"}">${isSynced ? "已同步" : "待補送"}</span>
              <button class="btn-edit-log" type="button" data-edit-log-id="${escapeHtml(l.logId)}">✏️ 編輯</button>
            </div>
          </article>`;
      })
      .join("");
  }

  function openEditLogModal(logId) {
    const log = state.todayLogs.find((l) => l.logId === logId);
    if (!log) return;

    const projSel = document.getElementById("editProjectSelect");
    const projects = getProjects();
    projSel.innerHTML = buildProjectSelectOptionsHtml();

    // 以統一入口或「代號＋分類」精準預選原專案
    if (isSpecialCode(log.clientCode)) {
      projSel.value = getProjectKey(findSpecialProject(log.clientCode));
    } else {
      const matchedProj =
        projects.find((p) => p.clientCode === log.clientCode && p.clientCategory === log.clientCategory) ||
        projects.find((p) => p.clientCode === log.clientCode);
      if (matchedProj) {
        projSel.value = getProjectKey(matchedProj);
      }
    }

    const itemSel = document.getElementById("editWorkItemSelect");
    itemSel.innerHTML = getWorkItemsSorted()
      .map((w) => `<option value="${escapeHtml(w.standardName)}">${escapeHtml(w.shortLabel)}（${escapeHtml(w.standardName)}）</option>`)
      .join("");
    itemSel.value = log.workItemName || "";

    document.getElementById("editLogId").value = log.logId;
    document.getElementById("editManualNameInput").value = log.clientNameManual || "";
    const editProjObj = findProjectByKey(projSel.value);
    const editManualWrap = document.getElementById("editManualNameWrap");
    if (editManualWrap) {
      if (isManualNameRequired(editProjObj)) {
        editManualWrap.classList.remove("hidden");
      } else {
        editManualWrap.classList.add("hidden");
      }
    }
    renderManualSelectTo("editManualNameSelect", "editManualNameInput", log.clientNameManual || "", editProjObj ? editProjObj.clientCode : "");
    renderWorkTypeAndCategorySelects(
      "editWorkTypeSelect",
      "editCategorySelect",
      log.workType || (editProjObj ? editProjObj.defaultWorkType : "內部行政"),
      log.clientCategory || (editProjObj ? editProjObj.clientCategory : "行政")
    );
    document.getElementById("editStartTime").value = log.startTime || "09:00";
    document.getElementById("editEndTime").value = log.endTime || "09:30";
    document.getElementById("editDescInput").value = log.workDescription || "";
    document.getElementById("editExtraNoteInput").value = log.extraNote || "";
    document.getElementById("editInterruptCheck").checked = Boolean(log.isInterruption);
    document.getElementById("deleteConfirmBox").classList.add("hidden");
    document.getElementById("btnAskDeleteLog").classList.remove("hidden");
    document.getElementById("editLogModal").classList.remove("hidden");
  }

  function handleDeleteLogConfirmed() {
    const logId = document.getElementById("editLogId").value;
    if (!logId) return;

    // 樂觀移除本地今日列表
    state.todayLogs = state.todayLogs.filter((l) => l.logId !== logId);

    // 若該筆尚未同步到雲端（佇列內有 append_log），直接清掉即可；否則排入 delete_log
    const hadUnsyncedAppend = state.syncQueue.some(
      (q) => q.logId === logId && (!q._action || q._action === "append_log")
    );
    state.syncQueue = state.syncQueue.filter((q) => q.logId !== logId);
    if (!hadUnsyncedAppend) {
      state.syncQueue.push({ logId, _action: "delete_log" });
    }
    saveJson(STORAGE_KEYS.QUEUE, state.syncQueue);
    if (state.cache) {
      state.cache.todayLogs = state.todayLogs;
      saveJson(STORAGE_KEYS.CACHE, state.cache);
    }

    document.getElementById("deleteConfirmBox").classList.add("hidden");
    document.getElementById("btnAskDeleteLog").classList.remove("hidden");
    document.getElementById("editLogModal").classList.add("hidden");
    renderTodayView();
    updateTopbarStatus();
    showToast("🗑 已刪除紀錄，正在同步至試算表");
    setTimeout(() => flushSyncQueue(), 120);
  }

  function handleEditLogSubmit(e) {
    e.preventDefault();
    const logId = document.getElementById("editLogId").value;
    const orig = state.todayLogs.find((l) => l.logId === logId);
    if (!orig) return;

    const projKey = document.getElementById("editProjectSelect").value;
    const proj = findProjectByKey(projKey);
    const stdName = document.getElementById("editWorkItemSelect").value;
    const item = getWorkItems().find((w) => w.standardName === stdName);
    const startTime = document.getElementById("editStartTime").value;
    const endTime = document.getElementById("editEndTime").value;
    const sMin = hmToMins(startTime);
    const eMin = hmToMins(endTime);
    if (sMin < 0 || eMin < 0 || eMin <= sMin) {
      showToast("結束時間須晚於開始時間");
      return;
    }

    const durationMins = eMin - sMin;
    const durationHours = Math.round((durationMins / 60) * 100) / 100;
    const workDescription = document.getElementById("editDescInput").value.trim() || (item ? item.standardName : stdName);
    const isSpecialEdit = proj && isManualNameRequired(proj);
    const editWtVal = isSpecialEdit
      ? (document.getElementById("editWorkTypeSelect")?.value || orig.workType || proj.defaultWorkType || "內部行政")
      : (proj ? proj.defaultWorkType || "外部專案" : orig.workType);
    const editCatVal = isSpecialEdit
      ? (document.getElementById("editCategorySelect")?.value || orig.clientCategory || proj.clientCategory || "行政")
      : (proj ? proj.clientCategory || "" : orig.clientCategory);

    const updatedPayload = {
      ...orig,
      startTime,
      endTime,
      durationMins,
      durationHours,
      workType: editWtVal,
      clientCategory: editCatVal,
      clientCode: proj ? String(proj.clientCode || "") : orig.clientCode,
      clientNameManual: (() => {
        if (!isSpecialEdit) return "";
        const mv = document.getElementById("editManualNameInput").value.trim();
        if (mv) saveCustomManualName(mv);
        return mv;
      })(),
      workItemName: item ? item.standardName : stdName,
      workDescription,
      isInterruption: document.getElementById("editInterruptCheck").checked,
      extraNote: document.getElementById("editExtraNoteInput").value.trim(),
    };
    delete updatedPayload.syncStatus;

    // 樂觀更新今日列表
    state.todayLogs = state.todayLogs.map((l) =>
      l.logId === logId ? { ...updatedPayload, syncStatus: "pending" } : l
    );

    // 若同筆 logId 尚在離線佇列等待 append_log，原地覆寫該筆；否則追加 update_log
    const qIdx = state.syncQueue.findIndex((q) => q.logId === logId && (!q._action || q._action === "append_log"));
    if (qIdx >= 0) {
      state.syncQueue[qIdx] = { ...updatedPayload };
    } else {
      state.syncQueue.push({ ...updatedPayload, _action: "update_log" });
    }
    saveJson(STORAGE_KEYS.QUEUE, state.syncQueue);
    if (state.cache) {
      state.cache.todayLogs = state.todayLogs;
      saveJson(STORAGE_KEYS.CACHE, state.cache);
    }

    document.getElementById("editLogModal").classList.add("hidden");
    renderTodayView();
    updateTopbarStatus();
    showToast("✅ 已更新紀錄，正在同步至試算表");
    setTimeout(() => flushSyncQueue(), 120);
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll(".tab-view").forEach((el) => el.classList.remove("active"));
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabName);
    });
    if (tabName === "timer") document.getElementById("viewTimer").classList.add("active");
    if (tabName === "backfill") {
      document.getElementById("viewBackfill").classList.add("active");
      initBackfillForm();
    }
    if (tabName === "today") {
      document.getElementById("viewToday").classList.add("active");
      renderTodayView();
    }
  }

  function getTop10Combos() {
    const map = {};
    const cloudCombos = (state.cache && Array.isArray(state.cache.topCombos)) ? state.cache.topCombos : [];
    cloudCombos.forEach((c) => {
      if (!c || !c.workItemName) return;
      const key = [c.clientCategory || "", c.clientCode || "", c.clientNameManual || "", c.workItemName || ""].join("||");
      map[key] = {
        clientCategory: c.clientCategory || "",
        clientCode: String(c.clientCode || ""),
        clientNameManual: String(c.clientNameManual || "").trim(),
        workType: c.workType || "外部專案",
        workItemName: c.workItemName,
        workDescription: String(c.workDescription || "").trim(),
        count: Number(c.count) || 1,
        lastUsedAt: String(c.lastUsedAt || "")
      };
    });

    // 若離線或本機剛新增紀錄，同步補算或加權當日紀錄，確保立即可見
    if (cloudCombos.length === 0) {
      (state.todayLogs || []).forEach((log) => {
        if (!log || !log.workItemName) return;
        const key = [log.clientCategory || "", log.clientCode || "", log.clientNameManual || "", log.workItemName || ""].join("||");
        if (!map[key]) {
          map[key] = {
            clientCategory: log.clientCategory || "",
            clientCode: String(log.clientCode || ""),
            clientNameManual: String(log.clientNameManual || "").trim(),
            workType: log.workType || "外部專案",
            workItemName: log.workItemName,
            workDescription: log.workDescription && log.workDescription !== log.workItemName ? log.workDescription : "",
            count: 0,
            lastUsedAt: `${log.workDate || ""} ${log.endTime || log.startTime || "00:00"}`
          };
        }
        map[key].count += 1;
      });
    }

    return Object.values(map)
      .sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        return String(b.lastUsedAt || "").localeCompare(String(a.lastUsedAt || ""));
      })
      .slice(0, 10);
  }

  function renderTop10Combos() {
    const grid = document.getElementById("top10CombosGrid");
    if (!grid) return;
    const combos = getTop10Combos();
    if (combos.length === 0) {
      grid.innerHTML = `<div class="top10-empty">尚無足夠歷史紀錄（同步雲端後自動產生 Top 10）</div>`;
      return;
    }
    const items = getWorkItemsSorted();
    grid.innerHTML = combos
      .map((c, idx) => {
        const w = items.find((it) => it.standardName === c.workItemName);
        const cg = w ? w.colorGroup : "淺藍";
        const colorCls = cg === "淺橘" ? " color-orange" : cg === "亮黃" ? " color-yellow" : "";
        const proj = getProjects().find(
          (p) => p.clientCode === c.clientCode && (!c.clientCategory || p.clientCategory === c.clientCategory)
        );
        const projLabel = c.clientNameManual
          ? `${c.clientCode}·${c.clientNameManual}`
          : proj
            ? `${proj.clientCode} ${proj.clientName}`
            : `${c.clientCode || c.clientCategory}`;
        const itemLabel = w ? w.shortLabel : c.workItemName;
        const descHtml = c.workDescription ? `<span class="top10-desc">${escapeHtml(c.workDescription)}</span>` : "";
        return `<button type="button" class="top10-btn${colorCls}" data-top10-idx="${idx}" title="${escapeHtml(projLabel + " / " + c.workItemName + (c.workDescription ? " / " + c.workDescription : ""))}">
          <div class="top10-btn-top">
            <span class="top10-proj">${escapeHtml(projLabel)}</span>
            <span class="top10-count">×${c.count}</span>
          </div>
          <span class="top10-item">${escapeHtml(itemLabel)}</span>
          ${descHtml}
        </button>`;
      })
      .join("");
  }

  function renderAll() {
    updateTopbarStatus();
    renderTimerCard();
    renderWipTray();
    renderTop10Combos();
    renderTop4Projects();
    renderAllProjectsSection();
    renderTodayView();
  }

  // ===== 事件繫結 =====
  function bindEvents() {
    // 底部導覽
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // 計時器按鈕
    document.getElementById("btnCompleteTimer").addEventListener("click", handleCompleteClick);
    document.getElementById("btnPauseTimer").addEventListener("click", handlePauseClick);
    document.getElementById("btnTempInterrupt").addEventListener("click", handleStartTempInterrupt);

    // 左下方 Top 10 一鍵直開計時
    const top10Grid = document.getElementById("top10CombosGrid");
    if (top10Grid) {
      top10Grid.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-top10-idx]");
        if (!btn) return;
        const combos = getTop10Combos();
        const combo = combos[Number(btn.dataset.top10Idx)];
        if (!combo) return;
        const proj = getProjects().find(
          (p) => p.clientCode === combo.clientCode && (!combo.clientCategory || p.clientCategory === combo.clientCategory)
        ) || {
          clientCategory: combo.clientCategory,
          clientCode: combo.clientCode,
          clientName: combo.clientNameManual || combo.clientCode,
          defaultWorkType: combo.workType || "外部專案",
          requireManualName: Boolean(combo.clientNameManual)
        };
        const item = getWorkItemsSorted().find((w) => w.standardName === combo.workItemName) || {
          standardName: combo.workItemName,
          shortLabel: combo.workItemName,
          colorGroup: "淺藍"
        };
        const started = startNewTaskFlow({
          project: proj,
          workItem: item,
          clientNameManual: combo.clientNameManual || "",
          workDescription: combo.workDescription || "",
          isInterruption: false,
          isTempInterrupt: false
        });
        if (started) {
          showToast(`⚡ 已開始：${proj.clientCode} ${combo.clientNameManual || ""} ${item.shortLabel}`);
        }
      });
    }

    // 展開全部專案
    document.getElementById("btnToggleAllProjects").addEventListener("click", () => {
      const sec = document.getElementById("allProjectsSection");
      const btn = document.getElementById("btnToggleAllProjects");
      const opening = sec.classList.contains("hidden");
      sec.classList.toggle("hidden", !opening);
      btn.setAttribute("aria-expanded", String(opening));
      btn.textContent = opening ? "↑ 收合全部專案清單" : "↓ 向下滑動看更多 / 搜尋全部";
      if (opening) sec.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });

    // 專案搜尋與分類頁籤
    document.getElementById("projectSearchInput").addEventListener("input", (e) => {
      state.searchText = e.target.value;
      renderAllProjectsSection();
    });
    document.getElementById("projectCatTabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-cat]");
      if (!btn) return;
      state.selectedCat = btn.dataset.cat;
      renderAllProjectsSection();
    });

    // 點擊任一專案（Top 4 或全部清單）➔ 開啟 2 步抽屜（使用複合鍵區分 ALL 不同分類）
    const onProjectClick = (e) => {
      const btn = e.target.closest("[data-project-key]");
      if (!btn) return;
      openWorkItemSheet(btn.dataset.projectKey);
    };
    const btnSpAll = document.getElementById("btnSpecialAll");
    if (btnSpAll) {
      btnSpAll.addEventListener("click", () => {
        const proj = findSpecialProject("ALL");
        openWorkItemSheet(getProjectKey(proj));
      });
    }
    const btnSpCompany = document.getElementById("btnSpecialCompany");
    if (btnSpCompany) {
      btnSpCompany.addEventListener("click", () => {
        const proj = findSpecialProject("公司");
        openWorkItemSheet(getProjectKey(proj));
      });
    }
    document.getElementById("top4ProjectsGrid").addEventListener("click", onProjectClick);
    document.getElementById("allProjectsList").addEventListener("click", onProjectClick);

    // 今日紀錄編輯按鈕與 Modal
    document.getElementById("todayLogsList").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-edit-log-id]");
      if (!btn) return;
      openEditLogModal(btn.dataset.editLogId);
    });
    document.getElementById("closeEditLogBtn").addEventListener("click", () => {
      document.getElementById("editLogModal").classList.add("hidden");
    });
    document.getElementById("editLogForm").addEventListener("submit", handleEditLogSubmit);
    document.getElementById("btnAskDeleteLog").addEventListener("click", () => {
      document.getElementById("btnAskDeleteLog").classList.add("hidden");
      document.getElementById("deleteConfirmBox").classList.remove("hidden");
    });
    document.getElementById("btnCancelDeleteLog").addEventListener("click", () => {
      document.getElementById("deleteConfirmBox").classList.add("hidden");
      document.getElementById("btnAskDeleteLog").classList.remove("hidden");
    });
    document.getElementById("btnConfirmDeleteLog").addEventListener("click", handleDeleteLogConfirmed);

    // WIP 膠囊點擊恢復
    document.getElementById("wipTray").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-wip-idx]");
      if (!btn) return;
      resumeWipAtIndex(Number(btn.dataset.wipIdx));
    });

    // Bottom Sheet 工作項目選擇 & 微面板
    const onWorkItemClick = (e) => {
      const btn = e.target.closest("[data-work-item]");
      if (!btn) return;
      handleSelectWorkItem(btn.dataset.workItem);
    };
    document.getElementById("sheetTop4Items").addEventListener("click", onWorkItemClick);
    document.getElementById("sheetAll27Items").addEventListener("click", onWorkItemClick);
    document.getElementById("closeWorkItemSheetBtn").addEventListener("click", () => {
      if (!document.getElementById("sheetStepMicro").classList.contains("hidden")) {
        saveMicroDetailsToActive();
      }
      closeWorkItemSheet();
    });
    document.getElementById("btnSaveMicroAndClose").addEventListener("click", () => {
      saveMicroDetailsToActive();
      closeWorkItemSheet();
      showToast("已更新任務備註");
    });
    document.getElementById("microRecentDescChips").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-desc-chip]");
      if (btn) document.getElementById("microDescInput").value = btn.dataset.descChip;
    });
    [
      ["sheetPreManualSelect", "sheetPreManualInput", "sheetPreWorkTypeSelect", "sheetPreCategorySelect", () => state.sheetProject?.clientCode || ""],
      ["microManualNameSelect", "microManualNameInput", "microWorkTypeSelect", "microCategorySelect", () => state.activeTimer?.project?.clientCode || ""],
      ["bfManualNameSelect", "bfManualName", "bfWorkTypeSelect", "bfCategorySelect", () => findProjectByKey(document.getElementById("bfProjectSelect").value)?.clientCode || ""],
      ["intManualNameSelect", "intManualNameInput", "intWorkTypeSelect", "intCategorySelect", () => findProjectByKey(document.getElementById("intProjectSelect").value)?.clientCode || ""],
      ["editManualNameSelect", "editManualNameInput", "editWorkTypeSelect", "editCategorySelect", () => findProjectByKey(document.getElementById("editProjectSelect").value)?.clientCode || ""],
    ].forEach(([selectId, inputId, wtSelectId, catSelectId, codeGetter]) => {
      const sel = document.getElementById(selectId);
      const inp = document.getElementById(inputId);
      if (!sel || !inp) return;
      sel.addEventListener("change", () => {
        if (sel.value === MANUAL_NEW_SENTINEL) {
          inp.value = "";
          inp.classList.remove("hidden");
          inp.focus();
        } else {
          inp.value = sel.value;
          inp.classList.add("hidden");
          // 選到 Master_Projects 既有子項目時自動預填對應之工時屬性與歸屬類別（仍可手動修改）
          if (sel.value) {
            const meta = findSpecialMeta(codeGetter(), sel.value);
            renderWorkTypeAndCategorySelects(wtSelectId, catSelectId, meta.defaultWorkType, meta.clientCategory);
          }
        }
      });
    });

    const editProjSelEl = document.getElementById("editProjectSelect");
    if (editProjSelEl) {
      editProjSelEl.addEventListener("change", (e) => {
        syncManualNameVisibility(e.target.value, "editManualNameWrap");
      });
    }

    // WIP 強制收斂 Modal
    document.getElementById("closeWipModalBtn").addEventListener("click", () => {
      state.pendingNewTaskAfterConverge = null;
      document.getElementById("wipFullModal").classList.add("hidden");
    });
    document.getElementById("wipConvergeList").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-converge-idx]");
      if (!btn) return;
      handleWipConvergeAction(Number(btn.dataset.convergeIdx), btn.dataset.convergeAction);
    });

    // 臨時插單歸屬補選 Modal
    document.getElementById("closeIntModalBtn").addEventListener("click", () => {
      document.getElementById("interruptSettleModal").classList.add("hidden");
    });
    document.getElementById("intProjectSelect").addEventListener("change", (e) => {
      syncManualNameVisibility(e.target.value, "intManualNameWrap");
    });
    document.getElementById("btnConfirmInterruptSettle").addEventListener("click", handleConfirmInterruptSettle);

    // 補登表單
    document.getElementById("bfProjectSelect").addEventListener("change", (e) => {
      syncBackfillProjectTrigger();
      syncManualNameVisibility(e.target.value, "bfManualNameWrap");
      renderBackfillRecentChips(e.target.value);
    });
    document.getElementById("bfProjectTrigger").addEventListener("click", () => {
      const panel = document.getElementById("bfProjectPanel");
      const trigger = document.getElementById("bfProjectTrigger");
      const search = document.getElementById("bfProjectSearch");
      const willOpen = panel.classList.contains("hidden");
      if (willOpen) {
        panel.classList.remove("hidden");
        trigger.setAttribute("aria-expanded", "true");
        search.value = "";
        renderBackfillProjectList("");
        setTimeout(() => search.focus(), 60);
      } else {
        closeBackfillProjectPanel();
      }
    });
    document.getElementById("bfProjectSearch").addEventListener("input", (e) => {
      renderBackfillProjectList(e.target.value);
    });
    document.getElementById("bfProjectList").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-bf-proj-val]");
      if (!btn) return;
      const val = btn.dataset.bfProjVal;
      const sel = document.getElementById("bfProjectSelect");
      sel.value = val;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      closeBackfillProjectPanel();
    });
    document.addEventListener("click", (e) => {
      const wrap = document.getElementById("bfProjectPicker");
      if (wrap && !wrap.contains(e.target)) closeBackfillProjectPanel();
    });
    document.getElementById("bfRecentChips").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-bf-desc]");
      if (btn) document.getElementById("bfDescInput").value = btn.dataset.bfDesc;
    });
    document.getElementById("bfDurationPills").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-mins]");
      if (!btn) return;
      const mins = Number(btn.dataset.mins);
      document.querySelectorAll("#bfDurationPills .pill-btn").forEach((b) => b.classList.toggle("active", b === btn));
      const sMin = hmToMins(document.getElementById("bfStartTime").value);
      if (sMin >= 0) {
        const endTotal = Math.min(23 * 60 + 59, sMin + mins);
        const eh = String(Math.floor(endTotal / 60)).padStart(2, "0");
        const em = String(endTotal % 60).padStart(2, "0");
        document.getElementById("bfEndTime").value = `${eh}:${em}`;
        checkBackfillOverlap();
      }
    });
    ["bfDate", "bfStartTime", "bfEndTime"].forEach((id) => {
      document.getElementById(id).addEventListener("change", checkBackfillOverlap);
    });
    document.getElementById("backfillForm").addEventListener("submit", handleBackfillSubmit);

    // 同步與設定 Modal
    document.getElementById("syncBadgeBtn").addEventListener("click", () => {
      flushSyncQueue();
      fetchBootstrapSilent();
    });
    document.getElementById("btnFlushQueue").addEventListener("click", () => {
      flushSyncQueue();
      fetchBootstrapSilent();
    });
    document.getElementById("openSettingsBtn").addEventListener("click", () => {
      document.getElementById("gasUrlInput").value = state.settings.gasUrl || "";
      document.getElementById("staffNameInput").value = state.settings.staffName || "愷蓁";
      document.getElementById("mockModeToggle").checked = Boolean(state.settings.mockMode);
      document.getElementById("settingsModal").classList.remove("hidden");
    });
    document.getElementById("closeSettingsBtn").addEventListener("click", () => {
      document.getElementById("settingsModal").classList.add("hidden");
    });
    document.getElementById("btnSaveSettings").addEventListener("click", () => {
      const gasUrl = document.getElementById("gasUrlInput").value.trim();
      const staffName = document.getElementById("staffNameInput").value.trim() || "愷蓁";
      const mockMode = document.getElementById("mockModeToggle").checked || !gasUrl;
      state.settings = { gasUrl, staffName, mockMode };
      saveJson(STORAGE_KEYS.SETTINGS, state.settings);
      document.getElementById("settingsModal").classList.add("hidden");
      updateTopbarStatus();
      showToast(mockMode ? "已切換為 Mock 測試模式" : "已儲存 GAS 連線設定，開始同步...");
      fetchBootstrapSilent();
      flushSyncQueue();
    });

    // 網路恢復自動補送離線佇列
    window.addEventListener("online", () => {
      updateTopbarStatus();
      flushSyncQueue();
    });
    window.addEventListener("offline", updateTopbarStatus);
  }

  // ===== 啟動入口 =====
  function boot() {
    ensureInitialCache();
    bindEvents();
    renderAll();

    // 每秒刷新計時器顯示
    setInterval(() => {
      if (state.activeTimer) {
        document.getElementById("timerClock").textContent = formatDurationClock(getActiveElapsedSec(state.activeTimer));
      }
    }, 1000);

    // 註冊 Service Worker（離線快取靜態資源）
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    // 背景靜默同步
    fetchBootstrapSilent();
    flushSyncQueue();
  }

  boot();
})();
