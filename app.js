"use strict";

/* 星間スタディ航路: ポモドーロ + 学習記録 + デイリー（候補50個から日替わり3つ）+ レベル特典
   データは localStorage の単一JSON (study-quest-v1) に集約して保存する。 */

const STORAGE_KEY = "study-quest-v1";
const RING_CIRCUMFERENCE = 553; // 2 * pi * 88

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function defaultState() {
  return {
    version: 1,
    settings: { focusMin: 25, breakMin: 5, theme: "light", sound: true, planetTheme: "auto" },
    tags: [], // デフォルトタグなし。設定または記録時に追加する
    selectedTagId: null,
    records: [], // {id, date, tagId, durationSec, cycles, endedAt}
    taskLogs: {}, // {"YYYY-MM-DD": {candidateId: true}}
    dailyBonus: {}, // {"YYYY-MM-DD": true} 全達成ボーナス付与済みの日
    badges: {}, // {badgeId: "YYYY-MM-DD"} 獲得日
    badgesInitialized: true, // 既存データへの遡り付与が済んだか（初回の通知洪水防止）
    game: {
      xp: 0,
      maxLevel: 1, // 到達した最高レベル（称号・テーマ解放の基準）
      accent: "default",
      maxDistanceKm: null, // 到達判定済みの最大距離(km)。初回/移行時は現在値で初期化しお祝いは出さない
    },
  };
}

let state = loadState();

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    const base = defaultState();
    const result = {
      ...base,
      ...parsed,
      settings: { ...base.settings, ...(parsed.settings || {}) },
      game: { ...base.game, ...(parsed.game || {}) },
      tags: Array.isArray(parsed.tags) ? parsed.tags : [], // 既存タグは保持、0件も可
      records: Array.isArray(parsed.records) ? parsed.records : [],
      taskLogs: parsed.taskLogs && typeof parsed.taskLogs === "object" ? parsed.taskLogs : {},
      dailyBonus: parsed.dailyBonus && typeof parsed.dailyBonus === "object" ? parsed.dailyBonus : {},
      badges: parsed.badges && typeof parsed.badges === "object" ? parsed.badges : {},
      badgesInitialized: parsed.badgesInitialized !== undefined
        ? !!parsed.badgesInitialized
        : parsed.badges !== undefined,
    };
    delete result.tasks; // 旧仕様（手動タスク一覧）は使わない
    delete result.dailyOverrides;
    delete result.game.rerollTickets;
    delete result.game.rerollGranted;
    return result;
  } catch (e) {
    return defaultState();
  }
}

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
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function addDays(s, n) {
  const d = parseDate(s);
  d.setDate(d.getDate() + n);
  return fmtDate(d);
}
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}
function formatDuration(sec) {
  sec = Math.round(sec);
  if (sec < 60) return `${sec}秒`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return m > 0 ? `${h}時間${m}分` : `${h}時間`;
  if (s > 0 && sec < 600) return `${m}分${s}秒`;
  return `${m}分`;
}
function tagById(id) {
  if (!id) return { id: null, name: "タグなし", color: "#9a9a9a" };
  return state.tags.find((t) => t.id === id) || { id, name: "削除済みタグ", color: "#9a9a9a" };
}
function recordsOn(dateStr) {
  return state.records
    .filter((r) => r.date === dateStr)
    .sort((a, b) => String(a.endedAt).localeCompare(String(b.endedAt)));
}
function totalSecOn(dateStr) {
  return recordsOn(dateStr).reduce((sum, r) => sum + (r.durationSec || 0), 0);
}

/* ---------- トースト ---------- */
let toastTimer = null;
function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 3200);
}

/* ---------- ゲーム要素（経験値・レベル・称号・特典・デイリー） ---------- */
const TITLES = [
  { level: 1, name: "駆け出しの学習者" },
  { level: 3, name: "継続する人" },
  { level: 5, name: "集中の使い手" },
  { level: 8, name: "知識の探求者" },
  { level: 12, name: "習慣の達人" },
  { level: 16, name: "学びの賢者" },
  { level: 20, name: "伝説の学習者" },
];
const ACCENTS = [
  { id: "default", name: "スタンダード", level: 1, swatch: "#2b2f6e" },
  { id: "forest", name: "森のグリーン", level: 2, swatch: "#2f6b4f" },
  { id: "sakura", name: "桜ピンク", level: 4, swatch: "#b5527a" },
  { id: "night", name: "夜空ブルー", level: 6, swatch: "#1d3557" },
  { id: "sunset", name: "夕焼けオレンジ", level: 9, swatch: "#9a4a1f" },
  { id: "gold", name: "黄金", level: 12, swatch: "#8a6d1f" },
];
const ALL_CLEAR_BONUS_XP = 20;

/* ---------- 星間航路：距離システム ----------
   勉強1分 = 1km（実距離）。東京を出発し、日本の都市→世界の都市・国→宇宙へ進む。
   距離は東京からの直線距離／地球からの平均距離の概数（km）。順序は距離の昇順。 */
const START_PLACE = { id: "tokyo", name: "東京", km: 0, color: "#3a7bd5", color2: "#7db3e8", desc: "出発地点", area: "日本" };
const DESTINATIONS = [
  { id: "yokosuka",  name: "横須賀",       km: 60,         color: "#2a7f9e", color2: "#7fd4e8", desc: "軍港のまち", area: "日本" },
  { id: "shizuoka",  name: "静岡",         km: 150,        color: "#3fa97c", color2: "#8fe0b8", desc: "富士山のふもと", area: "日本" },
  { id: "nagoya",    name: "名古屋",       km: 260,        color: "#c9920e", color2: "#f2d492", desc: "金のしゃちほこ", area: "日本" },
  { id: "osaka",     name: "大阪",         km: 400,        color: "#e07b39", color2: "#ffb37d", desc: "天下の台所", area: "日本" },
  { id: "hiroshima", name: "広島",         km: 680,        color: "#d65a5a", color2: "#ff9d9d", desc: "平和のまち", area: "日本" },
  { id: "sapporo",   name: "札幌",         km: 830,        color: "#7db3e8", color2: "#cfe6ff", desc: "北の大地", area: "日本" },
  { id: "fukuoka",   name: "福岡",         km: 880,        color: "#e8a13a", color2: "#ffd28a", desc: "屋台のまち", area: "日本" },
  { id: "seoul",     name: "ソウル",       km: 1260,       color: "#b5527a", color2: "#f2a8c4", desc: "韓国の首都", area: "世界" },
  { id: "naha",      name: "那覇",         km: 1550,       color: "#2ab7a9", color2: "#8fe8dd", desc: "南の島・沖縄", area: "日本" },
  { id: "taipei",    name: "台北",         km: 2100,       color: "#e85a7d", color2: "#ffb3c4", desc: "台湾の首都", area: "世界" },
  { id: "hongkong",  name: "香港",         km: 2900,       color: "#d64545", color2: "#ffb37d", desc: "100万ドルの夜景", area: "世界" },
  { id: "singapore", name: "シンガポール", km: 5300,       color: "#e05252", color2: "#a8e0dd", desc: "マーライオンの国", area: "世界" },
  { id: "honolulu",  name: "ホノルル",     km: 6200,       color: "#2ab7d6", color2: "#ffe28a", desc: "ハワイの楽園", area: "世界" },
  { id: "sydney",    name: "シドニー",     km: 7800,       color: "#4f7cff", color2: "#a8c4ff", desc: "オペラハウス", area: "世界" },
  { id: "london",    name: "ロンドン",     km: 9600,       color: "#8a7fd6", color2: "#c4b8ff", desc: "霧の都", area: "世界" },
  { id: "paris",     name: "パリ",         km: 9700,       color: "#d67fb5", color2: "#ffc4e0", desc: "花の都", area: "世界" },
  { id: "newyork",   name: "ニューヨーク", km: 10800,      color: "#f2b63a", color2: "#ffe28a", desc: "眠らない街", area: "世界" },
  { id: "earthloop", name: "地球一周",     km: 40000,      color: "#3a7bd5", color2: "#57b06a", desc: "地球をぐるり一周", area: "世界" },
  { id: "moon",      name: "月",           km: 384400,     color: "#b8bcc9", color2: "#eef0f5", desc: "地球の衛星", area: "宇宙" },
  { id: "venus",     name: "金星",         km: 41900000,   color: "#d9a441", color2: "#f2d492", desc: "明けの明星", area: "宇宙" },
  { id: "mars",      name: "火星",         km: 78300000,   color: "#c1553b", color2: "#e08a63", desc: "赤い惑星", area: "宇宙" },
  { id: "mercury",   name: "水星",         km: 91600000,   color: "#9a8f85", color2: "#c9beb2", desc: "太陽に最も近い惑星", area: "宇宙" },
  { id: "sun",       name: "太陽",         km: 149600000,  color: "#e8760a", color2: "#ffc93a", desc: "太陽系の中心", area: "宇宙" },
  { id: "jupiter",   name: "木星",         km: 628000000,  color: "#c89b6d", color2: "#e8d3ae", desc: "太陽系最大の惑星", area: "宇宙" },
  { id: "saturn",    name: "土星",         km: 1275000000, color: "#cbb26a", color2: "#efe0b0", desc: "環を持つ惑星", area: "宇宙" },
  { id: "uranus",    name: "天王星",       km: 2720000000, color: "#5fb8b5", color2: "#a8e0dd", desc: "横倒しの惑星", area: "宇宙" },
  { id: "neptune",   name: "海王星",       km: 4350000000, color: "#3556c9", color2: "#7d9bf0", desc: "太陽系最果ての惑星", area: "宇宙" },
];
function totalStudyMinutes() {
  return Math.floor(state.records.reduce((a, r) => a + (r.durationSec || 0), 0) / 60);
}
function distanceKm() { return totalStudyMinutes(); } // 1分 = 1km
function currentPlace(dist) {
  let cur = START_PLACE;
  for (const p of DESTINATIONS) if (dist >= p.km) cur = p;
  return cur;
}
function nextPlace(dist) {
  return DESTINATIONS.find((p) => dist < p.km) || null;
}
function reachedPlaces() {
  const max = Math.max(distanceKm(), state.game.maxDistanceKm || 0);
  return DESTINATIONS.filter((p) => max >= p.km);
}
function fmtNum(n) { return n.toLocaleString("ja-JP"); }
function fmtKm(km) {
  if (km >= 100000000) return `${(km / 100000000).toFixed(km % 100000000 === 0 ? 0 : 2).replace(/\.?0+$/, "")}億km`;
  if (km >= 10000) return `${fmtNum(Math.round(km / 1000) / 10)}万km`;
  return `${fmtNum(km)}km`;
}
/* 到達チェック：記録追加後に呼ぶ。新規到達があればお祝いを表示する。
   旧仕様（1分=1m）からの移行時は maxDistanceKm が未設定なので現在値で初期化し、お祝いは出さない。 */
