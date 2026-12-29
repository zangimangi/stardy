"use strict";

/* Stardy 統合版（v73）
   - ポモドーロタイマー＋記録。EARTH→NEPTUNE の航路を進む（倍率なし）。到達判定は累計集中時間ベース、表示距離は実距離 km のみ（区間進捗は時間割合を実距離区間に線形割当）
   - タグは基本タグ（勉強/読書/作業/運動・固定）と自作タグの2層制。タイマー画面ではプルダウンでタグ選択のみ行い、追加入力は「終了して記録」のポップアップでのみ行う（読書・勉強はスタート時にタイトルと開始地点だけ入力でき、記録ポップアップに引き継がれる）。引き継ぎはタイトル／学習内容は前回の記録のもの、開始値は前回の終了値、終了値は空で統一する
   - セッション終了後の自動切替は設定でON/OFFできる（既定ON）
   - 航路の全体図は進捗タブに置く。タイマー画面は現在地＋次の天体＋進捗バーのみ
   - 削除済み: スキルツリー/ブースト/SP、デイリー、背景テーマ、レベル/XP/ストリーク */

/* ダブルタップズーム防止（JS併用）:
   CSS の touch-action: manipulation だけでは iOS Safari で止め切れない場合があるため、
   前回 touchend から 300ms 以内の2回目の touchend を preventDefault して、
   続く click（＝ダブルタップズームの引き金）を打ち消す。
   - マルチタッチ（ピンチ中・ピンチ終了直後）は対象外にし、ピンチズームは殺さない。
   - 入力欄・編集可能要素は除外する（ダブルタップでの単語選択など通常操作を残す）。
   - アプリ内にダブルタップを使う機能はなく、全操作は単発タップのみ。
     300ms以内の意図的な連打（例: 月送りの連続タップ）だけ2回目が無効になるが、
     ズーム防止を優先する（間隔を空けたタップは通常どおり効く）。 */
let lastTouchEndAt = 0;
document.addEventListener("touchend", (e) => {
  if (e.touches && e.touches.length > 0) { lastTouchEndAt = 0; return; }
  const target = e.target;
  if (target && target.closest && target.closest("input, textarea, select, [contenteditable]")) {
    lastTouchEndAt = 0;
    return;
  }
  const now = Date.now();
  if (now - lastTouchEndAt <= 300) e.preventDefault();
  lastTouchEndAt = now;
}, { passive: false });

const STORAGE_KEY = "study-quest-v1";
const RING_CIRCUMFERENCE = 553; // 2 * pi * 88

const BUILTIN_TAGS = [
  { id: "builtin-study", name: "勉強", color: "#58a6ff", builtin: "study" },
  { id: "builtin-reading", name: "読書", color: "#e8a13a", builtin: "reading" },
  { id: "builtin-work", name: "作業", color: "#80c69a", builtin: "work" },
  { id: "builtin-exercise", name: "運動", color: "#e0658a", builtin: "exercise" },
];
const NO_TAG = { id: null, name: "タグなし", color: "#6b7680" };

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function defaultState() {
  return {
    version: 2,
    settings: { focusMin: 25, breakMin: 5, sound: true, autoAdvance: true, wakeLock: false },
    tags: [], // 自作タグのみ。基本タグは BUILTIN_TAGS が正
    selectedTagId: null,
    records: [], // {id, date, tagId, durationSec, cycles, endedAt, detail}
  };
}

/* 旧データ（game / daily / bgTheme 等を含む）を防御的に読み込む。
   記録・自作タグ・設定だけを引き継ぎ、削除機能のデータは破棄する。 */
function sanitizeState(parsed) {
  const s = defaultState();
  if (!parsed || typeof parsed !== "object") return s;
  if (parsed.settings && typeof parsed.settings === "object") {
    const f = Number(parsed.settings.focusMin);
    const b = Number(parsed.settings.breakMin);
    if (Number.isFinite(f) && f >= 1 && f <= 300) s.settings.focusMin = Math.floor(f);
    if (Number.isFinite(b) && b >= 1 && b <= 120) s.settings.breakMin = Math.floor(b);
    s.settings.sound = parsed.settings.sound !== false;
    s.settings.autoAdvance = parsed.settings.autoAdvance !== false;
    s.settings.wakeLock = parsed.settings.wakeLock === true;
  }
  if (Array.isArray(parsed.tags)) {
    s.tags = parsed.tags
      .filter((t) => t && typeof t.id === "string" && typeof t.name === "string" && !BUILTIN_TAGS.some((bt) => bt.id === t.id))
      .map((t) => ({ id: t.id, name: t.name, color: typeof t.color === "string" ? t.color : "#4f7cff" }));
  }
  if (Array.isArray(parsed.records)) {
    s.records = parsed.records
      .filter((r) => r && typeof r.date === "string" && Number.isFinite(Number(r.durationSec)))
      .map((r) => ({
        id: typeof r.id === "string" ? r.id : uid(),
        date: r.date,
        tagId: typeof r.tagId === "string" ? r.tagId : null,
        durationSec: Math.max(0, Number(r.durationSec) || 0),
        cycles: Number(r.cycles) || 0,
        endedAt: typeof r.endedAt === "string" ? r.endedAt : null,
        detail: r.detail && typeof r.detail === "object" ? r.detail : null,
      }));
  }
  if (typeof parsed.selectedTagId === "string") s.selectedTagId = parsed.selectedTagId;
  return s;
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    return sanitizeState(JSON.parse(raw));
  } catch {
    return defaultState();
  }
}

let state = loadState();
save();

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

/* ---------- 日付ユーティリティ ---------- */
function fmtDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function todayStr() { return fmtDate(new Date()); }
function parseDate(s) {
  const [y, m, d] = String(s).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function fmtNum(n) { return Math.round(n).toLocaleString("ja-JP"); }
function fmtKm(n) { return fmtNum(n) + "km"; }
function formatDuration(sec) {
  const m = Math.floor(sec / 60);
  const h = Math.floor(m / 60);
  if (h > 0) return `${h}時間${m % 60}分`;
  if (m > 0) return `${m}分`;
  return `${Math.floor(sec)}秒`;
}

/* ---------- タグ ---------- */
function allTags() { return [...BUILTIN_TAGS, ...state.tags]; }
function tagById(id) {
  if (id == null) return NO_TAG;
  return allTags().find((t) => t.id === id) || NO_TAG; // 削除済みタグは「タグなし」に統合
}
function isKnownTagId(id) { return id == null || allTags().some((t) => t.id === id); }
function effectiveTagId(id) { return isKnownTagId(id) ? id : null; }

function recordsOn(dateStr) { return state.records.filter((r) => r.date === dateStr); }

let toastTimer = null;
function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
}

