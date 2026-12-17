"use strict";

/* Stardy: ポモドーロ + 学習記録 + デイリー（自動判定候補から日替わり3つ）+ レベル称号
   データは localStorage の単一JSON (study-quest-v1) に集約して保存する。 */

const STORAGE_KEY = "study-quest-v1";
const RING_CIRCUMFERENCE = 553; // 2 * pi * 88

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function defaultState() {
  return {
    version: 1,
    settings: { focusMin: 25, breakMin: 5, sound: true },
    tags: [], // デフォルトタグなし。設定または記録時に追加する
    selectedTagId: null,
    records: [], // {id, date, tagId, durationSec, cycles, endedAt}
    taskLogs: {}, // {"YYYY-MM-DD": {candidateId: true}}
    dailyBonus: {}, // {"YYYY-MM-DD": true} 全達成ボーナス付与済みの日
    legacyDefaultTagsRemoved: false, // 旧版デフォルトタグの自動除去を一度だけ行うためのフラグ
    game: {
      xp: 0,
      xpScheme: 2, // 2 = 60XPで1レベル固定
      skills: {}, // {skillId: rank}
      maxLevel: 1, // 到達した最高レベル（称号・SP総数の基準）
      maxDistanceKm: null, // 到達判定済みの最大距離(km)。初回/移行時は現在値で初期化しお祝いは出さない
    },
  };
}

let migrationApplied = false;
let state = loadState();
if (migrationApplied) save(); // 移行結果（旧デフォルトタグ除去）を保存する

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
      legacyDefaultTagsRemoved: !!parsed.legacyDefaultTagsRemoved,
    };
    delete result.tasks; // 旧仕様（手動タスク一覧）は使わない
    delete result.dailyOverrides;
    delete result.game.rerollTickets;
    delete result.game.rerollGranted;
    delete result.settings.theme; // テーマ切替は廃止（固定デザイン）
    delete result.settings.planetTheme; // 到達テーマ色変更は廃止
    delete result.game.accent; // アクセントカラー特典は廃止
    delete result.badges; // バッジは廃止（旧JSONにあっても読み込みは壊れない）
    delete result.badgesInitialized;
    // 旧版で入っていたデフォルトタグのうち、記録に使われていないものだけを一度だけ取り除く。
    // ユーザーが作成・使用中のタグ（記録のあるタグ）や記録自体は消さない。
    if (!result.legacyDefaultTagsRemoved) {
      const legacyNames = new Set(["資格勉強", "語学", "プログラミング", "読書", "その他", "読書・その他"]);
      const usedTagIds = new Set(result.records.map((r) => r.tagId).filter(Boolean));
      result.tags = result.tags.filter((t) => !(legacyNames.has(t.name) && !usedTagIds.has(t.id)));
      result.legacyDefaultTagsRemoved = true;
      migrationApplied = true;
    }
    // XP制度の移行: 旧「累計100*(Lv-1)^2」から「60XPで1レベル」へ。
    // 旧レベルと、そのレベル内での進み具合の割合を保って換算し、レベルが下がらないようにする。
    if (!result.game.skills || typeof result.game.skills !== "object" || Array.isArray(result.game.skills)) {
      result.game.skills = {};
    }
    // 注意: デフォルト値とマージ済みのため、旧データ判定は元のJSON側の値で行う
    if (!parsed.game || parsed.game.xpScheme !== 2) {
      const oldXp = Math.max(0, Number(result.game.xp) || 0);
      const oldLevel = Math.floor(Math.sqrt(oldXp / 100)) + 1;
      const oldBase = 100 * (oldLevel - 1) * (oldLevel - 1);
      const oldNext = 100 * oldLevel * oldLevel;
      const frac = oldNext > oldBase ? (oldXp - oldBase) / (oldNext - oldBase) : 0;
      let newXp = (oldLevel - 1) * 60 + Math.floor(frac * 60);
      const keepLevel = Math.max(oldLevel, Number(result.game.maxLevel) || 1);
      newXp = Math.max(newXp, (keepLevel - 1) * 60);
      result.game.xp = newXp;
      result.game.maxLevel = keepLevel;
      result.game.xpScheme = 2;
      migrationApplied = true;
    } else {
      result.game.xp = Math.max(0, Number(result.game.xp) || 0);
    }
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
const ALL_CLEAR_BONUS_XP = 20;

/* ---------- スキルツリー ----------
   レベルアップごとにSPを1獲得。3系統・全18ノード。
   効果は skillEffects() に集約し、XP付与と距離計算の両方に実際に反映する。 */
const SKILL_BRANCHES = [
  { id: "nav", name: "航行系", icon: "ship", desc: "1時間に進む距離を強化" },
  { id: "focus", name: "集中系", icon: "target", desc: "経験値の入りを強化" },
  { id: "unique", name: "継続・ユニーク系", icon: "star", desc: "連続ボーナスと条件ボーナス" },
];
const SKILLS = [
  // 航行系: 距離倍率（基本 勉強1分=1km、1時間=60km）
  { id: "nav-ion", branch: "nav", name: "イオン推進", icon: "satellite", maxRank: 3, cost: 1, requires: [],
    desc: "距離倍率 +10% / ランク（1時間で進む距離が増える）" },
  { id: "nav-warp", branch: "nav", name: "ワープ航法", icon: "spiral", maxRank: 2, cost: 2, requires: [{ id: "nav-ion", rank: 2 }],
    desc: "距離倍率 +25% / ランク" },
  { id: "nav-arrival", branch: "nav", name: "到達ボーナス", icon: "flag", maxRank: 3, cost: 1, requires: [{ id: "nav-ion", rank: 1 }],
    desc: "目的地に到達するたび +30 XP / ランク" },
  { id: "nav-sling", branch: "nav", name: "重力スリング", icon: "planet", maxRank: 2, cost: 2, requires: [{ id: "nav-warp", rank: 1 }],
    desc: "距離倍率 +40% / ランク" },
  { id: "nav-light", branch: "nav", name: "亜光速ドライブ", icon: "comet", maxRank: 1, cost: 3, requires: [{ id: "nav-sling", rank: 1 }, { id: "nav-arrival", rank: 2 }],
    desc: "距離倍率 +75%" },
  { id: "nav-jump", branch: "nav", name: "星間跳躍", icon: "galaxy", maxRank: 1, cost: 3, requires: [{ id: "nav-light", rank: 1 }],
    desc: "距離倍率 +100%（最終強化）" },
  // 集中系: XP強化
  { id: "foc-circuit", branch: "focus", name: "集中回路", icon: "circuit", maxRank: 3, cost: 1, requires: [],
    desc: "集中XP +10% / ランク" },
  { id: "foc-long", branch: "focus", name: "長時間集中", icon: "hourglass", maxRank: 3, cost: 1, requires: [{ id: "foc-circuit", rank: 1 }],
    desc: "25分以上のセッションは集中XP +15% / ランク" },
  { id: "foc-daily", branch: "focus", name: "デイリー強化", icon: "list", maxRank: 3, cost: 1, requires: [{ id: "foc-circuit", rank: 2 }],
    desc: "デイリーXP +20% / ランク" },
  { id: "foc-cycle", branch: "focus", name: "ポモドーロ熟練", icon: "timer", maxRank: 2, cost: 2, requires: [{ id: "foc-long", rank: 2 }],
    desc: "完了サイクルごとに集中XP +5%（最大+30%）/ ランク" },
  { id: "foc-deep", branch: "focus", name: "深宇宙集中", icon: "scope", maxRank: 2, cost: 2, requires: [{ id: "foc-daily", rank: 2 }, { id: "foc-cycle", rank: 1 }],
    desc: "集中XP +25% / ランク" },
  { id: "foc-awaken", branch: "focus", name: "覚醒", icon: "spark", maxRank: 1, cost: 3, requires: [{ id: "foc-deep", rank: 1 }],
    desc: "すべてのXP +50%（最終強化）" },
  // 継続・ユニーク系
  { id: "con-boost", branch: "unique", name: "継続ブースター", icon: "flame", maxRank: 3, cost: 1, requires: [],
    desc: "連続ボーナス倍率 +0.05 / ランク" },
  { id: "con-cap", branch: "unique", name: "上限突破", icon: "chart", maxRank: 2, cost: 2, requires: [{ id: "con-boost", rank: 2 }],
    desc: "連続ボーナス倍率の上限 +0.25 / ランク（基本上限×2.00）" },
  { id: "con-tags", branch: "unique", name: "タグ多様性", icon: "tag", maxRank: 2, cost: 1, requires: [{ id: "con-boost", rank: 1 }],
    desc: "その日に2種類以上のタグで勉強するとXP +10% / ランク" },
  { id: "con-weekend", branch: "unique", name: "週末航行", icon: "ufo", maxRank: 2, cost: 1, requires: [{ id: "con-tags", rank: 1 }],
    desc: "土日のXP +20% / ランク" },
  { id: "con-dawn", branch: "unique", name: "暁と黄昏", icon: "horizon", maxRank: 2, cost: 2, requires: [{ id: "con-tags", rank: 2 }],
    desc: "朝9時前・夜21時以降のXP +20% / ランク" },
  { id: "con-eternal", branch: "unique", name: "不滅の航跡", icon: "infinity", maxRank: 1, cost: 3, requires: [{ id: "con-cap", rank: 1 }, { id: "con-dawn", rank: 1 }],
    desc: "連続ボーナスの上乗せ分が1.5倍になる（最終強化）" },
];
const SKILL_BY_ID = Object.fromEntries(SKILLS.map((s) => [s.id, s]));