function syncPlaces(celebrate) {
  const dist = distanceKm();
  if (state.game.maxDistanceKm == null) {
    state.game.maxDistanceKm = dist;
    delete state.game.maxDistanceM;
    save();
    return;
  }
  if (dist <= state.game.maxDistanceKm) return;
  const before = state.game.maxDistanceKm;
  state.game.maxDistanceKm = dist;
  save();
  if (!celebrate) return;
  const newly = DESTINATIONS.filter((p) => before < p.km && dist >= p.km);
  if (newly.length) {
    const p = newly[newly.length - 1];
    setTimeout(() => showPlaceCelebration(p, newly.length), 700);
  }
}
function showPlaceCelebration(place, count) {
  document.getElementById("celebrationEmoji").textContent = place.area === "宇宙" ? "🪐" : "🚀";
  document.getElementById("celebrationTitle").textContent = `${place.name}に到達！`;
  document.getElementById("celebrationBody").innerHTML =
    `<p>東京から ${fmtKm(distanceKm())}（勉強 ${fmtNum(totalStudyMinutes())}分）進んで、${esc(place.name)}（${esc(place.desc)}）に到達しました。</p>` +
    `<p class="note">テーマが${esc(place.name)}の色に変わりました（設定で変更できます）。</p>` +
    (count > 1 ? `<p class="note">一度に${count}か所に到達しました！</p>` : "");
  document.getElementById("celebrationModal").classList.remove("hidden");
}
function applyPlaceTheme() {
  const mode = state.settings.planetTheme || "auto";
  let place = null;
  if (mode === "auto") place = currentPlace(distanceKm());
  else if (mode !== "off") {
    const found = [START_PLACE, ...DESTINATIONS].find((p) => p.id === mode || (mode === "earth" && p.id === "tokyo"));
    if (found && (found.id === "tokyo" || reachedPlaces().some((p) => p.id === found.id))) place = found;
    else place = currentPlace(distanceKm());
  }
  const root = document.documentElement;
  if (place) {
    root.dataset.planet = place.id;
    root.style.setProperty("--primary", place.color);
    root.style.setProperty("--accent", place.color2);
  } else {
    delete root.dataset.planet;
    root.style.removeProperty("--primary");
    root.style.removeProperty("--accent");
  }
}
function placeListHtml(dist, cur, reached) {
  return DESTINATIONS.map((p) => {
    const done = reached.some((r) => r.id === p.id);
    const isCur = cur.id === p.id;
    return `<li class="${done ? "reached" : ""} ${isCur ? "current" : ""}">
      <span class="planet-dot" style="background:radial-gradient(circle at 32% 30%, ${p.color2}, ${p.color} 68%)"></span>
      <span class="planet-name">${esc(p.name)}</span>
      <span class="planet-meta">${esc(p.area)}・東京から ${fmtKm(p.km)}（勉強 ${fmtNum(p.km)}分）</span>
      <span class="planet-status">${isCur ? "現在地" : done ? "到達済み" : `あと${fmtKm(p.km - dist)}`}</span>
    </li>`;
  }).join("");
}