/* ---------- 星間航路（到達判定は累計集中時間ベース、表示は実距離 km のみ） ---------- */
const START_PLACE = { id: "earth", name: "EARTH", km: 0, needMin: 0, color: "#3a7bd5", color2: "#7db3e8", desc: "地球" };
/* km は実距離（表示用）。到達判定は needMin（累計集中時間の必要分）で行い、画面に時間条件は表示しない:
   ISS 7時間=420分 / 月 75時間=4,500分 / 金星 200時間=12,000分 / 火星 400時間=24,000分 /
   水星 700時間=42,000分 / 太陽 1,000時間=60,000分 / 木星 2,500時間=150,000分 /
   土星 5,000時間=300,000分 / 天王星 7,500時間=450,000分 / 海王星 10,000時間=600,000分。
   区間内の進捗は時間ベースの割合を実距離の区間に線形に割り当てて表示する */
const DESTINATIONS = [
  { id: "iss", name: "ISS", km: 400, needMin: 420, color: "#9fd8e8", color2: "#e8f6ff", desc: "国際宇宙ステーション" },
  { id: "moon", name: "MOON", km: 384400, needMin: 4500, color: "#b8bcc9", color2: "#eef0f5", desc: "月" },
  { id: "venus", name: "VENUS", km: 41900000, needMin: 12000, color: "#d9a441", color2: "#f2d492", desc: "金星" },
  { id: "mars", name: "MARS", km: 78300000, needMin: 24000, color: "#c1553b", color2: "#e08a63", desc: "火星" },
  { id: "mercury", name: "MERCURY", km: 91600000, needMin: 42000, color: "#9a8f85", color2: "#c9beb2", desc: "水星" },
  { id: "sun", name: "SUN", km: 149600000, needMin: 60000, color: "#e8760a", color2: "#ffc93a", desc: "太陽" },
  { id: "jupiter", name: "JUPITER", km: 628000000, needMin: 150000, color: "#c89b6d", color2: "#e8d3ae", desc: "木星" },
  { id: "saturn", name: "SATURN", km: 1275000000, needMin: 300000, color: "#cbb26a", color2: "#efe0b0", desc: "土星" },
  { id: "uranus", name: "URANUS", km: 2720000000, needMin: 450000, color: "#5fb8b5", color2: "#a8e0dd", desc: "天王星" },
  { id: "neptune", name: "NEPTUNE", km: 4350000000, needMin: 600000, color: "#3556c9", color2: "#7d9bf0", desc: "海王星" },
];
function totalStudyMinutes() {
  return state.records.reduce((a, r) => a + (r.durationSec || 0), 0) / 60;
}
/* 到達判定は累計集中時間（分）ベース。引数 min は累計集中時間（分） */
function currentPlace(min) {
  let cur = START_PLACE;
  for (const p of DESTINATIONS) if (min >= p.needMin) cur = p;
  return cur;
}
function nextPlace(min) { return DESTINATIONS.find((p) => min < p.needMin) || null; }
/* 区間（現在地→次の天体）内の時間進捗割合 frac を、実距離の区間に線形に割り当てた表示位置 km を返す */
function segmentProgress(min) {
  const cur = currentPlace(min);
  const next = nextPlace(min);
  if (!next) return { cur, next: null, frac: 1, displayKm: cur.km };
  const frac = Math.min(1, Math.max(0, (min - cur.needMin) / (next.needMin - cur.needMin)));
  return { cur, next, frac, displayKm: cur.km + (next.km - cur.km) * frac };
}

function routeOrbHtml(p) {
  if (p.id === "iss") {
    return `<span class="route-orb iss" aria-hidden="true"><svg viewBox="-16 -8 32 16"><rect x="-15" y="-4" width="10" height="8" rx="1" class="iss-panel"/><rect x="5" y="-4" width="10" height="8" rx="1" class="iss-panel"/><rect x="-5" y="-2.6" width="10" height="5.2" rx="2.4" class="iss-body"/></svg></span>`;
  }
  return `<span class="route-orb" style="--orb:${p.color};--orb2:${p.color2}" aria-hidden="true"></span>`;
}
function routeRowHtml(p, min, prog) {
  const reached = min >= p.needMin;
  const isCurrent = prog.cur.id === p.id;
  const isNext = !!prog.next && prog.next.id === p.id;
  const cls = ["route-row", reached ? "reached" : "ahead", isCurrent ? "current" : "", isNext ? "next" : ""].join(" ");
  const right = isCurrent ? "現在地"
    : isNext ? `進行 ${Math.floor(prog.frac * 100)}%（${fmtKm(prog.displayKm)} / ${fmtKm(p.km)}）`
    : reached ? "到達" : fmtKm(p.km);
  return `<div class="${cls}">${routeOrbHtml(p)}<span class="route-name">${p.name}</span><span class="route-desc">${esc(p.desc)}</span><span class="route-right">${right}</span></div>`;
}
function progressSummaryHtml(min) {
  const prog = segmentProgress(min);
  if (prog.next) {
    const pct = Math.floor(prog.frac * 100);
    return `<div class="progress-line"><span>${prog.cur.name} → ${prog.next.name}</span><span>進行 ${pct}%（${fmtKm(prog.displayKm)} / ${fmtKm(prog.next.km)}）</span></div>` +
      `<div class="progress-bar"><span style="width:${Math.min(100, prog.frac * 100)}%"></span></div>`;
  }
  return `<div class="progress-line"><span>${prog.cur.name}</span><span>全天体に到達（${fmtKm(prog.displayKm)}）</span></div><div class="progress-bar"><span style="width:100%"></span></div>`;
}
function renderProgress() {
  const min = totalStudyMinutes();
  const prog = segmentProgress(min);
  const html = progressSummaryHtml(min);
  document.getElementById("progressSummary").innerHTML = html;
  document.getElementById("routeTabSummary").innerHTML = html;
  const all = [START_PLACE, ...DESTINATIONS];
  document.getElementById("routeFull").innerHTML = all.map((p) => routeRowHtml(p, min, prog)).join("");
}