/* 自作のシンプルなHUD風SVGアイコン（絵文字は使わない） */
const SKILL_ICON_PATHS = {
  ship: '<path d="M20 4 9 20l-2-7-7-2Z"/><path d="M7 13 20 4"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4"/>',
  star: '<path d="M12 2l2.4 6.2L21 9l-5 4.4L17.5 20 12 16.6 6.5 20 8 13.4 3 9l6.6-.8Z"/>',
  satellite: '<rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 10 3 6M15 14l6 4M3 6v5h5M21 18v-5h-5"/>',
  spiral: '<path d="M12 12a2 2 0 0 1 2 2 4 4 0 0 1-4 4 6.5 6.5 0 0 1-6.5-6.5A9 9 0 0 1 12.5 2.5"/>',
  flag: '<path d="M5 21V4"/><path d="M5 4h13l-3 4 3 4H5"/>',
  planet: '<circle cx="12" cy="12" r="5.5"/><ellipse cx="12" cy="12" rx="10.5" ry="3.6" transform="rotate(-16 12 12)"/>',
  comet: '<circle cx="16" cy="8" r="3.5"/><path d="M13.5 10.5 3 21M16 11.5 8 20M12.5 7 4 12"/>',
  galaxy: '<circle cx="12" cy="12" r="2.4"/><ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(-20 12 12)"/><ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(55 12 12)"/>',
  circuit: '<circle cx="6" cy="6" r="2.2"/><circle cx="18" cy="8" r="2.2"/><circle cx="10" cy="18" r="2.2"/><path d="M8 7l8 .6M7 8l2 8M16.5 10l-4.5 6"/>',
  hourglass: '<path d="M6 3h12M6 21h12M7 3c0 6 10 6 10 9S7 15 7 21M17 3c0 6-10 6-10 9s10 3 10 9"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3.5 6l1 1 2-2M3.5 12l1 1 2-2M3.5 18l1 1 2-2"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2.5h6"/>',
  scope: '<path d="M4 20 15 7l4 3L8 22Z"/><path d="M15 7l2-3 4 3-2 3M8 17l-3 5M13 14l4 6"/>',
  spark: '<path d="M12 2l1.8 6.2L20 10l-6.2 1.8L12 18l-1.8-6.2L4 10l6.2-1.8Z"/><path d="M19 15l.8 2.7L22.5 18.5l-2.7.8L19 22l-.8-2.7-2.7-.8 2.7-.8Z"/>',
  flame: '<path d="M12 3c1 4-4 6-4 10a4.5 4.5 0 0 0 9 0c0-2-1-3.5-2-5-.3 1.2-1 2-2 2.5C13.5 7.5 13 5 12 3Z"/>',
  chart: '<path d="M3 21h18"/><path d="M5 17l5-6 4 3 6-8"/><path d="M15 6h5v5"/>',
  tag: '<path d="M3 12V4h8l9 9-8 8Z"/><circle cx="7.5" cy="8.5" r="1.6"/>',
  ufo: '<ellipse cx="12" cy="14" rx="10" ry="3.4"/><path d="M7 12a5 4.5 0 0 1 10 0"/><path d="M7 19l-1 2M12 20v2M17 19l1 2"/>',
  horizon: '<path d="M3 19h18"/><path d="M6 19a6 6 0 0 1 12 0"/><path d="M12 6V3M5 9 3.5 7M19 9l1.5-2"/>',
  infinity: '<path d="M7 8a4 4 0 1 0 0 8c5 0 5-8 10-8a4 4 0 1 1 0 8c-5 0-5-8-10-8Z"/>',
};
function skillIconSvg(code) {
  return `<svg class="hud-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SKILL_ICON_PATHS[code] || SKILL_ICON_PATHS.star}</svg>`;
}
/* 現在地マーカー: スタイリッシュな宇宙船シルエット＋発光トレイル */
function shipMarkerSvg(x, y, scale, rotate) {
  return `<g class="ship-marker" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${rotate || 0}) scale(${scale})">
    <path class="ship-trail" d="M-26 0H-9"/>
    <path class="ship-body" d="M16 0 2-6l3.5 6L2 6Z"/>
    <path class="ship-wing" d="M2-6l-6-4 2.5 6M2 6l-6 4 2.5-6"/>
    <circle class="ship-core" cx="5" cy="0" r="1.8"/>
  </g>`;
}
function reticleSvg(x, y, r) {
  const a = r + 13, b = 9;
  return `<g class="reticle">
    <path d="M${x-a} ${y-a+b}V${y-a}h${b}M${x+a-b} ${y-a}h${b}v${b}M${x+a} ${y+a-b}v${b}h-${b}M${x-a+b} ${y+a}h-${b}v-${b}"/>
  </g>`;
}
function celebrationArtSvg(kind) {
  return kind === "planet"
    ? `<svg viewBox="0 0 80 80" class="celebration-art" aria-hidden="true"><circle cx="40" cy="40" r="17" fill="none" stroke="#2ee6ff" stroke-width="2.5"/><ellipse cx="40" cy="40" rx="34" ry="11" fill="none" stroke="#ffd76a" stroke-width="2.5" transform="rotate(-16 40 40)"/><circle cx="34" cy="34" r="4" fill="#aef4ff"/></svg>`
    : `<svg viewBox="0 0 80 80" class="celebration-art" aria-hidden="true"><path d="M40 6l5 22 22-8-15 18 18 12-23 1 6 22-13-18-13 18 6-22-23-1 18-12-15-18 22 8Z" fill="none" stroke="#ffd76a" stroke-width="2.5" stroke-linejoin="round"/><circle cx="40" cy="40" r="5" fill="#2ee6ff"/></svg>`;
}
function skillRank(id) {
  const def = SKILL_BY_ID[id];
  if (!def) return 0;
  const raw = state.game.skills ? Number(state.game.skills[id]) || 0 : 0;
  return Math.max(0, Math.min(def.maxRank, Math.floor(raw)));
}
function spentSp() {
  return SKILLS.reduce((sum, s) => sum + skillRank(s.id) * s.cost, 0);
}
function totalSp() {
  // レベルアップごとに1SP。到達した最高レベル基準なので、XPが減っても購入済みは無効にならない
  return Math.max(0, (state.game.maxLevel || 1) - 1);
}
function availableSp() { return Math.max(0, totalSp() - spentSp()); }
function skillEffects() {
  const r = (id) => skillRank(id);
  return {
    distanceMult: 1
      + 0.10 * r("nav-ion") + 0.25 * r("nav-warp") + 0.40 * r("nav-sling")
      + 0.75 * r("nav-light") + 1.00 * r("nav-jump"),
    arrivalBonusXp: 30 * r("nav-arrival"),
    focusXpMult: 1 + 0.10 * r("foc-circuit") + 0.25 * r("foc-deep"),
    longSessionBonus: 0.15 * r("foc-long"), // 25分以上で加算
    dailyXpMult: 1 + 0.20 * r("foc-daily"),
    cycleBonusPer: 0.05 * r("foc-cycle"), // 完了サイクルごと（上限+30%）
    allXpMult: 1 + 0.50 * r("foc-awaken"),
    streakAdd: 0.05 * r("con-boost"),
    streakCap: 2.00 + 0.25 * r("con-cap"),
    streakExcessFactor: r("con-eternal") ? 1.5 : 1,
    tagDiversityBonus: 0.10 * r("con-tags"),
    weekendBonus: 0.20 * r("con-weekend"),
    dawnDuskBonus: 0.20 * r("con-dawn"),
  };
}
function distanceMultiplier() { return skillEffects().distanceMult; }