/* 進捗タブ：航路マップ（主要地点を対数スケールで配置し、現在地マーカーを移動） */
const MAP_PLACE_IDS = ["tokyo", "yokosuka", "osaka", "naha", "honolulu", "newyork", "earthloop", "moon", "sun", "neptune"];
const MAP_MIN_KM = 60, MAP_MAX_KM = 4350000000;
function placeMapX(km) {
  const lo = Math.log10(MAP_MIN_KM), hi = Math.log10(MAP_MAX_KM);
  return 92 + ((Math.log10(Math.max(km, MAP_MIN_KM)) - lo) / (hi - lo)) * 556; // 92..648
}
function distanceMapX(dist) {
  if (dist <= 0) return 44;
  if (dist < MAP_MIN_KM) return 44 + (dist / MAP_MIN_KM) * (placeMapX(MAP_MIN_KM) - 44);
  if (dist >= MAP_MAX_KM) return 676;
  return placeMapX(dist);
}
function renderProgress() {
  const dist = distanceKm();
  const cur = currentPlace(dist);
  const next = nextPlace(dist);
  const reached = reachedPlaces();
  document.getElementById("progressSummary").innerHTML =
    `<div class="progress-stat"><span class="progress-num">${fmtKm(dist)}</span><span class="progress-cap">東京からの距離（累計勉強 ${fmtNum(totalStudyMinutes())}分）</span></div>` +
    `<div class="progress-stat"><span class="progress-num">${esc(cur.name)}</span><span class="progress-cap">現在地（${esc(cur.desc)}）</span></div>` +
    `<div class="progress-stat"><span class="progress-num">${next ? `あと${fmtKm(next.km - dist)}` : "到達完了"}</span><span class="progress-cap">${next ? `次の目的地：${esc(next.name)}（勉強 ${fmtNum(next.km - dist)}分）` : "全目的地到達"}</span></div>`;
  const W = 720, H = 360;
  const bodies = MAP_PLACE_IDS.map((id) => [START_PLACE, ...DESTINATIONS].find((p) => p.id === id));
  const pts = bodies.map((p, i) => ({
    p,
    x: p.id === "tokyo" ? 44 : placeMapX(p.km),
    y: i % 2 === 0 ? 218 : 128,
    r: p.id === "sun" ? 30 : p.id === "jupiter" ? 24 : p.id === "tokyo" ? 18 : p.area === "宇宙" ? 16 : 13,
  }));
  let seed = 42;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  let stars = "";
  for (let i = 0; i < 90; i += 1) {
    stars += `<circle cx="${(rand() * W).toFixed(1)}" cy="${(rand() * H).toFixed(1)}" r="${(rand() * 1.5 + 0.5).toFixed(1)}" class="map-star" opacity="${(rand() * 0.7 + 0.25).toFixed(2)}"/>`;
  }
  const pathD = pts.map((pt, i) => `${i === 0 ? "M" : "L"} ${pt.x.toFixed(1)} ${pt.y}`).join(" ");
  const markerX = distanceMapX(dist);
  let markerY = pts[0].y;
  for (let i = 1; i < pts.length; i += 1) {
    if (markerX <= pts[i].x) {
      const t = (markerX - pts[i - 1].x) / Math.max(1, pts[i].x - pts[i - 1].x);
      markerY = pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t;
      break;
    }
    markerY = pts[i].y;
  }
  const bodySvg = pts.map((pt) => {
    const p = pt.p;
    const done = p.id === "tokyo" || reached.some((r) => r.id === p.id);
    const isCur = cur.id === p.id;
    const isNext = next && next.id === p.id;
    const below = pt.y > 180;
    const labelY = below ? pt.y + pt.r + 22 : pt.y - pt.r - 28;
    const subY = below ? labelY + 17 : pt.y - pt.r - 11;
    const labelX = Math.min(Math.max(pt.x, 72), W - 72);
    const anchor = pt.x < 72 ? "start" : pt.x > W - 72 ? "end" : "middle";
    const textX = anchor === "start" ? 10 : anchor === "end" ? W - 10 : labelX;
    return `<g class="map-body ${done ? "reached" : "locked"} ${isCur ? "current" : ""} ${isNext ? "next" : ""}">
      ${isNext ? `<circle cx="${pt.x}" cy="${pt.y}" r="${pt.r + 9}" class="map-pulse"/>` : ""}
      <circle cx="${pt.x}" cy="${pt.y}" r="${pt.r}" fill="url(#grad-${p.id})" class="map-orb"/>
      <text x="${textX}" y="${labelY}" class="map-label" text-anchor="${anchor}">${esc(p.name)}${isCur ? "（現在地）" : ""}</text>
      <text x="${textX}" y="${subY}" class="map-sub" text-anchor="${anchor}">${p.id === "tokyo" ? "出発" : done ? "到達済み" : fmtKm(p.km)}</text>
    </g>`;
  }).join("");
  const defs = bodies.map((p) => `<radialGradient id="grad-${p.id}" cx="35%" cy="32%" r="80%">
      <stop offset="0%" stop-color="${p.color2}"/><stop offset="100%" stop-color="${p.color}"/>
    </radialGradient>`).join("");
  document.getElementById("spaceMap").innerHTML =
    `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true"><defs>${defs}</defs>${stars}
      <path d="${pathD}" class="map-route"/>
      <path d="${pathD}" class="map-route-done" stroke-dasharray="${Math.max(0, (markerX - 44))} 2000"/>
      ${bodySvg}
      <g class="map-marker" transform="translate(${markerX.toFixed(1)} ${(markerY - 34).toFixed(1)})">
        <text text-anchor="middle" class="map-rocket">🚀</text>
      </g>
    </svg>`;
  document.getElementById("progressPlanetList").innerHTML = placeListHtml(dist, cur, reached);
  applyPlaceTheme();
}
function renderPlaceThemeSettings() {
  const list = document.getElementById("planetThemeList");
  const mode = state.settings.planetTheme || "auto";
  const reached = reachedPlaces();
  const options = [
    { id: "auto", name: "自動（現在地）", swatch: currentPlace(distanceKm()).color, locked: false },
    { id: "tokyo", name: "東京", swatch: START_PLACE.color, locked: false },
    ...DESTINATIONS.map((p) => ({
      id: p.id, name: p.name, swatch: p.color,
      locked: !reached.some((r) => r.id === p.id),
      lockLabel: `${fmtKm(p.km)}で解放`,
    })),
    { id: "off", name: "使わない", swatch: "#9a9a9a", locked: false },
  ];
  list.innerHTML = options.map((o) => `
    <button type="button" class="accent-option ${mode === o.id ? "selected" : ""} ${o.locked ? "locked" : ""}"
      data-planet-theme="${esc(o.id)}" ${o.locked ? "disabled" : ""} aria-pressed="${mode === o.id}">
      <span class="swatch" style="background:${esc(o.swatch)}"></span>${esc(o.name)}
      ${o.locked ? `<span class="lock-level">${esc(o.lockLabel)}</span>` : ""}
    </button>`).join("");
  list.querySelectorAll("[data-planet-theme]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.settings.planetTheme = btn.dataset.planetTheme;
      save();
      applyPlaceTheme();
      renderPlaceThemeSettings();
      toast("航路テーマを変更しました");
    });
  });
}


/* デイリー候補50個: [id, タイトル, XP, 自動判定タイプ, 目標値]
   タイプ: focusMin=今日の合計集中分 / sessions=記録回数 / cycles=ポモドーロ完了サイクル数
           distinctTags=タグ種類数 / singleMin=1セッションの集中分 / sameTagMin=同じタグの合計分
           null=手動チェック */
const DAILY_CANDIDATES = [
  ["d01", "5分だけでも集中する", 10, "focusMin", 5],
  ["d02", "10分集中する", 10, "focusMin", 10],
  ["d03", "15分集中する", 10, "focusMin", 15],
  ["d04", "20分集中する", 15, "focusMin", 20],
  ["d05", "30分集中する", 20, "focusMin", 30],
  ["d06", "45分集中する", 30, "focusMin", 45],
  ["d07", "60分集中する", 30, "focusMin", 60],
  ["d08", "今日の勉強を記録する", 10, "sessions", 1],
  ["d09", "勉強を2セッション記録する", 20, "sessions", 2],
  ["d10", "勉強を3セッション記録する", 25, "sessions", 3],
  ["d11", "ポモドーロを1サイクル完了して記録する", 15, "cycles", 1],
  ["d12", "ポモドーロを2サイクル完了して記録する", 25, "cycles", 2],
  ["d13", "ポモドーロを3サイクル完了して記録する", 30, "cycles", 3],
  ["d14", "2種類のタグで勉強する", 20, "distinctTags", 2],
  ["d15", "3種類のタグで勉強する", 25, "distinctTags", 3],
  ["d16", "1セッションで15分以上集中する", 15, "singleMin", 15],
  ["d17", "1セッションで25分以上集中する", 20, "singleMin", 25],
  ["d18", "同じタグで合計20分勉強する", 20, "sameTagMin", 20],
  ["d19", "同じタグで合計30分勉強する", 25, "sameTagMin", 30],
  ["d20", "休憩をはさんで集中を再開する", 15, "cycles", 1],
  ["d21", "昨日の内容を5分復習する", 15, null, 0],
  ["d22", "学んだことを3行メモする", 15, null, 0],
  ["d23", "用語を10個確認する", 15, null, 0],
  ["d24", "間違えた問題を1つ見直す", 15, null, 0],
  ["d25", "明日の勉強計画を立てる", 10, null, 0],
  ["d26", "机の上を片付けてから勉強する", 10, null, 0],
  ["d27", "スマホを離れた場所に置いて集中する", 15, null, 0],
  ["d28", "勉強前に今日の目標を声に出す", 10, null, 0],
  ["d29", "教材を1ページ音読する", 15, null, 0],
  ["d30", "ノートの見出しを整理する", 10, null, 0],
  ["d31", "分からない言葉を1つ調べる", 15, null, 0],
  ["d32", "学んだことを誰かに説明するつもりでまとめる", 20, null, 0],
  ["d33", "問題集を5問解く", 15, null, 0],
  ["d34", "問題集を10問解く", 20, null, 0],
  ["d35", "フラッシュカードを10枚めくる", 15, null, 0],
  ["d36", "勉強の合間にストレッチする", 10, null, 0],
  ["d37", "水分をとってから勉強を始める", 10, null, 0],
  ["d38", "勉強場所を少し変えてみる", 10, null, 0],
  ["d39", "タグを1つ見直して整理する", 10, null, 0],
  ["d40", "統計タブで今月の記録を振り返る", 10, null, 0],
  ["d41", "カレンダーで先週の勉強を確認する", 10, null, 0],
  ["d42", "今日の勉強内容を一言メモに残す", 10, null, 0],
  ["d43", "復習ノートを1ページ読む", 15, null, 0],
  ["d44", "苦手な分野を10分だけ触る", 20, null, 0],
  ["d45", "得意な分野をさらに深掘りする", 15, null, 0],
  ["d46", "新しい教材・資料を1つ開く", 10, null, 0],
  ["d47", "勉強の終わりに机をリセットする", 10, null, 0],
  ["d48", "明日使う教材を準備する", 10, null, 0],
  ["d49", "勉強前に深呼吸を3回する", 10, null, 0],
  ["d50", "1週間後の自分へメモを残す", 15, null, 0],
].map(([id, title, xp, type, target]) => ({ id, title, xp, type, target }));