/* ---------- 記録の補助入力 ---------- */
/* 記録の補助情報を「ラベル＋値」の行リストで返す（値がある項目だけ） */
function detailLines(r) {
  const d = r.detail;
  if (!d) return [];
  const lines = [];
  const add = (label, value) => { if (value) lines.push({ label, value: String(value) }); };
  if (d.type === "study") {
    add("学習内容", d.content);
    if (d.from || d.to) lines.push({ label: "範囲", value: `${d.from || ""} → ${d.to || ""}` });
    add("メモ", d.memo);
  } else if (d.type === "reading") {
    add("本", d.title);
    if (d.startPage != null && d.endPage != null) {
      lines.push({ label: "ページ", value: `p.${d.startPage} → p.${d.endPage}（${Math.max(0, d.endPage - d.startPage + 1)}ページ）` });
    } else if (d.pages != null) {
      lines.push({ label: "ページ", value: `${d.pages}ページ` });
    }
    add("メモ", d.memo);
  } else if (d.type === "work") {
    add("作業記録", d.record);
    add("メモ", d.memo);
  } else if (d.type === "exercise") {
    add("種目", d.kind);
    add("内容", d.content);
    add("メモ", d.memo);
  } else {
    add("メモ", d.memo);
  }
  return lines;
}
function readingPagesTotal(records) {
  return records.reduce((sum, r) => {
    const d = r.detail;
    if (!d || d.type !== "reading") return sum;
    if (d.startPage != null && d.endPage != null) return sum + Math.max(0, d.endPage - d.startPage + 1);
    return sum + (Number(d.pages) || 0);
  }, 0);
}
function pastValues(type, key) {
  const seen = [];
  for (let i = state.records.length - 1; i >= 0; i--) {
    const d = state.records[i].detail;
    const v = d && d.type === type ? d[key] : "";
    if (v && !seen.includes(v)) seen.push(v);
  }
  return seen;
}
/* 引き継ぎ用: 条件に合う最新の記録の補助入力を返す（タイトル・学習内容の一致は問わない） */
function latestDetailWhere(pred) {
  const sorted = [...state.records].sort((a, b) => String(a.endedAt || "").localeCompare(String(b.endedAt || "")));
  for (let i = sorted.length - 1; i >= 0; i--) {
    const d = sorted[i].detail;
    if (d && pred(d)) return d;
  }
  return null;
}
function lastReadingEndPage() {
  const d = latestDetailWhere((d) => d.type === "reading" && d.endPage != null);
  return d ? d.endPage : null;
}
function latestReadingTitle() {
  const d = latestDetailWhere((d) => d.type === "reading" && !!d.title);
  return d ? d.title : null;
}
function lastStudyTo() {
  const d = latestDetailWhere((d) => d.type === "study" && !!d.to);
  return d ? d.to : null;
}
function latestStudyContent() {
  const d = latestDetailWhere((d) => d.type === "study" && !!d.content);
  return d ? d.content : null;
}

/* ---------- タイマー ---------- */
const timer = {
  phase: "focus", // "focus" | "break"
  running: false,
  started: false,
  phaseTotalSec: state.settings.focusMin * 60,
  remainingSec: state.settings.focusMin * 60,
  endsAt: null,
  sessionFocusSec: 0,
  cycles: 0,
};
function phaseMinutes(phase) { return phase === "focus" ? state.settings.focusMin : state.settings.breakMin; }
function currentRemaining() {
  if (timer.running && timer.endsAt) return Math.max(0, Math.round((timer.endsAt - Date.now()) / 1000));
  return timer.remainingSec;
}
function currentSessionFocusSec() {
  let total = timer.sessionFocusSec;
  if (timer.started && timer.phase === "focus") total += timer.phaseTotalSec - currentRemaining();
  return Math.max(0, Math.floor(total));
}
let sessionStart = null; // スタート時ポップアップで確定した入力 {tagId, kind, value: 開始値, title: タイトル／学習内容}
function resetTimer() {
  stopAlarm();
  sessionStart = null;
  timer.phase = "focus";
  timer.running = false;
  timer.started = false;
  timer.phaseTotalSec = phaseMinutes("focus") * 60;
  timer.remainingSec = timer.phaseTotalSec;
  timer.endsAt = null;
  timer.sessionFocusSec = 0;
  timer.cycles = 0;
  renderTimer();
  updateWakeLock();
}
let audioCtx = null;
function ensureAudio() {
  /* iOSではユーザー操作の中で生成／再開しないと、終了時にAudioContextが
     suspendedのまま鳴らないことがあるため、スタート操作時に呼ぶ */
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
  } catch { /* 音が出ない環境では無視 */ }
}
function playBeepPattern() {
  if (!state.settings.sound || !audioCtx) return;
  try {
    if (audioCtx.state === "suspended") audioCtx.resume();
    const t = audioCtx.currentTime;
    /* 指定パターン「ピッピ ピピピ ピピピ」：短い単音を 2回→間→3回→間→3回。
       従来（2音×1回・約0.5秒・音量0.12）より長く大きくする */
    const groups = [2, 3, 3];
    let offset = 0;
    groups.forEach((count, gi) => {
      for (let i = 0; i < count; i++) {
        const at = t + offset + i * 0.17;
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = "square";
        osc.frequency.value = 1568;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.18, at + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.11);
        osc.connect(gain).connect(audioCtx.destination);
        osc.start(at);
        osc.stop(at + 0.13);
      }
      offset += count * 0.17 + (gi < groups.length - 1 ? 0.34 : 0);
    });
  } catch { /* 音が出ない環境では無視 */ }
}
let alarmTimer = null;
function stopAlarm() {
  if (alarmTimer) { clearInterval(alarmTimer); alarmTimer = null; }
}
function vibrateAlarm() {
  try { navigator.vibrate && navigator.vibrate([180, 80, 180, 80, 300]); } catch { /* 非対応では無視 */ }
}
function beep() {
  if (!state.settings.sound) return;
  ensureAudio();
  playBeepPattern();
  vibrateAlarm();
  /* 1回で気づけないことが多いため、画面に触れるまで最大5回（約3秒間隔）繰り返す。
     自動切替ONで次フェーズが始まっていても繰り返す */
  stopAlarm();
  let repeats = 0;
  alarmTimer = setInterval(() => {
    repeats += 1;
    if (repeats >= 5) { stopAlarm(); return; }
    playBeepPattern();
    vibrateAlarm();
  }, 3000);
}
document.addEventListener("pointerdown", stopAlarm);
/* ---------- 画面スリープ防止（Screen Wake Lock） ---------- */
let wakeLockSentinel = null;
let wakeLockFailed = false; // 取得に失敗したら、開始し直し／再表示までは再試行しない
async function updateWakeLock() {
  const want = state.settings.wakeLock && timer.running && "wakeLock" in navigator && !wakeLockFailed;
  if (want && !wakeLockSentinel) {
    try {
      wakeLockSentinel = await navigator.wakeLock.request("screen");
      wakeLockSentinel.addEventListener("release", () => { wakeLockSentinel = null; });
    } catch {
      // 非対応・非表示などでは取得できない。タイマー動作には影響させない
      wakeLockSentinel = null;
      wakeLockFailed = true;
    }
  } else if (!want && wakeLockSentinel) {
    try { await wakeLockSentinel.release(); } catch { /* 解放済みなら無視 */ }
    wakeLockSentinel = null;
  }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && timer.running && state.settings.wakeLock) {
    wakeLockFailed = false;
    updateWakeLock();
  }
});