/* ---------- 星間航路：距離システム ----------
   基本は勉強1分 = 1km。航行系スキルで距離倍率が上がり、1時間に進む距離が増える。
   距離 = 累計集中分 × 距離倍率（km）。目的地までの距離は実距離のまま。 */
const START_PLACE = { id: "earth", name: "地球", km: 0, realKm: 0, color: "#3a7bd5", color2: "#7db3e8", desc: "出発地点", area: "宇宙" };
const DESTINATIONS = [
  { id: "iss",     name: "ISS",    km: 400,   realKm: 400,        color: "#9fd8e8", color2: "#e8f6ff", desc: "国際宇宙ステーション", area: "宇宙" },
  { id: "moon",    name: "月",     km: 384400,  realKm: 384400,     color: "#b8bcc9", color2: "#eef0f5", desc: "地球の衛星", area: "宇宙" },
  { id: "venus",   name: "金星",   km: 41900000,  realKm: 41900000,   color: "#d9a441", color2: "#f2d492", desc: "明けの明星", area: "宇宙" },
  { id: "mars",    name: "火星",   km: 78300000,  realKm: 78300000,   color: "#c1553b", color2: "#e08a63", desc: "赤い惑星", area: "宇宙" },
  { id: "mercury", name: "水星",   km: 91600000,  realKm: 91600000,   color: "#9a8f85", color2: "#c9beb2", desc: "太陽に最も近い惑星", area: "宇宙" },
  { id: "sun",     name: "太陽",   km: 149600000, realKm: 149600000,  color: "#e8760a", color2: "#ffc93a", desc: "太陽系の中心", area: "宇宙" },
  { id: "jupiter", name: "木星",   km: 628000000, realKm: 628000000,  color: "#c89b6d", color2: "#e8d3ae", desc: "太陽系最大の惑星", area: "宇宙" },
  { id: "saturn",  name: "土星",   km: 1275000000, realKm: 1275000000, color: "#cbb26a", color2: "#efe0b0", desc: "環を持つ惑星", area: "宇宙" },
  { id: "uranus",  name: "天王星", km: 2720000000, realKm: 2720000000, color: "#5fb8b5", color2: "#a8e0dd", desc: "横倒しの惑星", area: "宇宙" },
  { id: "neptune", name: "海王星", km: 4350000000, realKm: 4350000000, color: "#3556c9", color2: "#7d9bf0", desc: "太陽系最果ての惑星", area: "宇宙" },
];
function totalStudyMinutes() {
  return Math.floor(state.records.reduce((a, r) => a + (r.durationSec || 0), 0) / 60);
}
function totalStudyMinutesExact() {
  return state.records.reduce((a, r) => a + (r.durationSec || 0), 0) / 60;
}
function distanceKm() { return totalStudyMinutesExact() * distanceMultiplier(); }
function remainingStudyMinutes(kmDiff) {
  return Math.max(0, Math.ceil(kmDiff / distanceMultiplier()));
}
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
  if (!Number.isInteger(km)) return `${km.toFixed(1)}km`;
  return `${fmtNum(km)}km`;
}
function fmtXp(xp) {
  const v = Math.round(xp * 10) / 10;
  return Number.isInteger(v) ? fmtNum(v) : v.toFixed(1);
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
    const bonusXp = skillEffects().arrivalBonusXp * newly.length;
    if (bonusXp > 0) addXp(bonusXp);
    const p = newly[newly.length - 1];
    setTimeout(() => showPlaceCelebration(p, newly.length, bonusXp), 700);
  }
}
function showPlaceCelebration(place, count, bonusXp) {
  document.getElementById("celebrationEmoji").innerHTML = celebrationArtSvg("planet");
  document.getElementById("celebrationTitle").textContent = `${place.name}に到達！`;
  document.getElementById("celebrationBody").innerHTML =
    `<p>地球から ${fmtKm(distanceKm())}（勉強 ${fmtNum(totalStudyMinutes())}分）進んで、${esc(place.name)}（${esc(place.desc)}）に到達しました。</p>` +
    (count > 1 ? `<p class="note">一度に${count}か所に到達しました！</p>` : "") +
    (bonusXp > 0 ? `<p class="note">到達ボーナス +${fmtXp(bonusXp)} XP</p>` : "");
  document.getElementById("celebrationModal").classList.remove("hidden");
}
function placeListHtml(dist, cur, reached, hideDistance) {
  return DESTINATIONS.map((p) => {
    const done = reached.some((r) => r.id === p.id);
    const isCur = cur.id === p.id;
    return `<li class="${done ? "reached" : ""} ${isCur ? "current" : ""}">
      <span class="planet-dot" style="background:radial-gradient(circle at 32% 30%, ${p.color2}, ${p.color} 68%)"></span>
      <span class="planet-name">${esc(p.name)}</span>
      ${hideDistance ? "" : `<span class="planet-meta">地球から実距離 約${fmtKm(p.realKm)}（勉強 約${fmtNum(remainingStudyMinutes(p.km))}分で到達）</span>`}
      <span class="planet-status">${isCur ? "現在地" : done ? "到達済み" : hideDistance ? "未到達" : `あと${fmtKm(p.km - dist)}（勉強 約${fmtNum(remainingStudyMinutes(p.km - dist))}分）`}</span>
    </li>`;
  }).join("");
}