function levelInfo(xp) {
  // レベルLに必要な累計XP = 100 * (L-1)^2
  const level = Math.floor(Math.sqrt(xp / 100)) + 1;
  const base = 100 * (level - 1) * (level - 1);
  const next = 100 * level * level;
  return { level, base, next, progress: (xp - base) / (next - base) };
}
function titleForLevel(level) {
  let title = TITLES[0].name;
  for (const t of TITLES) if (level >= t.level) title = t.name;
  return title;
}
/* 日付をシードにした決定的ランダム選出（同じ日は再読み込みしても同じ3つ） */
function dailyTasksFor(dateStr) {
  let seed = 2166136261;
  for (const ch of dateStr) {
    seed ^= ch.charCodeAt(0);
    seed = Math.imul(seed, 16777619);
  }
  const rand = () => {
    seed = Math.imul(seed ^ (seed >>> 15), 2246822507);
    seed = Math.imul(seed ^ (seed >>> 13), 3266489909);
    return ((seed ^= seed >>> 16) >>> 0) / 4294967296;
  };
  const pool = [...DAILY_CANDIDATES];
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, 3);
}
function autoProgress(task, dateStr) {
  const records = recordsOn(dateStr);
  switch (task.type) {
    case "focusMin":
      return { current: totalSecOn(dateStr) / 60, target: task.target, unit: "分" };
    case "sessions":
      return { current: records.length, target: task.target, unit: "回" };
    case "cycles":
      return { current: records.reduce((s, r) => s + (r.cycles || 0), 0), target: task.target, unit: "サイクル" };
    case "distinctTags":
      return { current: new Set(records.map((r) => r.tagId).filter(Boolean)).size, target: task.target, unit: "種類" };
    case "singleMin":
      return { current: records.reduce((m, r) => Math.max(m, r.durationSec), 0) / 60, target: task.target, unit: "分" };
    case "sameTagMin": {
      const perTag = {};
      for (const r of records) if (r.tagId) perTag[r.tagId] = (perTag[r.tagId] || 0) + r.durationSec;
      return { current: Math.max(0, ...Object.values(perTag)) / 60, target: task.target, unit: "分" };
    }
    default:
      return null;
  }
}
function isTaskDone(dateStr, taskId) {
  return !!(state.taskLogs[dateStr] && state.taskLogs[dateStr][taskId]);
}
function setTaskDone(dateStr, task, done, silent) {
  if (!state.taskLogs[dateStr]) state.taskLogs[dateStr] = {};
  const was = !!state.taskLogs[dateStr][task.id];
  if (done === was) return;
  if (done) {
    state.taskLogs[dateStr][task.id] = true;
    addXp(task.xp || 10);
    if (!silent) toast(`「${task.title}」達成！ +${task.xp || 10} XP`);
  } else {
    delete state.taskLogs[dateStr][task.id];
    addXp(-(task.xp || 10));
  }
}
/* 自動判定デイリーと全達成ボーナスを今日の記録に合わせて更新する */
function reconcileAutoTasks() {
  const today = todayStr();
  let changed = false;
  for (const task of dailyTasksFor(today)) {
    if (!task.type) continue;
    const p = autoProgress(task, today);
    const achieved = p.current >= p.target;
    if (achieved !== isTaskDone(today, task.id)) {
      setTaskDone(today, task, achieved, false);
      changed = true;
    }
  }
  if (reconcileBonus()) changed = true;
  if (changed) save();
  return changed;
}
function reconcileBonus() {
  const today = todayStr();
  const allDone = dailyTasksFor(today).every((t) => isTaskDone(today, t.id));
  const awarded = !!state.dailyBonus[today];
  if (allDone && !awarded) {
    state.dailyBonus[today] = true;
    addXp(ALL_CLEAR_BONUS_XP);
    toast(`デイリー全達成ボーナス！ +${ALL_CLEAR_BONUS_XP} XP`);
    return true;
  }
  if (!allDone && awarded) {
    delete state.dailyBonus[today];
    addXp(-ALL_CLEAR_BONUS_XP);
    return true;
  }
  return false;
}
function streakDays() {
  const today = todayStr();
  const anyDone = (d) => state.taskLogs[d] && Object.keys(state.taskLogs[d]).length > 0;
  let cursor = anyDone(today) ? today : addDays(today, -1);
  let count = 0;
  while (anyDone(cursor)) {
    count += 1;
    cursor = addDays(cursor, -1);
  }
  return count;
}
function achievementRate(days) {
  const today = todayStr();
  let done = 0;
  for (let i = 0; i < days; i += 1) {
    const d = addDays(today, -i);
    for (const task of dailyTasksFor(d)) {
      if (isTaskDone(d, task.id)) done += 1;
    }
  }
  return Math.round((done / (3 * days)) * 100);
}

/* レベル特典: 称号・アクセントカラー解放 */
let pendingCelebration = null;
let celebrationTimer = null;
function queueCelebration(toLevel, items) {
  if (!pendingCelebration) pendingCelebration = { toLevel, items: [] };
  pendingCelebration.toLevel = Math.max(pendingCelebration.toLevel, toLevel);
  pendingCelebration.items.push(...items);
  clearTimeout(celebrationTimer);
  celebrationTimer = setTimeout(showCelebration, 450);
}
function showCelebration() {
  if (!pendingCelebration) return;
  const { toLevel, items } = pendingCelebration;
  pendingCelebration = null;
  document.getElementById("celebrationEmoji").textContent = "🎉";
  document.getElementById("celebrationTitle").textContent = `レベルアップ！ Lv.${toLevel}`;
  document.getElementById("celebrationBody").innerHTML =
    `<p>称号「${esc(titleForLevel(toLevel))}」</p>` +
    (items.length
      ? `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>`
      : `<p class="note">この調子で続けましょう！</p>`);
  document.getElementById("celebrationModal").classList.remove("hidden");
}
/* 到達レベルに応じて特典を付与する（二重付与防止のため付与済み数を保存） */
function syncPerks(showCelebrationPopup) {
  const level = levelInfo(state.game.xp).level;
  const beforeMax = state.game.maxLevel || 1;
  const items = [];
  let changed = false;
  if (level > beforeMax) {
    state.game.maxLevel = level;
    changed = true;
    for (const t of TITLES) {
      if (t.level > beforeMax && t.level <= level && t.level > 1) {
        items.push(`新しい称号「${t.name}」を獲得`);
      }
    }
    for (const a of ACCENTS) {
      if (a.level > beforeMax && a.level <= level) {
        items.push(`アクセントカラー「${a.name}」が解放されました（設定で変更できます）`);
      }
    }
  }
  if (changed) save();
  if (showCelebrationPopup && level > beforeMax) queueCelebration(level, items);
  return items;
}
function addXp(delta) {
  const before = levelInfo(state.game.xp).level;
  state.game.xp = Math.max(0, state.game.xp + delta);
  const after = levelInfo(state.game.xp).level;
  const items = syncPerks(false);
  if (after > before) queueCelebration(after, items);
}
function nextPerkText() {
  const maxLevel = state.game.maxLevel || 1;
  const milestones = [];
  for (const t of TITLES) if (t.level > 1) milestones.push({ level: t.level, label: `称号「${t.name}」` });
  for (const a of ACCENTS) if (a.level > 1) milestones.push({ level: a.level, label: `カラー「${a.name}」` });
  const upcoming = milestones.filter((m) => m.level > maxLevel);
  if (!upcoming.length) return "特典はすべて解放済みです";
  const nextLevel = Math.min(...upcoming.map((m) => m.level));
  const labels = upcoming.filter((m) => m.level === nextLevel).map((m) => m.label);
  return `次の特典は Lv.${nextLevel} で ${labels.join("、")}`;
}
function renderGame() {
  const info = levelInfo(state.game.xp);
  const pct = Math.round(info.progress * 100);
  const title = titleForLevel(state.game.maxLevel || info.level);
  document.getElementById("levelLabel").textContent = `Lv.${info.level}`;
  document.getElementById("streakLabel").textContent = `${streakDays()}日連続`;
  document.getElementById("xpBar").style.width = `${pct}%`;
  document.getElementById("xpBarWrap").setAttribute("aria-valuenow", String(pct));
  document.getElementById("xpLabel").textContent =
    `${state.game.xp} XP（次のレベルまで ${info.next - state.game.xp} XP）`;
  document.getElementById("questLevel").textContent = `Lv.${info.level}`;
  document.getElementById("questXpBar").style.width = `${pct}%`;
  document.getElementById("questXpLabel").textContent =
    `${state.game.xp} XP（次のレベルまで ${info.next - state.game.xp} XP）`;
  document.getElementById("questStreak").textContent = `${streakDays()}日`;
  document.getElementById("questTodayRate").textContent = `${achievementRate(1)}%`;
  document.getElementById("questWeekRate").textContent = `${achievementRate(7)}%`;
  document.getElementById("dailyPerkLine").textContent = `Lv.${info.level}「${title}」`;
  document.getElementById("nextPerkLine").textContent = nextPerkText();
  const today = todayStr();
  const doneCount = dailyTasksFor(today).filter((t) => isTaskDone(today, t.id)).length;
  document.getElementById("dailyBadge").textContent = `${doneCount}/3`;
  document.getElementById("bonusBanner").classList.toggle("hidden", !state.dailyBonus[today]);
}