function tick() {
  if (!timer.running) return;
  let remaining = currentRemaining();
  let guard = 0;
  while (remaining <= 0 && guard++ < 100) {
    if (timer.phase === "focus") {
      timer.sessionFocusSec += timer.phaseTotalSec;
      timer.cycles += 1;
    }
    beep();
    timer.phase = timer.phase === "focus" ? "break" : "focus";
    timer.phaseTotalSec = phaseMinutes(timer.phase) * 60;
    if (!state.settings.autoAdvance) {
      // 自動切替OFF: 終了音だけ鳴らし、次フェーズを用意してその場で停止する（開始は手動）
      timer.running = false;
      timer.endsAt = null;
      timer.remainingSec = timer.phaseTotalSec;
      renderTimer();
      updateWakeLock();
      return;
    }
    timer.endsAt += timer.phaseTotalSec * 1000;
    remaining = Math.max(0, Math.round((timer.endsAt - Date.now()) / 1000));
  }
  timer.remainingSec = remaining;
  renderTimer();
}
function renderTimer() {
  const remaining = timer.running ? currentRemaining() : timer.remainingSec;
  const mm = String(Math.floor(remaining / 60)).padStart(2, "0");
  const ss = String(remaining % 60).padStart(2, "0");
  document.getElementById("timeLabel").textContent = `${mm}:${ss}`;
  const phaseEl = document.getElementById("phaseLabel");
  phaseEl.textContent = timer.phase === "focus" ? "集中" : "休憩";
  phaseEl.classList.toggle("break", timer.phase === "break");
  const ratio = timer.phaseTotalSec > 0 ? remaining / timer.phaseTotalSec : 0;
  const ring = document.getElementById("ringFg");
  ring.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - ratio));
  ring.classList.toggle("break", timer.phase === "break");
  document.getElementById("startPauseBtn").textContent = timer.running ? "一時停止" : timer.started ? "再開" : "スタート";
  document.getElementById("finishBtn").disabled = !timer.started;
  document.title = timer.started ? `${mm}:${ss} ${timer.phase === "focus" ? "集中" : "休憩"} | Stardy` : "Stardy | 集中管理アプリ";
}
function startTimer() {
  ensureAudio();
  stopAlarm();
  timer.started = true;
  timer.running = true;
  timer.endsAt = Date.now() + timer.remainingSec * 1000;
  wakeLockFailed = false;
  renderTimer();
  updateWakeLock();
}
function kindOfTag(id) {
  if (id == null) return "plain";
  return tagById(id).builtin || "plain";
}
document.getElementById("startPauseBtn").addEventListener("click", () => {
  if (timer.running) {
    timer.remainingSec = currentRemaining();
    timer.running = false;
    timer.endsAt = null;
    renderTimer();
    updateWakeLock();
    return;
  }
  /* 新規開始のときだけ、読書・勉強は開始地点の入力ポップアップを出す（再開時は出さない） */
  if (!timer.started) {
    const kind = kindOfTag(effectiveTagId(state.selectedTagId));
    if (kind === "reading" || kind === "study") { openStartModal(kind); return; }
  }
  startTimer();
});

/* ---------- スタート時の開始地点入力（読書・勉強のみ） ---------- */
let startModalKind = null;
function openStartModal(kind) {
  startModalKind = kind;
  fillDatalists();
  document.getElementById("startFieldReading").classList.toggle("hidden", kind !== "reading");
  document.getElementById("startFieldStudy").classList.toggle("hidden", kind !== "study");
  /* 引き継ぎ: タイトル／学習内容は前回の記録のもの、開始値は前回の終了値を入れた状態で開く */
  if (kind === "reading") {
    const title = latestReadingTitle();
    document.getElementById("startReadingTitle").value = title != null ? title : "";
    const last = lastReadingEndPage();
    document.getElementById("startReadingPage").value = last != null ? String(last) : "";
  } else {
    const content = latestStudyContent();
    document.getElementById("startStudyContent").value = content != null ? content : "";
    const last = lastStudyTo();
    document.getElementById("startStudyPoint").value = last != null ? last : "";
  }
  document.getElementById("startModal").classList.remove("hidden");
}
function closeStartModal() { document.getElementById("startModal").classList.add("hidden"); }
document.getElementById("startModalOkBtn").addEventListener("click", () => {
  const value = startModalKind === "reading"
    ? document.getElementById("startReadingPage").value
    : document.getElementById("startStudyPoint").value;
  const title = startModalKind === "reading"
    ? document.getElementById("startReadingTitle").value.trim()
    : document.getElementById("startStudyContent").value.trim();
  sessionStart = { tagId: effectiveTagId(state.selectedTagId), kind: startModalKind, value, title };
  closeStartModal();
  startTimer();
});
document.getElementById("startModalCancelBtn").addEventListener("click", closeStartModal);
document.getElementById("startModalCloseBtn").addEventListener("click", closeStartModal);
document.getElementById("resetBtn").addEventListener("click", resetTimer);
function bindMinuteInput(id, key) {
  document.getElementById(id).addEventListener("change", (e) => {
    const v = Math.floor(Number(e.target.value));
    const max = key === "focusMin" ? 300 : 120;
    if (Number.isFinite(v) && v >= 1 && v <= max) {
      state.settings[key] = v;
      save();
      if (!timer.started) resetTimer();
    }
    e.target.value = state.settings[key];
  });
}
bindMinuteInput("focusMin", "focusMin");
bindMinuteInput("breakMin", "breakMin");

/* ---------- 終了して記録 ---------- */
let pendingRecord = null; // {totalSec, cycles}
let pendingTagId = null;

document.getElementById("finishBtn").addEventListener("click", () => {
  const totalSec = currentSessionFocusSec();
  if (totalSec <= 0) { toast("集中時間がまだありません"); return; }
  pendingRecord = { totalSec, cycles: timer.cycles };
  pendingTagId = isKnownTagId(state.selectedTagId) ? state.selectedTagId : null;
  openTagModal();
});
function openTagModal() {
  document.getElementById("tagModalSummary").textContent = `集中 ${formatDuration(pendingRecord.totalSec)} を記録します`;
  renderTagChips();
  fillDatalists();
  clearDetailForms();
  syncDetailForm();
  document.getElementById("tagModal").classList.remove("hidden");
}
/* スタート時ポップアップで確定した入力を、記録ポップアップへ優先して入れる（同じタグのときだけ）。
   スタート時に入力した値がある欄だけを上書きし、空だった欄は prefillLatestDetail の引き継ぎのままにする */