/* 進捗タブ：太陽系ビジュアル（楕円軌道・遠近・球体グラデーションで立体的に表現）
   配置は太陽系の図として見やすく手調整し、惑星・ラベルが重ならないようにしている。
   到達順（実距離順）は目的地リスト側で示す。 */
const SOLAR_LAYOUT = {
  // id: [軌道rx, 角度deg, 半径]（太陽中心 380,240 / ry = rx*0.40）
  mercury: [74, 200, 7],
  venus: [110, 300, 11],
  earth: [148, 145, 12],
  mars: [188, 20, 9],
  jupiter: [232, 190, 20],
  saturn: [272, 340, 16],
  uranus: [310, 130, 13],
  neptune: [345, 35, 13],
};
function solarPos(id) {
  const [rx, deg] = SOLAR_LAYOUT[id];
  const rad = (deg * Math.PI) / 180;
  return { x: 380 + rx * Math.cos(rad), y: 240 + rx * 0.40 * Math.sin(rad), rx };
}
let progressZoom = "in"; // "in"=現在地と次の目標のみ / "out"=太陽系全体
function renderProgress() {
  const dist = distanceKm();
  const cur = currentPlace(dist);
  const next = nextPlace(dist);
  const reached = reachedPlaces();
  document.getElementById("progressSummary").innerHTML =
    `<div class="progress-stat"><span class="progress-num">${fmtKm(dist)}</span><span class="progress-cap">地球からの距離（累計勉強 ${fmtNum(totalStudyMinutes())}分・速度 1時間で${fmtKm(60 * distanceMultiplier())}／倍率×${distanceMultiplier().toFixed(2)}）</span></div>` +
    `<div class="progress-stat"><span class="progress-num">${esc(cur.name)}</span><span class="progress-cap">現在地（${esc(cur.desc)}）</span></div>` +
    `<div class="progress-stat"><span class="progress-num">${next ? `あと${fmtKm(next.km - dist)}` : "到達完了"}</span><span class="progress-cap">${next ? `次の目的地：${esc(next.name)}（勉強 約${fmtNum(remainingStudyMinutes(next.km - dist))}分）` : "全目的地到達"}</span></div>`;
  const W = 760, H = 480, CX = 380, CY = 240;
  const all = [START_PLACE, ...DESTINATIONS];
  const byId = (id) => all.find((p) => p.id === id);
  // 星空（奥行き: 小さく暗い星〜大きく明るい星）
  let seed = 987654321;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  let stars = "";
  for (let i = 0; i < 170; i += 1) {
    const depth = rand();
    stars += `<circle cx="${(rand() * W).toFixed(1)}" cy="${(rand() * H).toFixed(1)}" r="${(0.5 + depth * 1.5).toFixed(2)}" class="map-star${depth > 0.86 ? " twinkle" : ""}" opacity="${(0.25 + depth * 0.7).toFixed(2)}"${depth > 0.86 ? ` style="animation-delay:${(rand() * 3).toFixed(1)}s"` : ""}/>`;
  }
  // 楕円軌道（手前が明るく、奥が暗いグラデーションで奥行きを出す）
  const orbits = Object.entries(SOLAR_LAYOUT).map(([id, [rx]]) => {
    const p = byId(id);
    const isNextOrbit = next && next.id === id;
    return `<ellipse cx="${CX}" cy="${CY}" rx="${rx}" ry="${(rx * 0.40).toFixed(1)}" class="orbit${isNextOrbit ? " orbit-next" : ""}" stroke="url(#orbitGrad)"/>` +
      (id === "earth" ? `<ellipse cx="${CX}" cy="${CY}" rx="${rx}" ry="${(rx * 0.40).toFixed(1)}" class="orbit-route"/>` : "");
  }).join("");
  // 天体の描画データ
  const earthPos = solarPos("earth");
  const bodies = [];
  for (const [id, [, , r]] of Object.entries(SOLAR_LAYOUT)) {
    const pos = solarPos(id);
    const depthScale = 0.82 + ((pos.y - (CY - 140)) / 280) * 0.36; // 手前ほど大きく
    bodies.push({ p: byId(id), x: pos.x, y: pos.y, r: r * depthScale });
  }
  bodies.push({ p: byId("moon"), x: earthPos.x - 30, y: earthPos.y - 24, r: 5.5, satellite: true });
  bodies.push({ p: byId("iss"), x: earthPos.x + 27, y: earthPos.y - 19, r: 5, satellite: true });
  bodies.push({ p: byId("sun"), x: CX, y: CY, r: 34 });
  bodies.sort((a, b) => a.y - b.y); // 奥から描く
  const labelFor = (b, done, isCur, isNext) => {
    const p = b.p;
    let lx = b.x, ly = b.y + b.r + 19, anchor = "middle";
    if (p.id === "moon") { lx = b.x - 14; ly = b.y - 12; anchor = "end"; }
    else if (p.id === "iss") { lx = b.x + 16; ly = b.y - 14; anchor = "start"; }
    else if (p.id === "sun") { lx = b.x + 18; ly = b.y + b.r + 24; }
    else if (p.id === "jupiter") { lx = b.x - b.r - 8; ly = b.y + 5; anchor = "end"; }
    else if (p.id === "saturn") { ly = b.y - b.r - 16; }
    else if (p.id === "neptune") { lx = b.x + 4; ly = b.y + b.r + 20; }
    else if (p.id === "uranus") { ly = b.y + b.r + 20; }
    else if (p.id === "mercury") { lx = b.x - 6; ly = b.y - b.r - 14; anchor = "end"; }
    else if (p.id === "venus") { ly = b.y - b.r - 13; }
    else if (p.id === "mars") { ly = b.y - b.r - 13; }
    lx = Math.max(8, Math.min(W - 8, lx));
    const showSub = isCur || isNext;
    const sub = isCur ? (p.id === "earth" ? "現在地・出発地点" : "現在地") : "次の目的地";
    const subY = ly < b.y ? ly - 16 : ly + 16;
    return `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" class="map-label" text-anchor="${anchor}">${esc(p.name)}</text>` +
      (showSub ? `<text x="${lx.toFixed(1)}" y="${subY.toFixed(1)}" class="map-sub" text-anchor="${anchor}">${esc(sub)}</text>` : "");
  };
  const bodySvg = bodies.map((b) => {
    const p = b.p;
    const done = p.id === "earth" || reached.some((r) => r.id === p.id);
    const isCur = cur.id === p.id;
    const isNext = next && next.id === p.id;
    let art = "";
    if (p.id === "iss") {
      art = `<g class="iss-art" transform="translate(${b.x.toFixed(1)} ${b.y.toFixed(1)})">
        <rect x="-13" y="-3.5" width="9" height="7" rx="1" class="iss-panel"/>
        <rect x="4" y="-3.5" width="9" height="7" rx="1" class="iss-panel"/>
        <rect x="-4.5" y="-2.2" width="9" height="4.4" rx="2" class="iss-body"/>
      </g>`;
    } else {
      art = `<ellipse cx="${b.x.toFixed(1)}" cy="${(b.y + b.r * 0.92).toFixed(1)}" rx="${(b.r * 0.95).toFixed(1)}" ry="${(b.r * 0.26).toFixed(1)}" class="body-shadow"/>` +
        (p.id === "saturn" ? `<ellipse cx="${b.x.toFixed(1)}" cy="${b.y.toFixed(1)}" rx="${(b.r * 1.85).toFixed(1)}" ry="${(b.r * 0.52).toFixed(1)}" class="saturn-ring back"/>` : "") +
        `<circle cx="${b.x.toFixed(1)}" cy="${b.y.toFixed(1)}" r="${b.r.toFixed(1)}" fill="url(#grad-${p.id})" class="map-orb"/>` +
        `<ellipse cx="${(b.x - b.r * 0.36).toFixed(1)}" cy="${(b.y - b.r * 0.42).toFixed(1)}" rx="${(b.r * 0.42).toFixed(1)}" ry="${(b.r * 0.26).toFixed(1)}" class="body-highlight"/>` +
        (p.id === "jupiter" ? `<path d="M ${(b.x - b.r * 0.92).toFixed(1)} ${(b.y - b.r * 0.28).toFixed(1)} Q ${b.x.toFixed(1)} ${(b.y - b.r * 0.05).toFixed(1)} ${(b.x + b.r * 0.92).toFixed(1)} ${(b.y - b.r * 0.28).toFixed(1)}" class="jupiter-band"/><path d="M ${(b.x - b.r * 0.98).toFixed(1)} ${(b.y + b.r * 0.3).toFixed(1)} Q ${b.x.toFixed(1)} ${(b.y + b.r * 0.52).toFixed(1)} ${(b.x + b.r * 0.98).toFixed(1)} ${(b.y + b.r * 0.3).toFixed(1)}" class="jupiter-band"/>` : "") +
        (p.id === "saturn" ? `<path d="M ${(b.x - b.r * 1.85).toFixed(1)} ${b.y.toFixed(1)} A ${(b.r * 1.85).toFixed(1)} ${(b.r * 0.52).toFixed(1)} 0 0 0 ${(b.x + b.r * 1.85).toFixed(1)} ${b.y.toFixed(1)}" class="saturn-ring front"/>` : "") +
        (p.id === "sun" ? `<circle cx="${CX}" cy="${CY}" r="46" class="sun-corona"/><circle cx="${CX}" cy="${CY}" r="58" class="sun-corona outer"/>` : "");
    }
    return `<g class="map-body ${done ? "reached" : "locked"} ${isCur ? "current" : ""} ${isNext ? "next" : ""} ${!isCur && !isNext ? "dim" : ""}" data-body="${p.id}">
      ${isCur ? `<circle cx="${b.x.toFixed(1)}" cy="${b.y.toFixed(1)}" r="${(b.r + 11).toFixed(1)}" class="map-current-ring"/>` : ""}
      ${isNext ? `<circle cx="${b.x.toFixed(1)}" cy="${b.y.toFixed(1)}" r="${(b.r + 10).toFixed(1)}" class="map-pulse"/><circle cx="${b.x.toFixed(1)}" cy="${b.y.toFixed(1)}" r="${(b.r + 16).toFixed(1)}" class="map-next-ring"/>` : ""}
      ${art}
      ${isCur ? reticleSvg(b.x, b.y, b.r) + shipMarkerSvg(b.x + b.r + 22, b.y + b.r + 14, 0.85, -18) : ""}
    </g>`;
  }).join("");
  const labelSvg = bodies.map((b) => {
    const p = b.p;
    const done = p.id === "earth" || reached.some((r) => r.id === p.id);
    const isCur = cur.id === p.id;
    const isNext = next && next.id === p.id;
    return `<g class="map-body map-labels ${done ? "reached" : "locked"} ${isCur ? "current" : ""} ${isNext ? "next" : ""} ${!isCur && !isNext ? "dim" : ""}" data-body="${p.id}">${labelFor(b, done, isCur, isNext)}</g>`;
  }).join("");
  const defs = all.map((p) => `<radialGradient id="grad-${p.id}" cx="34%" cy="30%" r="82%">
      <stop offset="0%" stop-color="${p.color2}"/><stop offset="55%" stop-color="${p.color}"/><stop offset="100%" stop-color="#0a0e2a"/>
    </radialGradient>`).join("") +
    `<linearGradient id="orbitGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="rgba(130,165,255,.16)"/><stop offset="55%" stop-color="rgba(130,165,255,.38)"/><stop offset="100%" stop-color="rgba(90,230,255,.75)"/>
    </linearGradient>
    <radialGradient id="nebulaA" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="rgba(96,80,220,.34)"/><stop offset="100%" stop-color="rgba(96,80,220,0)"/></radialGradient>
    <radialGradient id="nebulaB" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="rgba(0,190,220,.22)"/><stop offset="100%" stop-color="rgba(0,190,220,0)"/></radialGradient>`;
  const zoomInBtn = document.getElementById("zoomInBtn");
  const zoomOutBtn = document.getElementById("zoomOutBtn");
  if (zoomInBtn && zoomOutBtn) {
    zoomInBtn.classList.toggle("active", progressZoom === "in");
    zoomOutBtn.classList.toggle("active", progressZoom === "out");
    zoomInBtn.onclick = () => { progressZoom = "in"; renderProgress(); };
    zoomOutBtn.onclick = () => { progressZoom = "out"; renderProgress(); };
  }
  if (progressZoom === "in") {
    // ズームイン：現在地と次の目標のみを大きく表示し、残り距離と進捗を示す
    const bigBody = (p, x, y, r, tag) => {
      const art = p.id === "iss"
        ? `<g transform="translate(${x} ${y}) scale(3.2)"><rect x="-13" y="-3.5" width="9" height="7" rx="1" class="iss-panel"/><rect x="4" y="-3.5" width="9" height="7" rx="1" class="iss-panel"/><rect x="-4.5" y="-2.2" width="9" height="4.4" rx="2" class="iss-body"/></g>`
        : `${p.id === "saturn" ? `<ellipse cx="${x}" cy="${y}" rx="${r * 1.85}" ry="${r * 0.52}" class="saturn-ring back"/>` : ""}` +
          `<circle cx="${x}" cy="${y}" r="${r}" fill="url(#grad-${p.id})" class="map-orb"/>` +
          `<ellipse cx="${x - r * 0.36}" cy="${y - r * 0.42}" rx="${r * 0.42}" ry="${r * 0.26}" class="body-highlight"/>` +
          (p.id === "saturn" ? `<path d="M ${x - r * 1.85} ${y} A ${r * 1.85} ${r * 0.52} 0 0 0 ${x + r * 1.85} ${y}" class="saturn-ring front"/>` : "") +
          (p.id === "sun" ? `<circle cx="${x}" cy="${y}" r="${r + 16}" class="sun-corona"/><circle cx="${x}" cy="${y}" r="${r + 30}" class="sun-corona outer"/>` : "");
      return `<circle cx="${x}" cy="${y}" r="${r + 14}" class="${tag === "現在地" ? "map-current-ring" : "map-pulse"}"/>${art}
        <text x="${x}" y="${y + r + 42}" class="zoom-name" text-anchor="middle">${esc(p.name)}</text>
        <text x="${x}" y="${y + r + 66}" class="zoom-sub" text-anchor="middle">${tag}・${esc(p.desc)}</text>`;
    };
    let zoomSvg;
    if (next) {
      const span = Math.max(1, next.km - cur.km);
      const frac = Math.min(1, Math.max(0, (dist - cur.km) / span));
      const x1 = 170, x2 = 590, y = 205;
      const rocketX = x1 + (x2 - x1) * frac;
      zoomSvg = `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true"><defs>${defs}</defs>
        <ellipse cx="150" cy="105" rx="230" ry="120" fill="url(#nebulaA)"/>
        <ellipse cx="640" cy="400" rx="250" ry="130" fill="url(#nebulaB)"/>
        ${stars}
        <line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" class="zoom-route"/>
        <line x1="${x1}" y1="${y}" x2="${rocketX.toFixed(1)}" y2="${y}" class="zoom-route-done"/>
        ${bigBody(cur, x1, y, 62, "現在地")}
        ${bigBody(next, x2, y, 62, "次の目標")}
        ${shipMarkerSvg(rocketX, y - 34, 1.15, 0)}
        <text x="${W / 2}" y="392" class="zoom-distance" text-anchor="middle">あと ${fmtKm(next.km - dist)}（勉強 約${fmtNum(remainingStudyMinutes(next.km - dist))}分）</text>
        <rect x="170" y="412" width="420" height="12" rx="6" class="zoom-bar-bg"/>
        <rect x="170" y="412" width="${(420 * frac).toFixed(1)}" height="12" rx="6" class="zoom-bar-fill"/>
        <text x="${W / 2}" y="450" class="zoom-sub" text-anchor="middle">${esc(cur.name)}から${esc(next.name)}まで ${fmtKm(span)} 中 ${fmtKm(Math.max(0, dist - cur.km))} 進行（${Math.floor(frac * 100)}%）</text>
      </svg>`;
    } else {
      zoomSvg = `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true"><defs>${defs}</defs>${stars}
        ${bigBody(cur, W / 2, 205, 72, "現在地")}
        <text x="${W / 2}" y="392" class="zoom-distance" text-anchor="middle">全目的地到達！</text>
      </svg>`;
    }
    document.getElementById("spaceMap").innerHTML = zoomSvg;
  } else {
    document.getElementById("spaceMap").innerHTML =
      `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true"><defs>${defs}</defs>
        <ellipse cx="150" cy="105" rx="230" ry="120" fill="url(#nebulaA)"/>
        <ellipse cx="640" cy="400" rx="250" ry="130" fill="url(#nebulaB)"/>
        ${stars}${orbits}${bodySvg}${labelSvg}
      </svg>`;
  }
  const mapEl = document.getElementById("spaceMap");
  if (mapEl.scrollWidth > mapEl.clientWidth) mapEl.scrollLeft = (mapEl.scrollWidth - mapEl.clientWidth) / 2;
  document.getElementById("progressPlanetList").innerHTML = placeListHtml(dist, cur, reached, progressZoom === "out");
}