/* ---------- バッジコレクション（20個） ---------- */
const BADGE_ICONS = {
  flag: '<path d="M5 21V4"/><path d="M5 4h12l-2.5 4L17 12H5"/>',
  sprout: '<path d="M12 21v-8"/><path d="M12 13c0-4 3-7 8-7 0 5-3 8-8 7z"/><path d="M12 13c0-4-3-7-8-7 0 5 3 8 8 7z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  mountain: '<path d="M3 20l6-11 4 6 3-4 5 9z"/>',
  trophy: '<path d="M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M7 5H4a3 3 0 0 0 3 4M17 5h3a3 3 0 0 1-3 4M12 14v3M8.5 20h7M12 17l-2 3h4z"/>',
  cycle: '<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 3v4h-4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.5 4.5l1.4 1.4M18.1 18.1l1.4 1.4M19.5 4.5l-1.4 1.4M5.9 18.1l-1.4 1.4"/>',
  bolt: '<path d="M13 2L4 14h6l-1 8 9-12h-6z"/>',
  flame: '<path d="M12 3c1 3-2 4.5-2 7a2 2 0 0 0 4 0c0-1-.5-1.8-.5-1.8S17 10 17 13.5A5 5 0 0 1 7 13.5C7 8.5 11 6.5 12 3z"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>',
  star: '<path d="M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-3-5.4 3 1.1-6L3.2 9.4l6.1-.8z"/>',
  tag: '<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-8 8z"/><circle cx="8" cy="8" r="1.6"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
  medal: '<circle cx="12" cy="14" r="5"/><path d="M8.5 10L5 3h5l2 4 2-4h5l-3.5 7"/>',
  crown: '<path d="M3 18h18M4 18L3 8l5.5 4L12 5l3.5 7L21 8l-1 10z"/>',
};
function badgeMetrics() {
  const records = state.records;
  const totalSec = records.reduce((s, r) => s + (r.durationSec || 0), 0);
  const perDay = {};
  for (const r of records) perDay[r.date] = (perDay[r.date] || 0) + (r.durationSec || 0);
  const maxDaySec = Math.max(0, ...Object.values(perDay));
  const doneDates = Object.keys(state.taskLogs)
    .filter((d) => Object.keys(state.taskLogs[d]).length > 0)
    .sort();
  let longestStreak = 0;
  let run = 0;
  let prev = null;
  for (const d of doneDates) {
    run = prev && addDays(prev, 1) === d ? run + 1 : 1;
    longestStreak = Math.max(longestStreak, run);
    prev = d;
  }
  const allClearDays = doneDates.filter((d) =>
    dailyTasksFor(d).every((t) => isTaskDone(d, t.id))).length;
  return {
    records: records.length,
    totalHours: totalSec / 3600,
    maxDayMin: maxDaySec / 60,
    longestStreak,
    dailyDone: doneDates.length > 0 ? 1 : 0,
    allClearDays,
    distinctTags: new Set(records.map((r) => r.tagId).filter(Boolean)).size,
    maxLevel: state.game.maxLevel || levelInfo(state.game.xp).level,
  };
}
/* [id, 名前, 条件, アイコン, 色, メトリクス, 目標, 単位] */
const BADGES = [
  ["first-record", "はじめの一歩", "初めて勉強を記録する", "flag", "#4f7cff", "records", 1, "回"],
  ["total-1h", "集中の芽", "累計1時間勉強する", "sprout", "#3fa97c", "totalHours", 1, "時間"],
  ["total-10h", "10時間の壁", "累計10時間勉強する", "clock", "#2f6b4f", "totalHours", 10, "時間"],
  ["total-50h", "50時間到達", "累計50時間勉強する", "mountain", "#7c5cd6", "totalHours", 50, "時間"],
  ["total-100h", "100時間到達", "累計100時間勉強する", "trophy", "#c9920e", "totalHours", 100, "時間"],
  ["records-10", "ポモドーロ10回", "勉強を10回記録する", "cycle", "#e07b39", "records", 10, "回"],
  ["records-50", "ポモドーロ50回", "勉強を50回記録する", "cycle", "#d65a5a", "records", 50, "回"],
  ["records-100", "ポモドーロ100回", "勉強を100回記録する", "star", "#b5527a", "records", 100, "回"],
  ["day-60m", "1日60分", "1日で60分勉強する", "sun", "#e8a13a", "maxDayMin", 60, "分"],
  ["day-120m", "1日120分", "1日で120分勉強する", "bolt", "#d64545", "maxDayMin", 120, "分"],
  ["streak-3", "三日坊主卒業", "デイリーを3日連続達成する", "flame", "#e07b39", "longestStreak", 3, "日連続"],
  ["streak-7", "一週間の継続", "デイリーを7日連続達成する", "flame", "#d65a5a", "longestStreak", 7, "日連続"],
  ["streak-30", "30日連続達成", "デイリーを30日連続達成する", "crown", "#c9920e", "longestStreak", 30, "日連続"],
  ["daily-first", "デイリー初達成", "デイリーを初めて達成する", "check", "#3fa97c", "dailyDone", 1, "回"],
  ["allclear-1", "デイリー全達成", "1日のデイリー3つ全てを達成する", "star", "#4f7cff", "allClearDays", 1, "回"],
  ["allclear-10", "デイリー全達成10回", "デイリー全達成を10回する", "trophy", "#7c5cd6", "allClearDays", 10, "回"],
  ["tags-3", "タグ探検家", "3種類のタグで記録する", "tag", "#2a9d8f", "distinctTags", 3, "種類"],
  ["tags-5", "マルチ学習者", "5種類のタグで記録する", "layers", "#4361ee", "distinctTags", 5, "種類"],
  ["level-5", "レベル5到達", "レベル5に到達する", "medal", "#b5527a", "maxLevel", 5, "レベル"],
  ["level-10", "レベル10到達", "レベル10に到達する", "crown", "#8a6d1f", "maxLevel", 10, "レベル"],
].map(([id, name, desc, icon, color, metric, target, unit]) =>
  ({ id, name, desc, icon, color, metric, target, unit }));

function formatBadgeValue(value, unit) {
  if (unit === "時間") return `${Math.round(value * 10) / 10}時間`;
  if (unit === "分") return `${Math.floor(value)}分`;
  if (unit === "レベル") return `Lv.${Math.floor(value)}`;
  return `${Math.floor(value)}${unit}`;
}
function badgeIconHtml(badge) {
  return `<span class="badge-icon" style="background:${esc(badge.color)}">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${BADGE_ICONS[badge.icon]}</svg>
  </span>`;
}
/* 条件を満たしたバッジを付与する。既存記録への遡り付与時は通知しない */
function syncBadges(notify) {
  const metrics = badgeMetrics();
  const newly = [];
  for (const badge of BADGES) {
    if (!state.badges[badge.id] && metrics[badge.metric] >= badge.target) {
      state.badges[badge.id] = todayStr();
      newly.push(badge);
    }
  }
  if (!state.badgesInitialized) {
    state.badgesInitialized = true;
    save();
    return newly;
  }
  if (newly.length) {
    save();
    if (notify) {
      toast(`バッジ獲得！ ${newly.map((b) => `「${b.name}」`).join("")}`);
    }
  }
  return newly;
}
function earnedBadgeCount() {
  return BADGES.filter((b) => state.badges[b.id]).length;
}
function renderBadges() {
  const metrics = badgeMetrics();
  document.getElementById("badgeCount").textContent = `${earnedBadgeCount()}/${BADGES.length}`;
  document.getElementById("badgeGrid").innerHTML = BADGES.map((badge) => {
    const earnedDate = state.badges[badge.id];
    const current = metrics[badge.metric];
    const pct = Math.min(100, (current / badge.target) * 100);
    const status = earnedDate
      ? `${earnedDate.replace(/-/g, "/")} 獲得`
      : `${formatBadgeValue(current, badge.unit)} / ${formatBadgeValue(badge.target, badge.unit)}` +
        `（あと${formatBadgeValue(Math.max(0, badge.target - current), badge.unit)}）`;
    return `<div class="badge-card ${earnedDate ? "earned" : "unearned"}" data-badge-id="${esc(badge.id)}">
      ${badgeIconHtml(badge)}
      <div class="badge-name">${esc(badge.name)}</div>
      <div class="badge-desc">${esc(badge.desc)}</div>
      <div class="badge-status">${esc(status)}</div>
      ${earnedDate ? "" : `<div class="badge-progress"><div class="badge-progress-fill" style="width:${pct}%"></div></div>`}
    </div>`;
  }).join("");
  // デイリーポップアップ用: 獲得数と最近獲得したバッジ
  const earned = BADGES.filter((b) => state.badges[b.id])
    .sort((a, b) => state.badges[b.id].localeCompare(state.badges[a.id]));
  const recent = earned[0];
  document.getElementById("badgeLine").innerHTML =
    `<span>バッジ ${earned.length}/${BADGES.length}</span>` +
    (recent
      ? `<span class="recent-badge">${badgeIconHtml(recent)}最近: ${esc(recent.name)}</span>`
      : `<span class="note">まだバッジがありません</span>`);
}