function applySessionStart() {
  if (!sessionStart || sessionStart.tagId !== pendingTagId) return;
  if (sessionStart.kind === "reading" && selectedKind() === "reading") {
    if (sessionStart.title) document.getElementById("readingTitle").value = sessionStart.title;
    if (sessionStart.value) {
      document.getElementById("readingStart").value = sessionStart.value;
      updateReadingPages();
    }
  } else if (sessionStart.kind === "study" && selectedKind() === "study") {
    if (sessionStart.title) document.getElementById("studyContent").value = sessionStart.title;
    if (sessionStart.value) document.getElementById("studyFrom").value = sessionStart.value;
  }
}
function closeTagModal() { document.getElementById("tagModal").classList.add("hidden"); }
function fillDatalists() {
  const study = pastValues("study", "content").map((v) => `<option value="${esc(v)}">`).join("");
  const reading = pastValues("reading", "title").map((v) => `<option value="${esc(v)}">`).join("");
  const exercise = pastValues("exercise", "kind").map((v) => `<option value="${esc(v)}">`).join("");
  document.getElementById("studyContentList").innerHTML = study;
  document.getElementById("readingTitleList").innerHTML = reading;
  document.getElementById("exerciseKindList").innerHTML = exercise;
}
function clearDetailForms() {
  for (const id of ["studyContent", "studyFrom", "studyTo", "studyMemo", "readingTitle", "readingMemo", "workRecord", "workMemo", "exerciseKind", "exerciseContent", "exerciseMemo", "plainMemo"]) {
    document.getElementById(id).value = "";
  }
  document.getElementById("readingStart").value = "";
  document.getElementById("readingEnd").value = "";
  document.getElementById("readingPages").textContent = "";
}
function renderTagChips() {
  const wrap = document.getElementById("tagModalChips");
  const chips = [...allTags(), NO_TAG];
  wrap.innerHTML = chips.map((t) => {
    const sel = pendingTagId === t.id;
    return `<button type="button" class="tag-chip ${sel ? "selected" : ""}" data-tag-id="${t.id ?? ""}" role="radio" aria-checked="${sel}"><span class="tag-dot" style="background:${t.color}"></span>${esc(t.name)}</button>`;
  }).join("");
  wrap.querySelectorAll(".tag-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      pendingTagId = btn.dataset.tagId === "" ? null : btn.dataset.tagId;
      renderTagChips();
      syncDetailForm();
    });
  });
}
function selectedKind() {
  if (pendingTagId == null) return "plain";
  return tagById(pendingTagId).builtin || "plain";
}
function syncDetailForm() {
  const kind = selectedKind();
  document.getElementById("detailStudy").classList.toggle("hidden", kind !== "study");
  document.getElementById("detailReading").classList.toggle("hidden", kind !== "reading");
  document.getElementById("detailWork").classList.toggle("hidden", kind !== "work");
  document.getElementById("detailExercise").classList.toggle("hidden", kind !== "exercise");
  document.getElementById("detailPlain").classList.toggle("hidden", kind !== "plain");
  prefillLatestDetail(kind);
  applySessionStart();
}
function updateReadingPages(startId = "readingStart", endId = "readingEnd", noteId = "readingPages") {
  const s = document.getElementById(startId).value;
  const e = document.getElementById(endId).value;
  const el = document.getElementById(noteId);
  el.textContent = s !== "" && e !== "" && Number(e) >= Number(s) ? `読んだページ数: ${Number(e) - Number(s) + 1}ページ` : "";
}
/* 続き補助: 最新の読書記録の終了ページを開始ページにそのまま入れる（タイトルの一致は問わず、開始ページが空のときだけ） */
function applyReadingContinuation() {
  const startEl = document.getElementById("readingStart");
  if (startEl.value !== "") return;
  const last = lastReadingEndPage();
  if (last != null) {
    startEl.value = String(last);
    updateReadingPages();
  }
}
/* 続き補助（勉強）: 最新の勉強記録の終了点を開始点にそのまま入れる（学習内容の一致は問わず、開始点が空のときだけ） */
function applyStudyContinuation() {
  const fromEl = document.getElementById("studyFrom");
  if (fromEl.value !== "") return;
  const last = lastStudyTo();
  if (last != null) fromEl.value = last;
}
/* ポップアップを開いた時・タグを切り替えた時、タイトル／学習内容と開始値に最新の記録の値を初期値として入れる（入力済みの欄は上書きしない） */
function prefillLatestDetail(kind) {
  if (kind === "reading") {
    const titleEl = document.getElementById("readingTitle");
    if (titleEl.value === "") { const t = latestReadingTitle(); if (t) titleEl.value = t; }
    applyReadingContinuation();
  } else if (kind === "study") {
    const contentEl = document.getElementById("studyContent");
    if (contentEl.value === "") { const c = latestStudyContent(); if (c) contentEl.value = c; }
    applyStudyContinuation();
  }
}
document.getElementById("readingStart").addEventListener("input", () => updateReadingPages());
document.getElementById("readingEnd").addEventListener("input", () => updateReadingPages());
/* 引き継ぎは change（フォーカスを外した時）だけだと候補選択や入力直後に発動しないため、input（入力・候補選択のたびに発火）でも発動させる。空のときだけ入るので二重発火しても上書きしない */
document.getElementById("readingTitle").addEventListener("input", applyReadingContinuation);
document.getElementById("readingTitle").addEventListener("change", applyReadingContinuation);
document.getElementById("studyContent").addEventListener("input", applyStudyContinuation);
document.getElementById("studyContent").addEventListener("change", applyStudyContinuation);
function buildDetail() {
  const kind = selectedKind();
  const val = (id) => document.getElementById(id).value.trim();
  if (kind === "study") {
    const d = { type: "study", content: val("studyContent"), from: val("studyFrom"), to: val("studyTo"), memo: val("studyMemo") };
    return d.content || d.from || d.to || d.memo ? d : null;
  }
  if (kind === "reading") {
    const s = document.getElementById("readingStart").value;
    const e = document.getElementById("readingEnd").value;
    const d = {
      type: "reading",
      title: val("readingTitle"),
      startPage: s === "" ? null : Math.max(0, Math.floor(Number(s))),
      endPage: e === "" ? null : Math.max(0, Math.floor(Number(e))),
      pages: null,
      memo: val("readingMemo"),
    };
    if (d.startPage != null && d.endPage != null && d.endPage >= d.startPage) d.pages = d.endPage - d.startPage + 1;
    return d.title || d.startPage != null || d.endPage != null || d.memo ? d : null;
  }
  if (kind === "work") {
    const d = { type: "work", record: val("workRecord"), memo: val("workMemo") };
    return d.record || d.memo ? d : null;
  }
  if (kind === "exercise") {
    const d = { type: "exercise", kind: val("exerciseKind"), content: val("exerciseContent"), memo: val("exerciseMemo") };
    return d.kind || d.content || d.memo ? d : null;
  }
  const memo = val("plainMemo");
  return memo ? { type: "plain", memo } : null;
}
document.getElementById("tagModalRecordBtn").addEventListener("click", () => {
  if (!pendingRecord) return;
  state.records.push({
    id: uid(),
    date: todayStr(),
    tagId: pendingTagId,
    durationSec: pendingRecord.totalSec,
    cycles: pendingRecord.cycles,
    endedAt: new Date().toISOString(),
    detail: buildDetail(),
  });
  state.selectedTagId = pendingTagId;
  save();
  pendingRecord = null;
  closeTagModal();
  resetTimer();
  renderProgress();
  renderStats();
  renderPreTagSelect();
  toast("記録しました");
});
document.getElementById("tagModalCancelBtn").addEventListener("click", closeTagModal);
document.getElementById("tagModalCloseBtn").addEventListener("click", closeTagModal);
document.getElementById("tagModalForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = document.getElementById("tagModalNewName").value.trim();
  if (!name) return;
  const tag = { id: uid(), name, color: document.getElementById("tagModalNewColor").value };
  state.tags.push(tag);
  save();
  pendingTagId = tag.id;
  document.getElementById("tagModalNewName").value = "";
  renderTagChips();
  syncDetailForm();
  renderTagManage();
  renderPreTagSelect();
});