/* デイリー候補（自動判定のみ）: [id, タイトル, XP, 自動判定タイプ, 目標値]
   タイプ: focusMin=今日の合計集中分 / sessions=記録回数 / cycles=ポモドーロ完了サイクル数
           distinctTags=タグ種類数 / singleMin=1セッションの集中分 / sameTagMin=同じタグの合計分
   手動チェック型は含めない。すべて今日の記録から自動で判定できる。 */
const DAILY_CANDIDATES = [
  ["d01", "5分だけでも集中する", 10, "focusMin", 5],
  ["d02", "10分集中する", 10, "focusMin", 10],
  ["d03", "15分集中する", 10, "focusMin", 15],
  ["d04", "20分集中する", 15, "focusMin", 20],
  ["d05", "25分集中する", 15, "focusMin", 25],
  ["d06", "30分集中する", 20, "focusMin", 30],
  ["d07", "40分集中する", 25, "focusMin", 40],
  ["d08", "45分集中する", 30, "focusMin", 45],
  ["d09", "50分集中する", 30, "focusMin", 50],
  ["d10", "60分集中する", 30, "focusMin", 60],
  ["d11", "75分集中する", 35, "focusMin", 75],
  ["d12", "90分集中する", 40, "focusMin", 90],
  ["d13", "今日の勉強を記録する", 10, "sessions", 1],
  ["d14", "勉強を2セッション記録する", 20, "sessions", 2],
  ["d15", "勉強を3セッション記録する", 25, "sessions", 3],
  ["d16", "勉強を4セッション記録する", 30, "sessions", 4],
  ["d17", "ポモドーロを1サイクル完了して記録する", 15, "cycles", 1],
  ["d18", "ポモドーロを2サイクル完了して記録する", 25, "cycles", 2],
  ["d19", "ポモドーロを3サイクル完了して記録する", 30, "cycles", 3],
  ["d20", "ポモドーロを4サイクル完了して記録する", 35, "cycles", 4],
  ["d21", "2種類のタグで勉強する", 20, "distinctTags", 2],
  ["d22", "3種類のタグで勉強する", 25, "distinctTags", 3],
  ["d23", "1セッションで10分以上集中する", 10, "singleMin", 10],
  ["d24", "1セッションで15分以上集中する", 15, "singleMin", 15],
  ["d25", "1セッションで20分以上集中する", 15, "singleMin", 20],
  ["d26", "1セッションで25分以上集中する", 20, "singleMin", 25],
  ["d27", "1セッションで30分以上集中する", 25, "singleMin", 30],
  ["d28", "1セッションで45分以上集中する", 30, "singleMin", 45],
  ["d29", "同じタグで合計10分勉強する", 15, "sameTagMin", 10],
  ["d30", "同じタグで合計20分勉強する", 20, "sameTagMin", 20],
  ["d31", "同じタグで合計30分勉強する", 25, "sameTagMin", 30],
  ["d32", "同じタグで合計45分勉強する", 30, "sameTagMin", 45],
  ["d33", "同じタグで合計60分勉強する", 35, "sameTagMin", 60],
].map(([id, title, xp, type, target]) => ({ id, title, xp, type, target }));