/* ---------- タイマー ---------- */
const timer = {
  phase: "focus", // "focus" | "break"
  running: false,
  started: false, // セッション開始済みか
  phaseTotalSec: state.settings.focusMin * 60,
  remainingSec: state.settings.focusMin * 60,
  endsAt: null,
  sessionFocusSec: 0, // 完了した集中フェーズの合計
  cycles: 0,
};

function phaseMinutes(phase) {
  return phase === "focus" ? state.settings.focusMin : state.settings.breakMin;
}
function currentRemaining() {
  if (timer.running && timer.endsAt) {
    return Math.max(0, (timer.endsAt - Date.now()) / 1000);
  }
  return timer.remainingSec;
}
function sessionFocusTotal() {
  let total = timer.sessionFocusSec;
  if (timer.started && timer.phase === "focus") {
    total += timer.phaseTotalSec - currentRemaining();
  }
  return Math.max(0, total);
}
function resetTimer() {
  timer.phase = "focus";
  timer.running = false;
  timer.started = false;
  timer.phaseTotalSec = phaseMinutes("focus") * 60;
  timer.remainingSec = timer.phaseTotalSec;
  timer.endsAt = null;
  timer.sessionFocusSec = 0;
  timer.cycles = 0;
  renderTimer();
}
function beep() {
  if (!state.settings.sound) return;
  try {
    const ctx = beep.ctx || (beep.ctx = new (window.AudioContext || window.webkitAudioContext)());
    if (ctx.state === "suspended") ctx.resume();
    [0, 0.25].forEach((offset) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.18, ctx.currentTime + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + offset + 0.22);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + offset);
      osc.stop(ctx.currentTime + offset + 0.24);
    });
  } catch (e) { /* 音が出なくても動作は続ける */ }
}
function tick() {
  if (!timer.running) return;
  let guard = 0;
  while (timer.running && currentRemaining() <= 0 && guard < 10) {
    guard += 1;
    if (timer.phase === "focus") {
      timer.sessionFocusSec += timer.phaseTotalSec;
      timer.cycles += 1;
    }
    const finishedPhase = timer.phase;
    timer.phase = timer.phase === "focus" ? "break" : "focus";
    timer.phaseTotalSec = phaseMinutes(timer.phase) * 60;
    timer.endsAt += timer.phaseTotalSec * 1000; // 予定時刻基準でドリフトを防ぐ
    beep();
    toast(finishedPhase === "focus" ? "集中おつかれさま！休憩に入ります" : "休憩終了。集中に戻ります");
    if (navigator.vibrate) navigator.vibrate(120);
  }
  renderTimer();
}
function renderTimer() {
  const remaining = currentRemaining();
  const mm = Math.floor(Math.ceil(remaining) / 60);
  const ss = Math.ceil(remaining) % 60;
  document.getElementById("timeLabel").textContent =
    `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
  document.getElementById("phaseLabel").textContent = timer.phase === "focus" ? "集中" : "休憩";
  const ring = document.getElementById("ringFg");
  const ratio = timer.phaseTotalSec > 0 ? remaining / timer.phaseTotalSec : 0;
  ring.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - ratio));
  ring.classList.toggle("break", timer.phase === "break");
  document.getElementById("sessionLabel").textContent =
    `このセッションの集中 ${formatDuration(sessionFocusTotal())}` +
    (timer.cycles > 0 ? `（${timer.cycles}サイクル完了）` : "");
  document.getElementById("startPauseBtn").textContent = timer.running ? "一時停止" : (timer.started ? "再開" : "スタート");
  document.getElementById("finishBtn").disabled = !timer.started;
  document.title = timer.running
    ? `${document.getElementById("timeLabel").textContent} ${timer.phase === "focus" ? "集中" : "休憩"} | 星間スタディ航路`
    : "星間スタディ航路 | 勉強管理アプリ";
}

document.getElementById("startPauseBtn").addEventListener("click", () => {
  if (timer.running) {
    timer.remainingSec = currentRemaining();
    timer.running = false;
    timer.endsAt = null;
  } else {
    timer.started = true;
    timer.running = true;
    timer.endsAt = Date.now() + timer.remainingSec * 1000;
  }
  renderTimer();
});

let pendingRecord = null; // {totalSec, cycles}
let pendingTagId = null;
function renderTagModalChips() {
  const wrap = document.getElementById("tagModalChips");
  const chips = [{ id: null, name: "タグなし", color: "#9a9a9a" }, ...state.tags];
  wrap.innerHTML = chips.map((t) => `
    <button type="button" class="tag-chip ${t.id === pendingTagId ? "selected" : ""}"
      data-tag-id="${t.id ? esc(t.id) : ""}" role="radio" aria-checked="${t.id === pendingTagId}">
      <span class="dot" style="background:${esc(t.color)}"></span>${esc(t.name)}
    </button>`).join("");
  wrap.querySelectorAll("[data-tag-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      pendingTagId = btn.dataset.tagId || null;
      renderTagModalChips();
    });
  });
}
function closeTagModal() {
  pendingRecord = null;
  document.getElementById("tagModal").classList.add("hidden");
}
document.getElementById("finishBtn").addEventListener("click", () => {
  const totalSec = Math.round(sessionFocusTotal());
  if (totalSec < 1) {
    toast("集中時間がまだありません");
    return;
  }
  if (timer.running) { // ポップアップ表示中は一時停止
    timer.remainingSec = currentRemaining();
    timer.running = false;
    timer.endsAt = null;
    renderTimer();
  }
  pendingRecord = { totalSec, cycles: timer.cycles };
  pendingTagId = state.tags.some((t) => t.id === state.selectedTagId) ? state.selectedTagId : null;
  document.getElementById("tagModalSummary").textContent =
    `集中 ${formatDuration(totalSec)} を記録します。タグを選んでください（タグなしでも記録できます）。`;
  renderTagModalChips();
  document.getElementById("tagModal").classList.remove("hidden");
});
document.getElementById("tagModalForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const nameInput = document.getElementById("tagModalNewName");
  const name = nameInput.value.trim();
  if (!name) return;
  const tag = { id: uid(), name, color: document.getElementById("tagModalNewColor").value };
  state.tags.push(tag);
  pendingTagId = tag.id;
  nameInput.value = "";
  save();
  renderTagModalChips();
  renderTagManage();
});
document.getElementById("tagModalRecordBtn").addEventListener("click", () => {
  if (!pendingRecord) return;
  const { totalSec, cycles } = pendingRecord;
  const tag = tagById(pendingTagId);
  state.selectedTagId = pendingTagId;
  state.records.push({
    id: uid(),
    date: todayStr(),
    tagId: pendingTagId,
    durationSec: totalSec,
    cycles,
    endedAt: new Date().toISOString(),
  });
  save();
  closeTagModal();
  resetTimer();
  reconcileAutoTasks();
  renderAll();
  syncPlaces(true);
  renderProgress();
  renderPlaceThemeSettings();
  toast(`「${tag.name}」${formatDuration(totalSec)}を記録しました（${fmtKm(Math.floor(totalSec / 60))} 進みました）`);
  syncBadges(true);
  renderBadges();
});
document.getElementById("tagModalCancelBtn").addEventListener("click", closeTagModal);
document.getElementById("tagModalCloseBtn").addEventListener("click", closeTagModal);

document.getElementById("resetBtn").addEventListener("click", () => {
  if (sessionFocusTotal() >= 10 &&
      !confirm("記録せずにリセットしますか？このセッションの集中時間は保存されません。")) {
    return;
  }
  resetTimer();
});

function bindMinuteInput(id, key) {
  const input = document.getElementById(id);
  input.value = state.settings[key];
  input.addEventListener("change", () => {
    const v = Math.min(300, Math.max(1, Math.round(Number(input.value) || 1)));
    input.value = v;
    state.settings[key] = v;
    save();
    if (!timer.started) resetTimer(); // 未開始なら即反映、セッション中は次のフェーズから
  });
}

/* ---------- タグ ---------- */
function renderTagManage() {
  const list = document.getElementById("tagManageList");
  list.innerHTML = state.tags.length ? state.tags.map((t) => `
    <li data-tag-id="${esc(t.id)}">
      <input type="color" value="${esc(t.color)}" aria-label="タグの色" data-role="color">
      <input type="text" value="${esc(t.name)}" maxlength="30" aria-label="タグ名" data-role="name">
      <button type="button" class="btn small danger" data-role="delete">削除</button>
    </li>`).join("") : `<li class="note">タグはまだありません。記録するときや、ここから追加できます。</li>`;
  list.querySelectorAll("li").forEach((li) => {
    const tag = state.tags.find((t) => t.id === li.dataset.tagId);
    if (!tag) return;
    li.querySelector('[data-role="color"]').addEventListener("input", (e) => {
      tag.color = e.target.value;
      save();
      renderStats();
    });
    li.querySelector('[data-role="name"]').addEventListener("change", (e) => {
      const name = e.target.value.trim();
      if (name) tag.name = name;
      e.target.value = tag.name;
      save();
      renderStats();
    });
    li.querySelector('[data-role="delete"]').addEventListener("click", () => {
      if (!confirm(`タグ「${tag.name}」を削除しますか？過去の記録は残ります。`)) return;
      state.tags = state.tags.filter((t) => t.id !== tag.id);
      save();
      renderAll();
    });
  });
}

document.getElementById("tagForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const nameInput = document.getElementById("newTagName");
  const name = nameInput.value.trim();
  if (!name) return;
  state.tags.push({
    id: uid(),
    name,
    color: document.getElementById("newTagColor").value,
  });
  nameInput.value = "";
  save();
  renderAll();
  toast(`タグ「${name}」を追加しました`);
});

/* ---------- 今日の記録 ---------- */
function recordItemHtml(r, withDelete) {
  const tag = tagById(r.tagId);
  const time = r.endedAt
    ? new Date(r.endedAt).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })
    : "";
  return `<li>
    <span class="rec-tag"><span class="dot" style="background:${esc(tag.color)}"></span>${esc(tag.name)}</span>
    <span class="rec-min">${formatDuration(r.durationSec)}</span>
    ${r.cycles ? `<span class="rec-time">${r.cycles}サイクル</span>` : ""}
    <span class="rec-time">${esc(time)} 終了</span>
    ${withDelete ? `<button type="button" class="rec-del" data-delete-record="${esc(r.id)}">削除</button>` : ""}
  </li>`;
}
function bindRecordDeletes(container) {
  container.querySelectorAll("[data-delete-record]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!confirm("この記録を削除しますか？")) return;
      state.records = state.records.filter((r) => r.id !== btn.dataset.deleteRecord);
      save();
      reconcileAutoTasks();
      renderAll();
    });
  });
}
/* ---------- 統計（月間グラフ + カレンダー） ---------- */
const statsCursor = (() => {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() }; // month: 0-11
})();
let selectedDate = todayStr();

function renderStats() {
  const { year, month } = statsCursor;
  document.getElementById("monthTitle").textContent = `${year}年${month + 1}月`;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthPrefix = `${year}-${String(month + 1).padStart(2, "0")}-`;
  const monthRecords = state.records.filter((r) => r.date.startsWith(monthPrefix));

  const totalSec = monthRecords.reduce((s, r) => s + r.durationSec, 0);
  const studyDays = new Set(monthRecords.map((r) => r.date)).size;
  document.getElementById("monthSummary").innerHTML = `
    <div class="summary-card"><span class="num">${formatDuration(totalSec)}</span><span class="cap">月の合計</span></div>
    <div class="summary-card"><span class="num">${studyDays}日</span><span class="cap">勉強した日</span></div>
    <div class="summary-card"><span class="num">${studyDays ? formatDuration(totalSec / studyDays) : "0分"}</span><span class="cap">勉強した日の平均</span></div>
    <div class="summary-card"><span class="num">${monthRecords.length}回</span><span class="cap">セッション数</span></div>`;

  // 日ごとのタグ別集計
  const perDay = new Map(); // date -> Map(tagId -> sec)
  for (const r of monthRecords) {
    if (!perDay.has(r.date)) perDay.set(r.date, new Map());
    const m = perDay.get(r.date);
    m.set(r.tagId, (m.get(r.tagId) || 0) + r.durationSec);
  }
  const maxDaySec = Math.max(60, ...[...perDay.values()].map(
    (m) => [...m.values()].reduce((a, b) => a + b, 0)));

  // 月間グラフ（タグ色で積み上げ）
  const graph = document.getElementById("monthGraph");
  let graphHtml = "";
  for (let d = 1; d <= daysInMonth; d += 1) {
    const dateStr = `${monthPrefix}${String(d).padStart(2, "0")}`;
    const tagMap = perDay.get(dateStr);
    const dayTotal = tagMap ? [...tagMap.values()].reduce((a, b) => a + b, 0) : 0;
    const stackPct = dayTotal ? Math.max(2, (dayTotal / maxDaySec) * 100) : 0;
    const segs = tagMap
      ? [...tagMap.entries()].map(([tagId, sec]) =>
          `<div class="graph-seg" style="height:${(sec / dayTotal) * 100}%;background:${esc(tagById(tagId).color)}"></div>`).join("")
      : "";
    const label = (d === 1 || d % 5 === 0 || d === daysInMonth) ? d : "";
    graphHtml += `<div class="graph-col ${dateStr === selectedDate ? "selected" : ""}"
        data-date="${dateStr}" title="${month + 1}/${d} 合計${formatDuration(dayTotal)}" role="button" tabindex="0">
        <div class="graph-stack" style="height:${stackPct}%">${segs}</div>
        <div class="g-label">${label}</div>
      </div>`;
  }
  graph.innerHTML = graphHtml;
  const tooltip = document.getElementById("graphTooltip");
  graph.querySelectorAll("[data-date]").forEach((col) => {
    const select = () => { selectedDate = col.dataset.date; renderStats(); };
    col.addEventListener("click", select);
    col.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") select(); });
    const showTip = (e) => {
      const dateStr = col.dataset.date;
      const tagMap = perDay.get(dateStr);
      const d = Number(dateStr.slice(8));
      const rows = tagMap
        ? [...tagMap.entries()].sort((a, b) => b[1] - a[1]).map(([tagId, sec]) => {
            const tag = tagById(tagId);
            return `<div class="tt-row"><span class="dot" style="background:${esc(tag.color)}"></span>${esc(tag.name)}<strong>${formatDuration(sec)}</strong></div>`;
          }).join("")
        : `<div class="tt-row">記録なし</div>`;
      const dayTotal = tagMap ? [...tagMap.values()].reduce((a, b) => a + b, 0) : 0;
      tooltip.innerHTML = `<div class="tt-head">${month + 1}月${d}日（合計 ${formatDuration(dayTotal)}）</div>${rows}`;
      tooltip.classList.remove("hidden");
      const wrap = graph.parentElement.getBoundingClientRect();
      const x = (e.touches ? e.touches[0].clientX : e.clientX) - wrap.left;
      const y = (e.touches ? e.touches[0].clientY : e.clientY) - wrap.top;
      tooltip.style.left = `${Math.max(0, Math.min(x + 12, wrap.width - 190))}px`;
      tooltip.style.top = `${Math.max(0, y - 10)}px`;
    };
    const hideTip = () => tooltip.classList.add("hidden");
    col.addEventListener("mousemove", showTip);
    col.addEventListener("mouseleave", hideTip);
    col.addEventListener("touchstart", showTip, { passive: true });
    col.addEventListener("touchend", hideTip);
  });

  // 凡例（その月に使われたタグ）
  const tagTotals = new Map();
  for (const r of monthRecords) {
    tagTotals.set(r.tagId, (tagTotals.get(r.tagId) || 0) + r.durationSec);
  }
  document.getElementById("tagLegend").innerHTML = [...tagTotals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([tagId, sec]) => {
      const tag = tagById(tagId);
      return `<span><span class="dot" style="background:${esc(tag.color)}"></span>${esc(tag.name)} ${formatDuration(sec)}</span>`;
    }).join("");

  // カレンダー
  const firstWeekday = new Date(year, month, 1).getDay();
  const cellCount = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
  const today = todayStr();
  let calHtml = "";
  for (let i = 0; i < cellCount; i += 1) {
    const d = new Date(year, month, i - firstWeekday + 1);
    const dateStr = fmtDate(d);
    const inMonth = d.getMonth() === month;
    const dayRecords = recordsOn(dateStr);
    const dayTotal = dayRecords.reduce((s, r) => s + r.durationSec, 0);
    const tagIds = [...new Set(dayRecords.map((r) => r.tagId))].slice(0, 4);
    calHtml += `<button type="button" class="cal-cell ${inMonth ? "" : "other"} ${dateStr === today ? "today" : ""} ${dateStr === selectedDate ? "selected" : ""}" data-date="${dateStr}">
      <span class="cal-day">${d.getDate()}</span>
      ${dayTotal ? `<span class="cal-min">${formatDuration(dayTotal)}</span>` : ""}
      <span class="cal-dots">${tagIds.map((id) =>
        `<span class="dot" style="background:${esc(tagById(id).color)}"></span>`).join("")}</span>
    </button>`;
  }
  const calendar = document.getElementById("calendar");
  calendar.innerHTML = calHtml;
  calendar.querySelectorAll("[data-date]").forEach((cell) => {
    cell.addEventListener("click", () => {
      selectedDate = cell.dataset.date;
      const d = parseDate(selectedDate);
      statsCursor.year = d.getFullYear();
      statsCursor.month = d.getMonth();
      renderStats();
    });
  });

  // 選択日の詳細
  const sel = parseDate(selectedDate);
  document.getElementById("dayDetailTitle").textContent =
    `${sel.getFullYear()}年${sel.getMonth() + 1}月${sel.getDate()}日の記録` +
    (recordsOn(selectedDate).length ? `（合計 ${formatDuration(totalSecOn(selectedDate))}）` : "");
  const dayList = document.getElementById("dayRecords");
  dayList.innerHTML = recordsOn(selectedDate).map((r) => recordItemHtml(r, true)).join("");
  bindRecordDeletes(dayList);
  document.getElementById("dayEmpty").classList.toggle("hidden", recordsOn(selectedDate).length > 0);
  renderBadges();
}

document.getElementById("prevMonthBtn").addEventListener("click", () => {
  statsCursor.month -= 1;
  if (statsCursor.month < 0) { statsCursor.month = 11; statsCursor.year -= 1; }
  renderStats();
});
document.getElementById("nextMonthBtn").addEventListener("click", () => {
  statsCursor.month += 1;
  if (statsCursor.month > 11) { statsCursor.month = 0; statsCursor.year += 1; }
  renderStats();
});

/* ---------- デイリー（ポップアップ） ---------- */
function renderDaily() {
  renderGame();
  const today = todayStr();
  const tasks = dailyTasksFor(today);
  const list = document.getElementById("taskList");
  list.innerHTML = tasks.map((task, index) => {
    const done = isTaskDone(today, task.id);
    const isAuto = !!task.type;
    const p = isAuto ? autoProgress(task, today) : null;
    const progressPct = isAuto ? Math.min(100, (p.current / p.target) * 100) : 0;
    const progressText = isAuto
      ? (p.unit === "分"
          ? `自動判定: ${formatDuration(p.current * 60)} / ${p.target}分`
          : `自動判定: ${Math.floor(p.current)} / ${p.target}${p.unit}`)
      : "手動チェック";
    return `<li class="task-item ${done ? "done" : ""}" data-task-id="${esc(task.id)}" data-index="${index}">
      <input type="checkbox" ${done ? "checked" : ""} ${isAuto ? "disabled" : ""}
        aria-label="${esc(task.title)}を完了にする" data-role="check">
      <div class="task-main">
        <div class="task-title">${esc(task.title)}</div>
        <div class="task-meta">
          <span class="task-xp">+${task.xp} XP</span>
          <span>${progressText}</span>
        </div>
        ${isAuto ? `<div class="task-progress"><div class="task-progress-fill" style="width:${progressPct}%"></div></div>` : ""}
      </div>
    </li>`;
  }).join("");
  list.querySelectorAll(".task-item").forEach((item) => {
    const task = tasks[Number(item.dataset.index)];
    const check = item.querySelector('[data-role="check"]');
    if (check && !check.disabled) {
      check.addEventListener("change", () => {
        setTaskDone(todayStr(), task, check.checked, false);
        reconcileBonus();
        save();
        syncBadges(true);
        renderDaily();
        renderBadges();
      });
    }
  });
}
function openDaily() {
  reconcileAutoTasks();
  syncBadges(true);
  renderDaily();
  renderBadges();
  document.getElementById("dailyModal").classList.remove("hidden");
}
function closeDaily() {
  document.getElementById("dailyModal").classList.add("hidden");
}
document.getElementById("dailyOpenBtn").addEventListener("click", openDaily);
document.getElementById("dailyCloseBtn").addEventListener("click", closeDaily);
document.getElementById("dailyModal").addEventListener("click", (e) => {
  if (e.target === e.currentTarget) closeDaily();
});
document.getElementById("celebrationCloseBtn").addEventListener("click", () => {
  document.getElementById("celebrationModal").classList.add("hidden");
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeDaily();
    document.getElementById("celebrationModal").classList.add("hidden");
  }
});

/* ---------- 設定 ---------- */
function applyTheme() {
  document.documentElement.dataset.theme = state.settings.theme;
  document.getElementById("themeToggle").checked = state.settings.theme === "dark";
  applyAccent();
  applyPlaceTheme();
}
function applyAccent() {
  const accent = ACCENTS.find((a) => a.id === state.game.accent);
  const unlocked = accent && accent.level <= (state.game.maxLevel || 1);
  document.documentElement.dataset.accent = unlocked ? accent.id : "default";
}
function renderAccentSettings() {
  const maxLevel = state.game.maxLevel || 1;
  const list = document.getElementById("accentList");
  list.innerHTML = ACCENTS.map((a) => {
    const locked = a.level > maxLevel;
    const selected = (state.game.accent || "default") === a.id;
    return `<button type="button" class="accent-option ${selected ? "selected" : ""} ${locked ? "locked" : ""}"
      data-accent-id="${esc(a.id)}" ${locked ? "disabled" : ""} aria-pressed="${selected}">
      <span class="swatch" style="background:${esc(a.swatch)}"></span>${esc(a.name)}
      ${locked ? `<span class="lock-level">Lv.${a.level}で解放</span>` : ""}
    </button>`;
  }).join("");
  list.querySelectorAll("[data-accent-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.game.accent = btn.dataset.accentId;
      save();
      applyAccent();
      renderAccentSettings();
      const accent = ACCENTS.find((a) => a.id === state.game.accent);
      toast(`アクセントカラーを「${accent.name}」にしました`);
    });
  });
}
document.getElementById("themeToggle").addEventListener("change", (e) => {
  state.settings.theme = e.target.checked ? "dark" : "light";
  save();
  applyTheme();
});
document.getElementById("soundToggle").addEventListener("change", (e) => {
  state.settings.sound = e.target.checked;
  save();
});

document.getElementById("exportBtn").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `study-quest-${todayStr().replace(/-/g, "")}.json`;
  a.click();
  URL.revokeObjectURL(url);
  toast("JSONを書き出しました");
});

document.getElementById("importFile").addEventListener("change", (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  file.text().then((text) => {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      toast("読み込めませんでした（JSONの形式を確認してください）");
      return;
    }
    if (!parsed || !Array.isArray(parsed.records) || !Array.isArray(parsed.tags)) {
      toast("星間スタディ航路のデータではないようです");
      return;
    }
    if (!confirm("現在のデータを読み込んだ内容で置き換えますか？")) return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
    state = loadState();
    resetTimer();
    initSettingsInputs();
    syncPerks(true);
    reconcileAutoTasks();
    syncBadges(false);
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
  applyTheme();
}

/* ---------- タブ切り替え ---------- */
document.querySelectorAll(".tabs button").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tabs button").forEach((b) =>
      b.classList.toggle("active", b === btn));
    document.querySelectorAll("[data-panel]").forEach((panel) =>
      panel.classList.toggle("hidden", panel.dataset.panel !== btn.dataset.tab));
    if (btn.dataset.tab === "stats") renderStats();
    if (btn.dataset.tab === "progress") renderProgress();
  });
});

/* ---------- 初期化 ---------- */
function renderAll() {
  renderTagManage();
  renderStats();
  renderDaily();
  renderAccentSettings();
  renderProgress();
  renderPlaceThemeSettings();
  renderTimer();
}

bindMinuteInput("focusMin", "focusMin");
bindMinuteInput("breakMin", "breakMin");
initSettingsInputs();
resetTimer();
syncPerks(true);
reconcileAutoTasks();
syncBadges(true);
syncPlaces(false);
renderAll();
setInterval(tick, 200);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => { /* PWA非対応環境では無視 */ });
  });
}