/* ---------- 開始前のタグ選択（タイマー画面のプルダウン） ---------- */
/* タイマー画面ではタグ選択のみ。追加入力は記録ポップアップでのみ行う */
function renderPreTagSelect() {
  const sel = document.getElementById("preTagSelect");
  const selected = effectiveTagId(state.selectedTagId);
  sel.innerHTML = allTags().map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join("") +
    `<option value="">${NO_TAG.name}</option>`;
  sel.value = selected == null ? "" : selected;
}
document.getElementById("preTagSelect").addEventListener("change", (e) => {
  state.selectedTagId = e.target.value === "" ? null : e.target.value;
  save();
});

/* ---------- アプリに追加（手順ガイド） ---------- */
function isStandalone() {
  return (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || window.navigator.standalone === true;
}
function initInstallUi() {
  if (isStandalone()) {
    document.getElementById("installBtn").classList.add("hidden");
    document.getElementById("installDoneNote").classList.remove("hidden");
  }
}
document.getElementById("installBtn").addEventListener("click", () => {
  document.getElementById("installModal").classList.remove("hidden");
});
document.getElementById("installCloseBtn").addEventListener("click", () => {
  document.getElementById("installModal").classList.add("hidden");
});
document.getElementById("installOkBtn").addEventListener("click", () => {
  document.getElementById("installModal").classList.add("hidden");
});

/* ---------- 更新（バージョン確認＋再読み込み） ---------- */
document.getElementById("refreshBtn").addEventListener("click", async () => {
  try {
    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) await reg.update();
    }
  } catch { /* 更新確認に失敗しても再読み込みは行う */ }
  location.reload();
});

/* ---------- 統計 ---------- */
let statsMonth = (() => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() }; })();
let selectedDay = todayStr();

function monthRecords(y, m) {
  return state.records.filter((r) => {
    const d = parseDate(r.date);
    return d.getFullYear() === y && d.getMonth() === m;
  });
}
function renderStats() {
  const { y, m } = statsMonth;
  document.getElementById("monthTitle").textContent = `${y}年${m + 1}月`;
  const recs = monthRecords(y, m);
  const totalSec = recs.reduce((a, r) => a + r.durationSec, 0);
  const days = new Set(recs.map((r) => r.date)).size;
  const avg = days ? totalSec / days : 0;
  document.getElementById("monthSummary").innerHTML = [
    ["合計時間", formatDuration(totalSec)],
    ["合計日数", `${days}日`],
    ["平均時間", formatDuration(avg)],
  ].map(([k, v]) => `<div class="summary-item"><span class="summary-value">${v}</span><span class="summary-label">${k}</span></div>`).join("");

  const filter = document.getElementById("statsTagFilter");
  const prev = filter.value;
  filter.innerHTML = `<option value="">すべて</option>` +
    allTags().map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join("") +
    `<option value="__none">タグなし</option>`;
  filter.value = [...filter.options].some((o) => o.value === prev) ? prev : "";
  const filterVal = filter.value;
  const matches = (r) => {
    if (filterVal === "") return true;
    if (filterVal === "__none") return effectiveTagId(r.tagId) == null;
    return effectiveTagId(r.tagId) === filterVal;
  };
  const filtered = recs.filter(matches);

  const cum = document.getElementById("tagCumulative");
  if (filterVal === "builtin-reading") {
    cum.textContent = `読書の合計: ${formatDuration(filtered.reduce((a, r) => a + r.durationSec, 0))} ／ ${readingPagesTotal(filtered)}ページ`;
  } else if (filterVal) {
    cum.textContent = `合計: ${formatDuration(filtered.reduce((a, r) => a + r.durationSec, 0))}`;
  } else {
    cum.textContent = "";
  }

  renderCharts(y, m, filtered, filterVal);
  renderCalendar(y, m, filtered);
  renderDayDetail();
}
/* グラフのY軸スケール。データがない月でも軸と目盛りラベルを描くため、最大値が0なら30分を仮の上限にする */
const EMPTY_AXIS_MAX_SEC = 1800;
function chartAxisMax(maxSec) { return maxSec > 0 ? maxSec : EMPTY_AXIS_MAX_SEC; }
/* 複合折れ線グラフ（SVG）。seriesList は {series, color} の配列で、タグごとの線を1つのグラフに重ねる。塗りつぶしはしない */
function multiLineChartSvg(seriesList, axisMax, daysInMonth) {
  const W = daysInMonth * 10, H = 100, base = H - 4;
  const x = (i) => (i + 0.5) * 10;
  const y = (sec) => base - (sec / axisMax) * (H - 10);
  let inner = `<line x1="0" y1="${base}" x2="${W}" y2="${base}" stroke="#29343a" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
  for (const { series, color } of seriesList) {
    const pts = series.map((s, i) => `${x(i)},${y(s).toFixed(1)}`).join(" ");
    inner += `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/>`;
  }
  return `<svg class="line-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${inner}</svg>`;
}
function chartBlockHtml(seriesList, maxSec, daysInMonth) {
  const axisMax = chartAxisMax(maxSec);
  const yAxis = [1, 0.5, 0].map((f) => `<span>${fmtNum((axisMax / 60) * f)}分</span>`).join("");
  const cols = Array.from({ length: daysInMonth }, (_, i) =>
    `<button type="button" class="chart-col" data-day="${i + 1}" aria-label="${i + 1}日"></button>`).join("");
  const labels = [5, 10, 15, 20, 25, 30].filter((d) => d <= daysInMonth)
    .map((d) => `<span class="chart-xlabel" style="left:${(((d - 0.5) / daysInMonth) * 100).toFixed(2)}%">${d}</span>`).join("");
  return `<div class="chart-block">
    <div class="graph-frame">
      <div class="graph-yaxis" aria-hidden="true">${yAxis}</div>
      <div class="chart-plot">${multiLineChartSvg(seriesList, axisMax, daysInMonth)}<div class="chart-cols">${cols}</div><div class="chart-xlabels">${labels}</div><div id="graphTooltip" class="graph-tooltip hidden"></div></div>
    </div>
  </div>`;
}
let graphTipTimer = null;
/* 内訳ポップアップはグラフ内（.chart-plot）の絶対配置で、触れた日の点の近くに出す。
   anchor = {xPct: 日の列の中心位置（%）, yPx: その日の最大値の点の縦位置（px）}。
   端でははみ出さないよう横方向を反転し、点が上端に近いときは点の下に出す */