const XP_PER_LEVEL = 60;
function levelInfo(xp) {
  // 60XPで1レベル固定
  const safeXp = Math.max(0, Number(xp) || 0);
  const level = Math.floor(safeXp / XP_PER_LEVEL) + 1;
  const base = (level - 1) * XP_PER_LEVEL;
  const next = level * XP_PER_LEVEL;
  return { level, base, next, inLevel: safeXp - base, progress: (safeXp - base) / XP_PER_LEVEL };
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
    const awarded = awardXp(task.xp || 10, "daily", { date: dateStr, hour: new Date().getHours() });
    state.taskLogs[dateStr][task.id] = awarded; // 取り消し時に同額を引くため付与額を保存
    if (!silent) toast(`「${task.title}」達成！ +${fmtXp(awarded)} XP`);
  } else {
    const awarded = typeof state.taskLogs[dateStr][task.id] === "number"
      ? state.taskLogs[dateStr][task.id] : (task.xp || 10);
    delete state.taskLogs[dateStr][task.id];
    addXp(-awarded);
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
    const amount = awardXp(ALL_CLEAR_BONUS_XP, "daily", { date: today, hour: new Date().getHours() });
    state.dailyBonus[today] = amount;
    toast(`デイリー全達成ボーナス！ +${fmtXp(amount)} XP`);
    return true;
  }
  if (!allDone && awarded) {
    const amount = typeof state.dailyBonus[today] === "number" ? state.dailyBonus[today] : ALL_CLEAR_BONUS_XP;
    delete state.dailyBonus[today];
    addXp(-amount);
    return true;
  }
  return false;
}
function streakDays() {
  // 集中記録のある日が何日連続しているか（今日まだなら昨日までで数える）
  const days = new Set(state.records.map((r) => r.date));
  const today = todayStr();
  let cursor = days.has(today) ? today : addDays(today, -1);
  let count = 0;
  while (days.has(cursor)) {
    count += 1;
    cursor = addDays(cursor, -1);
  }
  return count;
}
function streakMultiplier(days) {
  // 2日連続×1.10、以降1日ごとに+5%、上限×2.00（スキルで上乗せ・上限拡張・上乗せ増幅）
  const d = days == null ? streakDays() : days;
  if (d < 2) return 1;
  const fx = skillEffects();
  const base = 1.10 + 0.05 * (d - 2) + fx.streakAdd;
  const boosted = 1 + (base - 1) * fx.streakExcessFactor;
  return Math.min(fx.streakCap, boosted);
}
/* XP付与: 基礎XPに連続倍率とスキル効果を掛けて実際に加算し、付与額を返す。
   kind: "focus"（集中1分=1XP）/ "daily"（デイリー） */