function showGraphTooltip(map, anchor, dateLabel) {
  const tip = document.getElementById("graphTooltip");
  if (graphTipTimer) { clearTimeout(graphTipTimer); graphTipTimer = null; }
  if (!tip) return;
  if (!map || map.size === 0) { tip.classList.add("hidden"); return; }
  tip.innerHTML = (dateLabel ? `<span class="tip-row tip-date">${esc(dateLabel)}</span>` : "") + [...map.entries()].map(([tagId, sec]) =>
    `<span class="tip-row"><span class="tag-dot" style="background:${tagById(tagId).color}"></span>${esc(tagById(tagId).name)} ${formatDuration(sec)}</span>`).join("");
  if (anchor) {
    const tx = anchor.xPct < 18 ? "-4px" : anchor.xPct > 82 ? "calc(-100% + 4px)" : "-50%";
    const ty = anchor.yPx < 64 ? "12px" : "calc(-100% - 8px)";
    tip.style.left = `${anchor.xPct}%`;
    tip.style.top = `${anchor.yPx}px`;
    tip.style.transform = `translate(${tx}, ${ty})`;
  }
  tip.classList.remove("hidden");
  graphTipTimer = setTimeout(() => { tip.classList.add("hidden"); graphTipTimer = null; }, 3000);
}
function renderCharts(y, m, recs, filterVal) {
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  /* 日ごと × タグごとの秒数 */
  const byDay = new Map();
  for (const r of recs) {
    const d = parseDate(r.date).getDate();
    if (!byDay.has(d)) byDay.set(d, new Map());
    const key = effectiveTagId(r.tagId);
    byDay.get(d).set(key, (byDay.get(d).get(key) || 0) + r.durationSec);
  }
  const tagOrder = [...allTags().map((t) => t.id), null];
  const groups = new Map();
  for (const r of recs) {
    const key = effectiveTagId(r.tagId);
    if (!groups.has(key)) groups.set(key, new Array(daysInMonth).fill(0));
    groups.get(key)[parseDate(r.date).getDate() - 1] += r.durationSec;
  }
  const orderedKeys = tagOrder.filter((k) => groups.has(k));
  let maxSec = 0;
  for (const key of orderedKeys) for (const s of groups.get(key)) if (s > maxSec) maxSec = s;

  /* タグごとの線を1つのグラフに複合する（フィルター時は recs 自体が絞られているので、そのタグの線だけになる） */
  const seriesList = orderedKeys.map((key) => ({ series: groups.get(key), color: tagById(key).color }));
  const area = document.getElementById("tagCharts");
  area.innerHTML = chartBlockHtml(seriesList, maxSec, daysInMonth);
  /* ポップアップのアンカー: x は日の列の中心（%）、y はその日の最大値の点の位置。
     SVG は viewBox 高さ100 を 132px で描くため、y座標は 1.32 倍して px に直す */
  const axisMax = chartAxisMax(maxSec);
  const anchorFor = (day) => {
    const map = byDay.get(day);
    const dayMax = map ? Math.max(...map.values()) : 0;
    return { xPct: ((day - 0.5) / daysInMonth) * 100, yPx: (96 - (dayMax / axisMax) * 90) * 1.32 };
  };
  area.querySelectorAll(".chart-col").forEach((btn) => {
    const day = Number(btn.dataset.day);
    const dateLabel = `${m + 1}月${day}日`;
    btn.addEventListener("mouseenter", () => showGraphTooltip(byDay.get(day), anchorFor(day), dateLabel));
    /* タッチ操作ではホバーが効かないため、touchstart でも明示的にポップアップを出す。
       preventDefault はしないので、続く click で日別詳細の切替も従来どおり成立し、
       click 側の表示で3秒タイマーが数え直される */
    btn.addEventListener("touchstart", () => showGraphTooltip(byDay.get(day), anchorFor(day), dateLabel), { passive: true });
    btn.addEventListener("click", () => {
      selectedDay = fmtDate(new Date(y, m, day));
      renderDayDetail();
      showGraphTooltip(byDay.get(day), anchorFor(day), dateLabel);
    });
  });
  document.getElementById("tagLegend").innerHTML = orderedKeys
    .map((tagId) => `<span class="legend-item"><span class="tag-dot" style="background:${tagById(tagId).color}"></span>${esc(tagById(tagId).name)}</span>`).join("");
}
function renderCalendar(y, m, recs) {
  const cal = document.getElementById("calendar");
  const firstDow = new Date(y, m, 1).getDay();
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const byDay = new Map();
  for (const r of recs) {
    const d = parseDate(r.date).getDate();
    byDay.set(d, (byDay.get(d) || 0) + r.durationSec);
  }
  let html = "";
  for (let i = 0; i < firstDow; i++) html += `<span class="cal-cell blank"></span>`;
  for (let d = 1; d <= daysInMonth; d++) {
    const ds = fmtDate(new Date(y, m, d));
    const sec = byDay.get(d) || 0;
    html += `<button type="button" class="cal-cell ${ds === selectedDay ? "selected" : ""} ${ds === todayStr() ? "today" : ""}" data-day="${d}"><span class="cal-day">${d}</span>${sec ? `<span class="cal-min">${Math.round(sec / 60)}分</span>` : ""}</button>`;
  }
  cal.innerHTML = html;
  cal.querySelectorAll(".cal-cell[data-day]").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedDay = fmtDate(new Date(y, m, Number(btn.dataset.day)));
      renderStats();
    });
  });
}
function renderDayDetail() {
  const recs = recordsOn(selectedDay).slice().sort((a, b) => String(a.endedAt || "").localeCompare(String(b.endedAt || "")));
  const d = parseDate(selectedDay);
  document.getElementById("dayDetailTitle").textContent = `${d.getMonth() + 1}月${d.getDate()}日の記録`;
  const list = document.getElementById("dayRecords");
  document.getElementById("dayEmpty").style.display = recs.length ? "none" : "";
  list.style.display = recs.length ? "" : "none";
  list.scrollTop = 0;
  list.innerHTML = recs.map((r) => {
    const tag = tagById(effectiveTagId(r.tagId));
    const lines = detailLines(r);
    const time = r.endedAt ? new Date(r.endedAt) : null;
    const timeStr = time && !Number.isNaN(time.getTime()) ? `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}` : "";
    const detailsHtml = lines.length
      ? `<span class="rec-details">${lines.map((l) =>
          `<span class="rec-detail-line"><span class="rec-detail-label">${esc(l.label)}</span><span class="rec-detail-value">${esc(l.value)}</span></span>`).join("")}</span>`
      : "";
    return `<li class="record-item">
      <span class="tag-dot" style="background:${tag.color}"></span>
      <span class="rec-main"><span class="rec-tag">${esc(tag.name)}</span>
      <span class="rec-dur">${formatDuration(r.durationSec)}</span>
      ${r.cycles ? `<span class="rec-time">${r.cycles}サイクル</span>` : ""}
      ${timeStr ? `<span class="rec-time">${timeStr}</span>` : ""}
      ${detailsHtml}</span>
    </li>`;
  }).join("");
}
document.getElementById("prevMonthBtn").addEventListener("click", () => {
  statsMonth = { y: statsMonth.m === 0 ? statsMonth.y - 1 : statsMonth.y, m: statsMonth.m === 0 ? 11 : statsMonth.m - 1 };
  renderStats();
});
document.getElementById("nextMonthBtn").addEventListener("click", () => {
  statsMonth = { y: statsMonth.m === 11 ? statsMonth.y + 1 : statsMonth.y, m: statsMonth.m === 11 ? 0 : statsMonth.m + 1 };
  renderStats();
});
document.getElementById("statsTagFilter").addEventListener("change", renderStats);

/* ---------- 設定: タグ管理 ---------- */
function renderTagManage() {
  const list = document.getElementById("tagManageList");
  const builtinHtml = BUILTIN_TAGS.map((t) =>
    `<li class="tag-manage-item"><span class="tag-dot" style="background:${t.color}"></span><span class="tag-name">${esc(t.name)}</span><span class="tag-fixed">基本タグ</span></li>`).join("");
  const customHtml = state.tags.map((t) =>
    `<li class="tag-manage-item"><span class="tag-dot" style="background:${t.color}"></span><span class="tag-name">${esc(t.name)}</span><button type="button" class="btn small danger" data-del-tag="${t.id}">削除</button></li>`).join("");
  list.innerHTML = builtinHtml + customHtml;
  list.querySelectorAll("[data-del-tag]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tags = state.tags.filter((t) => t.id !== btn.dataset.delTag);
      if (state.selectedTagId === btn.dataset.delTag) state.selectedTagId = null;
      save();
      renderTagManage();
      renderStats();
      renderPreTagSelect();
      toast("タグを削除しました（過去の記録は「タグなし」として残ります）");
    });
  });
}
document.getElementById("tagForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = document.getElementById("newTagName").value.trim();
  if (!name) return;
  state.tags.push({ id: uid(), name, color: document.getElementById("newTagColor").value });
  save();
  document.getElementById("newTagName").value = "";
  renderTagManage();
  renderStats();
  renderPreTagSelect();
});

/* ---------- 設定: データ ---------- */
document.getElementById("soundToggle").addEventListener("change", (e) => {
  state.settings.sound = e.target.checked;
  save();
});
document.getElementById("autoAdvanceToggle").addEventListener("change", (e) => {
  state.settings.autoAdvance = e.target.checked;
  save();
});
document.getElementById("wakeLockToggle").addEventListener("change", (e) => {
  state.settings.wakeLock = e.target.checked;
  save();
  wakeLockFailed = false;
  updateWakeLock();
});
document.getElementById("exportBtn").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `stardy-${todayStr().replace(/-/g, "")}.json`;
  a.click();
  URL.revokeObjectURL(url);
  toast("JSONを書き出しました");
});

/* 旧読書タイマー形式 {settings, records:[{id,title,pages,minutes,memo,createdAt}]} の判定と変換 */
function isLegacyReadingFormat(parsed) {
  if (!parsed || !Array.isArray(parsed.records) || parsed.records.length === 0) return false;
  const r = parsed.records[0];
  return !!r && typeof r === "object" && "minutes" in r && !("durationSec" in r) && !Array.isArray(parsed.tags);
}
function convertLegacyReading(parsed) {
  const converted = [];
  for (const r of parsed.records) {
    if (!r || typeof r !== "object") continue;
    const created = r.createdAt ? new Date(r.createdAt) : null;
    const valid = created && !Number.isNaN(created.getTime());
    converted.push({
      id: uid(),
      date: valid ? fmtDate(created) : todayStr(),
      tagId: "builtin-reading",
      durationSec: Math.max(0, Math.floor(Number(r.minutes) || 0) * 60),
      cycles: 0,
      endedAt: valid ? created.toISOString() : null,
      detail: {
        type: "reading",
        title: typeof r.title === "string" ? r.title : "",
        startPage: null,
        endPage: null,
        pages: Math.max(0, Math.floor(Number(r.pages) || 0)),
        memo: typeof r.memo === "string" ? r.memo : "",
      },
    });
  }
  return converted;
}
document.getElementById("importFile").addEventListener("change", (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  file.text().then((text) => {
    let parsed;
    try { parsed = JSON.parse(text); } catch {
      toast("読み込めませんでした（JSONの形式を確認してください）");
      return;
    }
    if (isLegacyReadingFormat(parsed)) {
      const converted = convertLegacyReading(parsed);
      if (!converted.length) { toast("取り込める記録がありませんでした"); return; }
      if (!confirm(`旧読書タイマーの記録 ${converted.length}件を「読書」として追加しますか？`)) return;
      const keyOf = (r) => `${r.date}|${r.durationSec}|${r.detail ? r.detail.title : ""}|${r.detail ? r.detail.pages : ""}`;
      const existing = new Set(state.records.map(keyOf));
      const fresh = converted.filter((r) => !existing.has(keyOf(r)));
      state.records.push(...fresh);
      save();
      renderAll();
      toast(fresh.length ? `記録を ${fresh.length}件 取り込みました` : "すべて取り込み済みの記録でした");
      return;
    }
    if (!parsed || !Array.isArray(parsed.records)) {
      toast("Stardyのデータではないようです");
      return;
    }
    if (!confirm("現在のデータを読み込んだ内容で置き換えますか？")) return;
    state = sanitizeState(parsed);
    save();
    resetTimer();
    initSettingsInputs();
    renderAll();
    toast("データを読み込みました");
  });
});
document.getElementById("wipeBtn").addEventListener("click", () => {
  if (!confirm("全データを削除しますか？この操作は取り消せません。")) return;
  if (!confirm("本当に削除しますか？（先にJSONの書き出しをおすすめします）")) return;
  localStorage.removeItem(STORAGE_KEY);
  state = defaultState();
  save();
  resetTimer();
  initSettingsInputs();
  renderAll();
  toast("全データを削除しました");
});
function initSettingsInputs() {
  document.getElementById("focusMin").value = state.settings.focusMin;
  document.getElementById("breakMin").value = state.settings.breakMin;
  document.getElementById("soundToggle").checked = !!state.settings.sound;
  document.getElementById("autoAdvanceToggle").checked = !!state.settings.autoAdvance;
  document.getElementById("wakeLockToggle").checked = !!state.settings.wakeLock;
}

/* ---------- タブ切り替え（下部固定ナビ） ---------- */
document.querySelectorAll(".tabs button[data-tab]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tabs button[data-tab]").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll("[data-panel]").forEach((panel) => {
      panel.classList.toggle("hidden", panel.dataset.panel !== btn.dataset.tab);
    });
    if (btn.dataset.tab === "stats") renderStats();
    if (btn.dataset.tab === "route") renderProgress();
    const active = document.querySelector(`[data-panel="${btn.dataset.tab}"]`);
    if (active) active.scrollTop = 0;
  });
});

/* ---------- 初期化 ---------- */
function renderAll() {
  renderTagManage();
  renderStats();
  renderProgress();
  renderPreTagSelect();
  fillDatalists();
  renderTimer();
}
initSettingsInputs();
initInstallUi();
resetTimer();
renderAll();
setInterval(tick, 200);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => { /* PWA非対応環境では無視 */ });
  });
}