function awardXp(baseXp, kind, ctx) {
  const c = ctx || {};
  const fx = skillEffects();
  let mult = streakMultiplier() * fx.allXpMult;
  if (kind === "focus") {
    mult *= fx.focusXpMult;
    if ((c.minutes || 0) >= 25) mult *= 1 + fx.longSessionBonus;
    mult *= 1 + Math.min(0.30, fx.cycleBonusPer * (c.cycles || 0));
  } else if (kind === "daily") {
    mult *= fx.dailyXpMult;
  }
  const dateStr = c.date || todayStr();
  const distinctTags = new Set(recordsOn(dateStr).map((r) => r.tagId).filter(Boolean)).size;
  if (distinctTags >= 2) mult *= 1 + fx.tagDiversityBonus;
  const dow = parseDate(dateStr).getDay();
  if (dow === 0 || dow === 6) mult *= 1 + fx.weekendBonus;
  const hour = c.hour == null ? new Date().getHours() : c.hour;
  if (hour < 9 || hour >= 21) mult *= 1 + fx.dawnDuskBonus;
  const amount = Math.round(baseXp * mult * 10) / 10;
  addXp(amount);
  return amount;
}

/* レベル特典: 称号のみ */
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
  document.getElementById("celebrationEmoji").innerHTML = celebrationArtSvg("star");
  document.getElementById("celebrationTitle").textContent = `レベルアップ！ Lv.${toLevel}`;
  document.getElementById("celebrationBody").innerHTML =
    `<p>称号「${esc(titleForLevel(toLevel))}」</p>` +
    `<p class="celebration-sp">所有スキルポイント：<strong>${availableSp()} SP</strong></p>` +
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
    items.push(`スキルポイント +${level - beforeMax}（残り ${availableSp()} SP）`);
    for (const t of TITLES) {
      if (t.level > beforeMax && t.level <= level && t.level > 1) {
        items.push(`新しい称号「${t.name}」を獲得`);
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
function renderGame() {
  const info = levelInfo(state.game.xp);
  const pct = Math.round(info.progress * 100);
  document.getElementById("levelLabel").textContent = `Lv.${info.level}`;
  document.getElementById("titleLabel").textContent = titleForLevel(info.level);
  const days = streakDays();
  document.getElementById("streakLabel").textContent =
    `${days}日連続 ×${streakMultiplier(days).toFixed(2)}`;
  const sp = availableSp();
  const spBadge = document.getElementById("spBadge");
  spBadge.textContent = `SP ${sp}`;
  spBadge.classList.toggle("zero", sp <= 0); // 所有SPは常時表示、未使用があるときだけ強調
  document.getElementById("xpBar").style.width = `${pct}%`;
  document.getElementById("xpBarWrap").setAttribute("aria-valuenow", String(Math.round(info.inLevel)));
  document.getElementById("xpLabel").textContent =
    `${fmtXp(info.inLevel)} / ${XP_PER_LEVEL} XP（次のレベルまで ${fmtXp(info.next - state.game.xp)} XP・累計 ${fmtXp(state.game.xp)} XP）`;
  const today = todayStr();
  const doneCount = dailyTasksFor(today).filter((t) => isTaskDone(today, t.id)).length;
  document.getElementById("dailyCount").textContent = `${doneCount}/3`;
}



/* ---------- スキルツリーUI ---------- */
function skillPrereqMet(skill) {
  return skill.requires.every((req) => skillRank(req.id) >= req.rank);
}
function renderSkillTree() {
  const info = levelInfo(state.game.xp);
  const fx = skillEffects();
  const days = streakDays();
  document.getElementById("skillSummary").innerHTML =
    `<span class="skill-sp">SP ${availableSp()}</span>` +
    `<span>Lv.${info.level}「${esc(titleForLevel(info.level))}」</span>` +
    `<span>速度 1時間で${fmtKm(60 * fx.distanceMult)}（×${fx.distanceMult.toFixed(2)}）</span>` +
    `<span>${days}日連続 ×${streakMultiplier(days).toFixed(2)}</span>`;
  document.getElementById("skillRespecBtn").disabled = spentSp() === 0;
  const tree = document.getElementById("skillTree");
  tree.innerHTML = SKILL_BRANCHES.map((branch) => {
    const nodes = SKILLS.filter((s) => s.branch === branch.id).map((s) => {
      const rank = skillRank(s.id);
      const maxed = rank >= s.maxRank;
      const prereqMet = skillPrereqMet(s);
      const afford = availableSp() >= s.cost;
      const canBuy = !maxed && prereqMet && afford;
      const stateClass = maxed ? "maxed" : rank > 0 ? "owned" : canBuy ? "buyable" : "locked";
      const reqText = s.requires.length
        ? s.requires.map((req) => `${SKILL_BY_ID[req.id].name} Lv.${req.rank}`).join("＋")
        : "前提なし";
      const pips = Array.from({ length: s.maxRank }, (_, i) =>
        `<i class="skill-pip${i < rank ? " on" : ""}"></i>`).join("");
      const status = maxed ? "MAX" : !prereqMet ? "前提未達" : !afford ? "SP不足" : `SP ${s.cost} で強化`;
      return `<button type="button" class="skill-node ${stateClass}" data-skill-id="${s.id}" ${canBuy ? "" : "disabled"}
          aria-label="${esc(s.name)} ランク${rank}/${s.maxRank} ${status}">
          <span class="skill-node-head"><span class="skill-icon" aria-hidden="true">${skillIconSvg(s.icon)}</span>
          <span class="skill-name">${esc(s.name)}</span><span class="skill-rank">Lv.${rank}/${s.maxRank}</span></span>
          <span class="skill-pips">${pips}</span>
          <span class="skill-desc">${esc(s.desc)}</span>
          <span class="skill-meta"><span>前提: ${esc(reqText)}</span><span class="skill-cost">${status}</span></span>
        </button>`;
    }).join("");
    return `<section class="skill-branch branch-${branch.id}">
      <h3><span class="skill-icon">${skillIconSvg(branch.icon)}</span> ${esc(branch.name)}</h3>
      <p class="note">${esc(branch.desc)}</p>
      <div class="skill-nodes">${nodes}</div>
    </section>`;
  }).join("");
  tree.querySelectorAll("[data-skill-id]").forEach((btn) => {
    btn.addEventListener("click", () => buySkill(btn.dataset.skillId));
  });
}
function buySkill(id) {
  const skill = SKILL_BY_ID[id];
  if (!skill) return;
  if (skillRank(id) >= skill.maxRank || !skillPrereqMet(skill) || availableSp() < skill.cost) return;
  state.game.skills[id] = skillRank(id) + 1;
  save();
  renderSkillTree();
  renderGame();
  renderProgress();
  syncPlaces(true); // 距離倍率上昇で目的地に到達したらお祝い＋到達ボーナス
  toast(`「${skill.name}」を Lv.${skillRank(id)} に強化しました`);
}
function openSkillTree() {
  renderSkillTree();
  document.getElementById("skillModal").classList.remove("hidden");
}
function closeSkillTree() {
  document.getElementById("skillModal").classList.add("hidden");
}
document.getElementById("playerCardBtn").addEventListener("click", openSkillTree);
document.getElementById("skillCloseBtn").addEventListener("click", closeSkillTree);
document.getElementById("skillModal").addEventListener("click", (e) => {
  if (e.target === e.currentTarget) closeSkillTree();
});
document.getElementById("skillRespecBtn").addEventListener("click", () => {
  if (spentSp() === 0) return;
  if (!confirm(`スキルを振り直しますか？使用した ${spentSp()} SP が全て戻ります（距離倍率は初期値に戻ります）。`)) return;
  state.game.skills = {};
  save();
  renderSkillTree();
  renderGame();
  renderProgress();
  toast("スキルを振り直しました");
});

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
    ? `${document.getElementById("timeLabel").textContent} ${timer.phase === "focus" ? "集中" : "休憩"} | Stardy`
    : "Stardy | 勉強管理アプリ";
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
  const record = {
    id: uid(),
    date: todayStr(),
    tagId: pendingTagId,
    durationSec: totalSec,
    cycles,
    endedAt: new Date().toISOString(),
    xpEarned: 0,
  };
  state.records.push(record);
  // 集中1分 = 1XP（連続倍率・スキル効果込み）。削除時に同額を引けるよう記録に保存する
  record.xpEarned = awardXp(totalSec / 60, "focus", {
    minutes: totalSec / 60, cycles, tagId: pendingTagId, date: record.date, hour: new Date().getHours(),
  });
  save();
  closeTagModal();
  resetTimer();
  reconcileAutoTasks();
  renderAll();
  syncPlaces(true);
  renderProgress();
  toast(`「${tag.name}」${formatDuration(totalSec)}を記録しました（+${fmtXp(record.xpEarned)} XP・${fmtKm((totalSec / 60) * distanceMultiplier())} 進みました）`);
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
      const target = state.records.find((r) => r.id === btn.dataset.deleteRecord);
      if (target && target.xpEarned) addXp(-target.xpEarned);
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

let statsTagFilter = "all";
function renderStats() {
  const { year, month } = statsCursor;
  document.getElementById("monthTitle").textContent = `${year}年${month + 1}月`;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthPrefix = `${year}-${String(month + 1).padStart(2, "0")}-`;
  const allMonthRecords = state.records.filter((r) => r.date.startsWith(monthPrefix));
  const monthRecords = statsTagFilter === "all" ? allMonthRecords : allMonthRecords.filter((r) => r.tagId === statsTagFilter);
  if (statsTagFilter !== "all" && !state.tags.some((t) => t.id === statsTagFilter)) statsTagFilter = "all";
  const filterEl = document.getElementById("statsTagFilter");
  filterEl.innerHTML = `<option value="all">すべて</option>` +
    state.tags.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("");
  filterEl.value = statsTagFilter;
  const cumSec = state.records.filter((r) => statsTagFilter === "all" || r.tagId === statsTagFilter).reduce((s, r) => s + r.durationSec, 0);
  document.getElementById("tagCumulative").textContent = `${statsTagFilter === "all" ? "全タグ" : tagById(statsTagFilter).name}の累計勉強時間：${formatDuration(cumSec)}`;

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
}
document.getElementById("statsTagFilter").addEventListener("change", (e) => {
  statsTagFilter = e.target.value;
  renderStats();
});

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
  list.innerHTML = tasks.map((task) => {
    const done = isTaskDone(today, task.id);
    const p = autoProgress(task, today);
    const progressPct = Math.min(100, (p.current / p.target) * 100);
    const progressText = p.unit === "分"
      ? `${formatDuration(p.current * 60)} / ${p.target}分`
      : `${Math.floor(p.current)} / ${p.target}${p.unit}`;
    return `<li class="task-item ${done ? "done" : ""}" data-task-id="${esc(task.id)}">
      <span class="task-check" aria-hidden="true">${done ? "✓" : ""}</span>
      <div class="task-main">
        <div class="task-title">${esc(task.title)}${done ? `<span class="task-done-chip">達成</span>` : ""}</div>
        <div class="task-meta">
          <span class="task-xp">+${task.xp} XP</span>
          <span>${done ? "達成済み" : progressText}</span>
        </div>
        <div class="task-progress"><div class="task-progress-fill" style="width:${progressPct}%"></div></div>
      </div>
    </li>`;
  }).join("");
}
function openDaily() {
  reconcileAutoTasks();
  renderDaily();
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
    closeSkillTree();
    document.getElementById("celebrationModal").classList.add("hidden");
  }
});

/* ---------- 設定 ---------- */
document.getElementById("soundToggle").addEventListener("change", (e) => {
  state.settings.sound = e.target.checked;
  save();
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
      toast("Stardyのデータではないようです");
      return;
    }
    if (!confirm("現在のデータを読み込んだ内容で置き換えますか？")) return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
    state = loadState();
    resetTimer();
    initSettingsInputs();
    syncPerks(true);
    reconcileAutoTasks();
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
}

/* ---------- タブ切り替え ---------- */
document.querySelectorAll(".tabs button").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tabs button").forEach((b) =>
      b.classList.toggle("active", b === btn));
    document.querySelectorAll("[data-panel]").forEach((panel) => {
      const show = panel.dataset.panel === btn.dataset.tab;
      panel.classList.toggle("hidden", !show);
      if (show) { panel.classList.remove("panel-enter"); void panel.offsetWidth; panel.classList.add("panel-enter"); }
    });
    if (btn.dataset.tab === "stats") renderStats();
    if (btn.dataset.tab === "progress") renderProgress();
  });
});

/* ---------- 初期化 ---------- */
function renderAll() {
  renderTagManage();
  renderStats();
  renderDaily();
  renderProgress();
  renderTimer();
}

bindMinuteInput("focusMin", "focusMin");
bindMinuteInput("breakMin", "breakMin");
initSettingsInputs();
resetTimer();
syncPerks(true);
reconcileAutoTasks();
syncPlaces(false);
renderAll();
setInterval(tick, 200);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => { /* PWA非対応環境では無視 */ });
  });
}
