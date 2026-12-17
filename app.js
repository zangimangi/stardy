"use strict";

/* Stardy: ポモドーロ + 学習記録 + デイリー（自動判定候補から日替わり）+ レベル・スキルツリー
   データは localStorage の単一JSON (study-quest-v1) に集約して保存する。 */

const STORAGE_KEY = "study-quest-v1";
const RING_CIRCUMFERENCE = 553; // 2 * pi * 88

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function defaultState() {
  return {
    version: 1,
    settings: { focusMin: 25, breakMin: 5, sound: true, bgTheme: "auto" },
    tags: [], // デフォルトタグなし。設定または記録時に追加する
    selectedTagId: null,
    records: [], // {id, date, tagId, durationSec, cycles, endedAt}
    taskLogs: {}, // {"YYYY-MM-DD": {candidateId: true}}
    dailyBonus: {}, // {"YYYY-MM-DD": true} 全達成ボーナス付与済みの日
    legacyDefaultTagsRemoved: false, // 旧版デフォルトタグの自動除去を一度だけ行うためのフラグ
    game: {
      xp: 0,
      xpScheme: 3, // 3 = Lv1〜3:20XP、Lv4〜10:30XP、Lv11〜20:45XP、Lv21以降:60XP
      skills: {}, // {skillId: rank}
      skillTreeVersion: 5, // 5 = 基礎性能（速度/経験値分離）／ブースト性能の2ツリー
      skillRefundNotice: false, // 旧ツリーのSP返還を知らせる表示
      skillNotice: "", // スキルツリー移行のお知らせ文
      maxLevel: 1, // 到達した最高レベル（SP総数の基準）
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
    if (!["auto", "earth", "iss", "moon", "venus", "mars", "mercury", "sun", "jupiter", "saturn", "uranus", "neptune"].includes(result.settings.bgTheme)) {
      result.settings.bgTheme = "auto";
    }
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
    // XP制度の移行: 旧制度からレベル帯ごとの必要XP（Lv1〜3:20、Lv4〜10:30、
    // Lv11〜20:45、Lv21以降:60）へ。現在のレベルとレベル内のXP（端数）を
    // 保って累計XPを換算し、レベル・SPが下がらないようにする。
    if (!result.game.skills || typeof result.game.skills !== "object" || Array.isArray(result.game.skills)) {
      result.game.skills = {};
    }
    // スキルツリー移行（v47: 2本化、v48: 基礎性能の速度/経験値スキル分離と
    // デイリー拡張端子・改の最終直前への配置変更）: 旧ツリーで使ったSPは
    // 全額返還して未振り分けに戻す。レベル・XP・記録・タグは保持し、
    // 到達済み最大距離（maxDistanceKm）も保持するので到達済み天体・
    // テーマ解放は巻き戻らない。
    if (!parsed.game || parsed.game.skillTreeVersion !== 5) {
      if (Object.keys(result.game.skills).length > 0) {
        result.game.skills = {};
        result.game.skillRefundNotice = true;
        result.game.skillNotice = "基礎性能ツリーが速度専用・経験値専用スキルに分かれ、デイリー拡張端子・改が最終スキルの直前に移動しました。使ったSPは全額返還され、未振り分けの状態に戻っています（レベル・記録・到達済み天体はそのままです）。";
      }
      result.game.skillTreeVersion = 5;
      migrationApplied = true;
    }
    result.game.skillRefundNotice = !!result.game.skillRefundNotice;
    result.game.skillNotice = typeof result.game.skillNotice === "string" ? result.game.skillNotice : "";
    // 注意: デフォルト値とマージ済みのため、旧データ判定は元のJSON側の値で行う
    if (!parsed.game || parsed.game.xpScheme !== 3) {
      const oldXp = Math.max(0, Number(result.game.xp) || 0);
      let oldLevel;
      let oldInLevel;
      if (parsed.game && parsed.game.xpScheme === 2) {
        // 旧「60XPで1レベル固定」: 現在のレベルとレベル内のXPをそのまま保持する。
        // 端数が新モデルの必要量を超える場合は、その分だけ自然にレベルが進む。
        oldLevel = Math.floor(oldXp / 60) + 1;
        oldInLevel = oldXp - (oldLevel - 1) * 60;
      } else {
        // 旧「累計100*(Lv-1)^2」: まず従来どおり旧レベルとレベル内の進み具合の
        // 割合を60XP換算し、それをレベル内のXPとして保持する。
        oldLevel = Math.floor(Math.sqrt(oldXp / 100)) + 1;
        const oldBase = 100 * (oldLevel - 1) * (oldLevel - 1);
        const oldNext = 100 * oldLevel * oldLevel;
        const frac = oldNext > oldBase ? (oldXp - oldBase) / (oldNext - oldBase) : 0;
        oldInLevel = Math.floor(frac * 60);
      }
      let newXp = xpBaseForLevel(oldLevel) + oldInLevel;
      const keepLevel = Math.max(oldLevel, Math.floor(Number(result.game.maxLevel)) || 1);
      newXp = Math.max(newXp, xpBaseForLevel(keepLevel));
      result.game.xp = newXp;
      result.game.maxLevel = keepLevel;
      result.game.xpScheme = 3;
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
/* 集計上のタグキー: 存在するタグはそのid、タグ無しと削除済みタグは
   まとめて null（「タグなし」）として扱う。記録データ自体は書き換えない。 */
function tagKey(id) {
  return id && state.tags.some((t) => t.id === id) ? id : null;
}
function tagById(id) {
  const key = tagKey(id);
  if (!key) return { id: null, name: "タグなし", color: "#9a9a9a" };
  return state.tags.find((t) => t.id === key);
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

/* ---------- ゲーム要素（経験値・レベル・デイリー） ---------- */
const ALL_CLEAR_BONUS_XP = 20;

/* ---------- スキルツリー（基礎性能／ブースト性能の2ツリー・各20ノード） ----------
   レベルアップごとにSPを1獲得。必要SPは全スキル・全レベルで1。
   基礎スキルは最大Lv.5で、Lv.5まで上げ切らないと次のスキルへ進めない
   （例外: セッション回数短縮のみ最大Lv.3）。ユニークスキルは各ツリー5個で
   最大Lv.1。最終スキルはユニークとは別枠で最大Lv.1、大幅に性能が上がる。

   基礎性能: 1分あたりの速度(km/分)と経験値(XP/分)を上げる。
     序盤は加算（+○km/分・+○XP/分）、中盤以降は倍率（速度×○・経験値×○）。
     計算は「加算を全て足してから倍率を掛ける」:
       速度   = (1 + 加算合計) × 倍率の積   [km/分、初期値1]
       経験値 = (1 + 加算合計) × 倍率の積   [XP/分、初期値1]
     ステータスの速度・経験値はこの基礎値で、ブースト／連続倍率／
     条件ユニークは含まない（経験値には付与時に連続倍率などが別途掛かる）。

   ブースト性能: ブースト倍率（初期値×1.10、1段階あたり）を上げる。
     段階は2種類で、合計最大4段階:
       集中ブースト: 1回の集中が開始時間（初期20分）を超えた後、
         間隔（初期5分）ごとに1段階（最大3段階）。
         例) 初期設定では25分で1段階、30分で2段階、35分で3段階。
       セッションブースト: その日の記録回数が閾値（初期5回）以上で1段階。
     距離倍率 = 1 + (ブースト倍率 - 1) × 合計段階数（+ 条件ユニークの割合）。
     記録ごとの距離 = 集中分 × 速度(km/分) × 距離倍率。
   効果は skillEffects() に集約し、XP付与・距離計算・デイリー数に実際に反映する。 */
const SKILL_BRANCHES = [
  { id: "base", name: "基礎性能", code: "BASIC", icon: "gauge", color: "#8aa8a0", desc: "速度と経験値（1分あたり）を上げる" },
  { id: "boost", name: "ブースト性能", code: "BOOST", icon: "flame", color: "#d5a34d", desc: "ブースト倍率を上げる" },
];
/* slot: s1〜s12=本線、a1/a2・b1/b2・c1/c2・d1/d2=支線。
   effect: add=加算/Lv、mult=倍率/Lv（最終スキルはLv.1で一括）、
           boost=ブースト倍率への加算/Lv、start/interval/session=条件短縮、
           unique=条件系ユニーク（skillEffects側でidごとに反映）。 */
function skillNode(id, branch, slot, name, icon, requires, desc, kind, effect, maxRank) {
  return { id, branch, slot, name, icon, cost: 1,
    requires: requires.map((r) => ({ id: r, rank: 1 })),
    desc, unique: kind === "unique", final: kind === "final",
    effect: effect || {}, maxRank: maxRank || (kind === "unique" || kind === "final" ? 1 : 5) };
}
const addFx = (speed, xp) => ({ kind: "add", speed, xp });
const multFx = (speed, xp) => ({ kind: "mult", speed, xp });
const boostFx = (per) => ({ kind: "boost", per });
const SKILLS = [
  /* ===== 基礎性能（20ノード: 速度専用7・経験値専用7・ユニーク5・最終1。
     通常スキルは速度と経験値を別スキルに分離し、本線で交互に並べる。
     加算合計・倍率の積は分離前と同等に保ち、全取得時の速度・経験値は不変） ===== */
  skillNode("base-add-1", "base", "s1", "推進コイル微調整", "coil", [], "速度+0.04km/分（1Lvごと）。", "normal", addFx(0.04, 0)),
  skillNode("base-add-2", "base", "s2", "学習回路の整流", "circuit", ["base-add-1"], "経験値+0.01XP/分（1Lvごと）。", "normal", addFx(0, 0.01)),
  skillNode("base-add-3", "base", "s3", "補助スラスター", "ship", ["base-add-2"], "速度+0.25km/分（1Lvごと）。", "normal", addFx(0.25, 0)),
  skillNode("base-daily-plus", "base", "s4", "デイリー拡張端子", "list", ["base-add-3"], "デイリーが1つ増える（初期3つ、最大5つ）。", "unique", { kind: "unique" }),
  skillNode("base-add-4", "base", "s5", "記憶回路増幅", "coil", ["base-daily-plus"], "経験値+0.02XP/分（1Lvごと）。", "normal", addFx(0, 0.02)),
  skillNode("base-mult-1", "base", "s6", "高効率変換器", "chip", ["base-add-4"], "速度×1.106（1Lvごと）。", "normal", multFx(1.106, 1)),
  skillNode("base-mult-2", "base", "s7", "予備演算回路", "satellite", ["base-mult-1"], "経験値×1.005（1Lvごと）。", "normal", multFx(1, 1.005)),
  skillNode("base-morning", "base", "s8", "暁の航行", "horizon", ["base-mult-2"], "朝9時前の経験値が+10%。", "unique", { kind: "unique" }),
  skillNode("base-mult-4", "base", "s9", "主推進コイル", "coil", ["base-morning"], "速度×1.234（1Lvごと）。", "normal", multFx(1.234, 1)),
  skillNode("base-mult-5", "base", "s10", "集中演算回路", "spiral", ["base-mult-4"], "経験値×1.011（1Lvごと）。", "normal", multFx(1, 1.011)),
  skillNode("base-mult-7", "base", "s11", "最終推進コイル", "core", ["base-mult-5"], "速度×1.368（1Lvごと）。", "normal", multFx(1.368, 1)),
  skillNode("base-daily-plus-2", "base", "s12", "デイリー拡張端子・改", "list", ["base-mult-7"], "デイリーが1つ増える（初期3つ、最大5つ）。", "unique", { kind: "unique" }),
  skillNode("base-final", "base", "s13", "基礎性能・完全回路", "core", ["base-daily-plus-2"], "速度×3.5・経験値×1.15になる最終スキル。", "final", multFx(3.5, 1.15)),
  skillNode("base-add-5", "base", "a1", "補助演算電源", "bolt", ["base-add-2"], "経験値+0.035XP/分（1Lvごと）。", "normal", addFx(0, 0.035)),
  skillNode("base-arrival", "base", "a2", "到達ボーナス", "flag", ["base-add-5"], "目的地に着くたび、経験値+10。", "unique", { kind: "unique" }),
  skillNode("base-add-6", "base", "b1", "電圧安定化", "wave", ["base-add-4"], "速度+3km/分（1Lvごと）。", "normal", addFx(3, 0)),
  skillNode("base-mult-3", "base", "b2", "補助演算回路", "satellite", ["base-add-6"], "経験値×1.012（1Lvごと）。", "normal", multFx(1, 1.012)),
  skillNode("base-mult-6", "base", "c1", "核融合炉心", "core", ["base-morning"], "速度×1.233（1Lvごと）。", "normal", multFx(1.233, 1)),
  skillNode("base-tags", "base", "c2", "タグ多様性", "tag", ["base-mult-6"], "1日に2種類以上のタグを使うと、経験値+5%。", "unique", { kind: "unique" }),
  skillNode("base-mult-8", "base", "d1", "量子演算タンク", "comet", ["base-mult-5"], "経験値×1.016（1Lvごと）。", "normal", multFx(1, 1.016)),

  /* ===== ブースト性能（20ノード: ブースト倍率11・条件短縮3・ユニーク5・最終1） ===== */
  skillNode("boost-rate-1", "boost", "s1", "ブースト回路 I", "flame", [], "ブースト倍率+0.008（1Lvごと）。", "normal", boostFx(0.008)),
  skillNode("boost-session-threshold", "boost", "s2", "セッション回数短縮", "repeat", ["boost-rate-1"], "セッションブーストの必要回数が5回→2回に減る（−1回/Lv、最大Lv.3）。", "normal", { kind: "session" }, 3),
  skillNode("boost-rate-3", "boost", "s3", "ブースト回路 III", "flame", ["boost-session-threshold"], "ブースト倍率+0.016（1Lvごと）。", "normal", boostFx(0.016)),
  skillNode("boost-weekend", "boost", "s4", "週末航行", "ufo", ["boost-rate-3"], "土日の距離が+10%。", "unique", { kind: "unique" }),
  skillNode("boost-start", "boost", "s5", "集中開始短縮", "hourglass", ["boost-weekend"], "集中ブーストの開始時間が20分→15分に短くなる（−1分/Lv）。", "normal", { kind: "start" }),
  skillNode("boost-rate-5", "boost", "s6", "ブースト回路 V", "flame", ["boost-start"], "ブースト倍率+0.024（1Lvごと）。", "normal", boostFx(0.024)),
  skillNode("boost-interval", "boost", "s7", "ブースト間隔短縮", "timer", ["boost-rate-5"], "集中ブーストの間隔が5分→4分に短くなる（−0.2分/Lv）。", "normal", { kind: "interval" }),
  skillNode("boost-night", "boost", "s8", "夜間飛行", "star", ["boost-interval"], "夜21時以降の距離が+10%。", "unique", { kind: "unique" }),
  skillNode("boost-rate-7", "boost", "s9", "ブースト回路 VII", "flame", ["boost-night"], "ブースト倍率+0.032（1Lvごと）。", "normal", boostFx(0.032)),
  skillNode("boost-rate-9", "boost", "s10", "ブースト回路 IX", "flame", ["boost-rate-7"], "ブースト倍率+0.048（1Lvごと）。", "normal", boostFx(0.048)),
  skillNode("boost-rate-10", "boost", "s11", "ブースト回路 X", "flame", ["boost-rate-9"], "ブースト倍率+0.056（1Lvごと）。", "normal", boostFx(0.056)),
  skillNode("boost-final", "boost", "s12", "ブースト・完全回路", "infinity", ["boost-rate-10"], "ブースト倍率+0.48になる最終スキル。", "final", boostFx(0.48)),
  skillNode("boost-rate-2", "boost", "a1", "ブースト回路 II", "flame", ["boost-session-threshold"], "ブースト倍率+0.012（1Lvごと）。", "normal", boostFx(0.012)),
  skillNode("boost-daily-clear", "boost", "a2", "デイリー全達成ブースト", "flag", ["boost-rate-2"], "デイリーを全達成した日の距離が+15%。", "unique", { kind: "unique" }),
  skillNode("boost-rate-4", "boost", "b1", "ブースト回路 IV", "flame", ["boost-start"], "ブースト倍率+0.020（1Lvごと）。", "normal", boostFx(0.020)),
  skillNode("boost-streak", "boost", "b2", "連続航行", "layers", ["boost-rate-4"], "前日も記録がある日の距離が+10%。", "unique", { kind: "unique" }),
  skillNode("boost-rate-6", "boost", "c1", "ブースト回路 VI", "flame", ["boost-night"], "ブースト倍率+0.028（1Lvごと）。", "normal", boostFx(0.028)),
  skillNode("boost-long", "boost", "c2", "長距離航行", "comet", ["boost-rate-6"], "1回50分以上の集中の距離が+15%。", "unique", { kind: "unique" }),
  skillNode("boost-rate-8", "boost", "d1", "ブースト回路 VIII", "flame", ["boost-rate-7"], "ブースト倍率+0.040（1Lvごと）。", "normal", boostFx(0.040)),
  skillNode("boost-rate-11", "boost", "d2", "ブースト回路 XI", "flame", ["boost-rate-8"], "ブースト倍率+0.064（1Lvごと）。", "normal", boostFx(0.064)),
];
const SKILL_BY_ID = Object.fromEntries(SKILLS.map((s) => [s.id, s]));
// 前提条件: 基礎スキルは最大Lvまで上げ切らないと次へ進めない。ユニーク・最終はLv.1で完了。
for (const skill of SKILLS) {
  for (const req of skill.requires) req.rank = SKILL_BY_ID[req.id].maxRank;
}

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
  gauge: '<path d="M4 19a9 9 0 1 1 16 0"/><path d="M12 15l4.5-6"/><circle cx="12" cy="15" r="1.6"/>',
  coil: '<path d="M3 12h3l2-6 3 12 3-12 3 12 2-6h2"/>',
  bolt: '<path d="M13 2 4 14h6l-1 8 9-12h-6Z"/>',
  wave: '<path d="M2 12c3-6 6-6 9 0s6 6 9 0"/><path d="M2 18c3-6 6-6 9 0s6 6 9 0" opacity=".55"/>',
  chip: '<rect x="7" y="7" width="10" height="10" rx="1.5"/><rect x="10.5" y="10.5" width="3" height="3"/><path d="M9 7V3M15 7V3M9 21v-4M15 21v-4M7 9H3M7 15H3M21 9h-4M21 15h-4"/>',
  core: '<circle cx="12" cy="12" r="3.2"/><circle cx="12" cy="12" r="7.5" stroke-dasharray="3 3"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4"/>',
  repeat: '<path d="M17 3l3 3-3 3"/><path d="M20 6H8a4 4 0 0 0-4 4v1"/><path d="M7 21l-3-3 3-3"/><path d="M4 18h12a4 4 0 0 0 4-4v-1"/>',
  layers: '<path d="M12 3 22 8l-10 5L2 8Z"/><path d="M2 13l10 5 10-5"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/><path d="M7 15h3M14 15h3"/>',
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
/* スキル効果の集約。overrideId/overrideRank を渡すと、そのスキルを
   指定レベルにした場合の値で計算する（詳細ポップアップの次レベル表示用）。 */
function skillEffects(overrideId, overrideRank) {
  const rankOf = (id) => (id === overrideId ? overrideRank : skillRank(id));
  const u = (id) => (rankOf(id) > 0 ? 1 : 0); // ユニーク（最大Lv.1）
  let speedAdd = 0, xpAdd = 0, speedMult = 1, xpMult = 1;
  let boostRate = 1.10; // ブースト倍率（初期値×1.10、1段階あたり）
  for (const skill of SKILLS) {
    const rank = rankOf(skill.id);
    if (!rank) continue;
    const fx = skill.effect;
    if (fx.kind === "add") { speedAdd += fx.speed * rank; xpAdd += fx.xp * rank; }
    else if (fx.kind === "mult") { speedMult *= Math.pow(fx.speed, rank); xpMult *= Math.pow(fx.xp, rank); }
    else if (fx.kind === "boost") { boostRate += fx.per * rank; }
  }
  return {
    // 基礎性能: 加算を全て足してから倍率を掛ける
    speedAdd, xpAdd, speedMult, xpMult,
    speedPerMin: (1 + speedAdd) * speedMult, // km/分（初期値1）
    xpPerMin: (1 + xpAdd) * xpMult,           // XP/分（初期値1、連続倍率などは含まない）
    // ブースト性能
    boostRate,
    boostStartMin: 20 - rankOf("boost-start"),               // 20分→15分
    boostIntervalMin: 5 - 0.2 * rankOf("boost-interval"), // 5分→4分
    sessionThreshold: 5 - rankOf("boost-session-threshold"), // 5回→2回（最大Lv.3）
    // ユニーク（各ツリー5個、デイリー増加は2個で初期3つ→4つ→5つ）
    dailyCount: Math.min(5, 3 + u("base-daily-plus") + u("base-daily-plus-2")),
    morningXpRate: 0.10 * u("base-morning"),       // 暁の航行: 朝9時前の経験値+10%
    arrivalBonusXp: 10 * u("base-arrival"),        // 到達ボーナス: 到達ごと経験値+10
    tagXpRate: 0.05 * u("base-tags"),              // タグ多様性: タグ2種類以上で経験値+5%
    weekendDistanceRate: 0.10 * u("boost-weekend"), // 週末航行: 土日の距離+10%
    nightDistanceRate: 0.10 * u("boost-night"),    // 夜間飛行: 夜21時以降の距離+10%
    dailyClearDistanceRate: 0.15 * u("boost-daily-clear"), // デイリー全達成ブースト: 全達成した日の距離+15%
    streakDistanceRate: 0.10 * u("boost-streak"),  // 連続航行: 前日も記録がある日の距離+10%
    longDistanceRate: 0.15 * u("boost-long"),      // 長距離航行: 1回50分以上の距離+15%
  };
}
function distanceMultiplier() { return skillEffects().speedPerMin; }
/* ブースト段階: 集中ブースト（最大3段階）＋セッションブースト（1段階）、合計最大4段階。
   集中ブーストは開始時間を超えた後、間隔ごとに1段階増える
   （初期設定: 25分で1段階、30分で2段階、35分で3段階）。 */
function boostStages(minutes, sessionOrdinal, fx) {
  const f = fx || skillEffects();
  const focus = minutes < f.boostStartMin ? 0
    : Math.min(3, Math.floor((minutes - f.boostStartMin) / f.boostIntervalMin));
  const session = sessionOrdinal >= f.sessionThreshold ? 1 : 0;
  return { focus, session, total: Math.min(4, focus + session) };
}
/* 記録1件の距離(km): 集中分 × 速度 ×（1 + (ブースト倍率-1)×段階数 + 条件ユニーク割合）。
   条件ユニーク（週末・夜間・3回目以降）は割合を加算する。 */
function recordDistanceKm(record, sessionOrdinal, fx, recordDates) {
  const f = fx || skillEffects();
  const minutes = (record.durationSec || 0) / 60;
  const stages = boostStages(minutes, sessionOrdinal, f);
  let rate = (f.boostRate - 1) * stages.total;
  const dow = parseDate(record.date).getDay();
  if (dow === 0 || dow === 6) rate += f.weekendDistanceRate;
  const hour = record.endedAt ? new Date(record.endedAt).getHours() : 12;
  if (hour >= 21) rate += f.nightDistanceRate;
  if (state.dailyBonus && state.dailyBonus[record.date]) rate += f.dailyClearDistanceRate;
  const dates = recordDates || new Set(state.records.map((r) => r.date));
  if (dates.has(addDays(record.date, -1))) rate += f.streakDistanceRate;
  if (minutes >= 50) rate += f.longDistanceRate;
  return minutes * f.speedPerMin * (1 + rate);
}

/* ---------- 星間航路：距離システム ----------
   基本は勉強1分 = 1km。基礎性能で速度(km/分)が上がり（全取得で約3,949km/分）、
   ブースト性能の段階ボーナスが記録ごとの距離に割合で加わる。
   目的地までの距離は実距離のままで、全スキル取得＋継続勉強で海王星へ到達できる。 */
const START_PLACE = { id: "earth", name: "EARTH", km: 0, realKm: 0, color: "#3a7bd5", color2: "#7db3e8", desc: "地球", area: "宇宙" };
const DESTINATIONS = [
  { id: "iss",     name: "ISS",    km: 400,   realKm: 400,        color: "#9fd8e8", color2: "#e8f6ff", desc: "国際宇宙ステーション", area: "宇宙" },
  { id: "moon",    name: "MOON",     km: 384400,  realKm: 384400,     color: "#b8bcc9", color2: "#eef0f5", desc: "月", area: "宇宙" },
  { id: "venus",   name: "VENUS",   km: 41900000,  realKm: 41900000,   color: "#d9a441", color2: "#f2d492", desc: "金星", area: "宇宙" },
  { id: "mars",    name: "MARS",   km: 78300000,  realKm: 78300000,   color: "#c1553b", color2: "#e08a63", desc: "火星", area: "宇宙" },
  { id: "mercury", name: "MERCURY",   km: 91600000,  realKm: 91600000,   color: "#9a8f85", color2: "#c9beb2", desc: "水星", area: "宇宙" },
  { id: "sun",     name: "SUN",   km: 149600000, realKm: 149600000,  color: "#e8760a", color2: "#ffc93a", desc: "太陽", area: "宇宙" },
  { id: "jupiter", name: "JUPITER",   km: 628000000, realKm: 628000000,  color: "#c89b6d", color2: "#e8d3ae", desc: "木星", area: "宇宙" },
  { id: "saturn",  name: "SATURN",   km: 1275000000, realKm: 1275000000, color: "#cbb26a", color2: "#efe0b0", desc: "土星", area: "宇宙" },
  { id: "uranus",  name: "URANUS", km: 2720000000, realKm: 2720000000, color: "#5fb8b5", color2: "#a8e0dd", desc: "天王星", area: "宇宙" },
  { id: "neptune", name: "NEPTUNE", km: 4350000000, realKm: 4350000000, color: "#3556c9", color2: "#7d9bf0", desc: "海王星", area: "宇宙" },
];
function totalStudyMinutes() {
  return Math.floor(state.records.reduce((a, r) => a + (r.durationSec || 0), 0) / 60);
}
function totalStudyMinutesExact() {
  return state.records.reduce((a, r) => a + (r.durationSec || 0), 0) / 60;
}
/* 累計距離: 記録履歴から決定的に計算する（スキル取得で即反映される）。
   その日の何回目の記録かは終了時刻順で数える。 */
function distanceKm() {
  const fx = skillEffects();
  const byDate = new Map();
  for (const r of state.records) {
    if (!byDate.has(r.date)) byDate.set(r.date, []);
    byDate.get(r.date).push(r);
  }
  const recordDates = new Set(byDate.keys());
  let total = 0;
  for (const records of byDate.values()) {
    const sorted = [...records].sort((a, b) => String(a.endedAt).localeCompare(String(b.endedAt)));
    sorted.forEach((r, idx) => { total += recordDistanceKm(r, idx + 1, fx, recordDates); });
  }
  return total;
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
/* ---------- 背景テーマ（到達した天体で解放） ---------- */
const BG_THEMES = [START_PLACE, ...DESTINATIONS];
function bgThemeUnlocked(id) {
  if (id === "earth") return true;
  return reachedPlaces().some((p) => p.id === id);
}
/* 「自動」テーマは次の目的地ではなく現在地の天体の色調にする */
function autoThemePlace() {
  return currentPlace(distanceKm());
}
function applyBgTheme() {
  const selected = state.settings.bgTheme || "auto";
  let id = selected === "auto" ? autoThemePlace().id : selected;
  if (selected !== "auto" && !bgThemeUnlocked(id)) id = "earth";
  document.body.dataset.bgTheme = id;
  // v38: 背景は画像ではなくCSSの宇宙背景。テーマ天体の色をCSS変数で渡す。
  const themePlace = BG_THEMES.find((p) => p.id === id) || START_PLACE;
  document.body.style.setProperty("--theme-color", themePlace.color);
  document.body.style.setProperty("--theme-color2", themePlace.color2);
  const label = document.getElementById("windowTarget");
  if (label) {
    const place = BG_THEMES.find((p) => p.id === id);
    label.textContent = selected === "auto" ? `現在地 ${place.name}` : place.name;
  }
  return selected;
}
/* v38: 背景テーマ画像（720px・約294KBのbase64埋め込み）は廃止し、
   CSSグラデーション＋星屑の宇宙背景に置換。解像度に依存せず鮮明で、
   容量ゼロ・遅延読み込み不要。テーマごとの色調で識別する。 */
function renderBgThemes() {
  const current = applyBgTheme();
  const list = document.getElementById("bgThemeList");
  if (!list) return;
  const autoPlace = autoThemePlace();
  const autoBtn = `<button type="button" class="bg-theme-btn ${current === "auto" ? "selected" : ""}"
      data-bg-theme="auto" aria-pressed="${current === "auto"}" aria-label="背景テーマ 自動（現在地 ${esc(autoPlace.name)}）">
    <span class="bg-theme-preview" style="background:
      radial-gradient(1px 1px at 22% 30%, rgba(255,255,255,.9), transparent 60%),
      radial-gradient(1px 1px at 64% 18%, rgba(255,255,255,.7), transparent 60%),
      radial-gradient(circle at 82% -30%, ${autoPlace.color2} 0, ${autoPlace.color} 46%, transparent 47.5%),
      radial-gradient(ellipse at 12% 108%, ${autoPlace.color}66, transparent 62%),
      linear-gradient(180deg, #0a0e12, #07090b)"></span>
    <span class="bg-theme-name">自動</span>
    <span class="bg-theme-status">${current === "auto" ? "選択中" : `現在地 ${esc(autoPlace.name)}`}</span>
  </button>`;
  list.innerHTML = autoBtn + BG_THEMES.map((p) => {
    const unlocked = bgThemeUnlocked(p.id);
    const selected = current === p.id;
    return `<button type="button" class="bg-theme-btn ${selected ? "selected" : ""} ${unlocked ? "" : "locked"}"
        data-bg-theme="${p.id}" ${unlocked ? "" : "disabled"}
        aria-pressed="${selected}" aria-label="背景テーマ ${esc(p.name)}${unlocked ? "" : "（未到達）"}">
      <span class="bg-theme-preview" style="background:
        radial-gradient(1px 1px at 22% 30%, rgba(255,255,255,.9), transparent 60%),
        radial-gradient(1px 1px at 64% 18%, rgba(255,255,255,.7), transparent 60%),
        radial-gradient(1.2px 1.2px at 40% 62%, rgba(255,255,255,.6), transparent 60%),
        radial-gradient(circle at 82% -30%, ${p.color2} 0, ${p.color} 46%, transparent 47.5%),
        radial-gradient(ellipse at 12% 108%, ${p.color}66, transparent 62%),
        linear-gradient(180deg, #0a0e12, #07090b)">
        ${unlocked ? "" : `<svg class="bg-theme-lock" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>`}
      </span>
      <span class="bg-theme-name">${esc(p.name)}</span>
      <span class="bg-theme-status">${selected ? "選択中" : unlocked ? "解放済み" : "到達で解放"}</span>
    </button>`;
  }).join("");
  list.querySelectorAll("[data-bg-theme]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.bgTheme !== "auto" && !bgThemeUnlocked(btn.dataset.bgTheme)) return;
      state.settings.bgTheme = btn.dataset.bgTheme;
      save();
      renderBgThemes();
      const name = btn.dataset.bgTheme === "auto" ? "自動（現在地）"
        : BG_THEMES.find((p) => p.id === btn.dataset.bgTheme).name;
      toast(`背景テーマを「${name}」に変更しました`);
    });
  });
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
/* 倍率表示: 小さいうちは小数、大きくなったらカンマ区切りの整数で読みやすく */
function fmtMult(m) {
  if (m < 10) return m.toFixed(2);
  if (m < 100) return m.toFixed(1);
  return fmtNum(Math.round(m));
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
    `<p>EARTHから ${fmtKm(distanceKm())}（勉強 ${fmtNum(totalStudyMinutes())}分）進んで、${esc(place.name)}（${esc(place.desc)}）に到達しました。</p>` +
    (count > 1 ? `<p class="note">一度に${count}か所に到達しました！</p>` : "") +
    (bonusXp > 0 ? `<p class="note">到達ボーナス +${fmtXp(bonusXp)} XP</p>` : "");
  document.getElementById("celebrationModal").classList.remove("hidden");
}
/* タイマー左端の進行路：縦型ルート表示。
   常時表示は現在地＋次の目標＋その先2惑星の最大4行（到達が進んでも縦に伸びない）。
   現在地と次の目標以外（先の惑星・到達済み）は彩度を薄く表示する。
   全体航路は「全体を見る」ボタンのポップアップで、未到達部分も含め
   EARTH〜NEPTUNEの全11行を常に表示する。星一覧リストは置かない。 */
function routeOrbHtml(p, sizeClass) {
  if (p.id === "iss") {
    return `<span class="route-orb iss ${sizeClass}" aria-hidden="true">
      <svg viewBox="-16 -8 32 16"><rect x="-15" y="-4" width="10" height="8" rx="1" class="iss-panel"/><rect x="5" y="-4" width="10" height="8" rx="1" class="iss-panel"/><rect x="-5" y="-2.6" width="10" height="5.2" rx="2.4" class="iss-body"/></svg>
    </span>`;
  }
  return `<span class="route-orb ${sizeClass}${p.id === "saturn" ? " saturn" : ""}${p.id === "sun" ? " sun" : ""}"
    style="background:radial-gradient(circle at 32% 30%, ${p.color2}, ${p.color} 62%, #0a0e2a 105%)" aria-hidden="true"></span>`;
}
function routeTrackHtml(visible, cur, next, dist, frac, span, isFull = false) {
  const ROW_H = 104;
  const curIndex = visible.findIndex((p) => p.id === cur.id);
  // 現在地マーカー（宇宙船）の縦位置: 現在地の行中心から次の目標へ向けて進む
  const shipBottom = curIndex * ROW_H + ROW_H / 2 + (next ? frac * ROW_H : 0);
  const fillHeight = curIndex * ROW_H + ROW_H / 2 + (next ? frac * ROW_H : 0);

  const rows = [...visible].reverse().map((p) => {
    const isCur = cur.id === p.id;
    const isNext = next && next.id === p.id;
    const isUpcoming = next && p.km > next.km;
    const cls = isNext ? "next" : isCur ? "current" : isUpcoming ? "upcoming dim" : "reached dim";
    const status = isNext ? "次の目標" : isCur ? "現在地" : isUpcoming ? "" : "到達済み";
    const meta = !isNext && p.id !== "earth"
      ? `EARTHから実距離 約${fmtKm(p.realKm)}`
      : "";
    const progressBar = isNext
      ? `<span class="route-progress"><span class="route-progress-fill" style="width:${(frac * 100).toFixed(1)}%"></span></span>
         <span class="route-progress-text">${esc(cur.name)}→${esc(p.name)} 進行 ${Math.floor(frac * 100)}%（${fmtKm(Math.max(0, dist - cur.km))} / ${fmtKm(span)}）</span>`
      : "";
    return `<div class="route-row ${cls}" data-place="${p.id}">
      <span class="route-node">${routeOrbHtml(p, isNext || isCur ? "big" : "")}${isNext ? `<span class="route-pulse" aria-hidden="true"></span>` : ""}</span>
      <span class="route-info">
        <span class="route-name">${esc(p.name)}${status ? `<span class="route-status">${status}</span>` : ""}</span>
        <span class="route-desc">${esc(p.desc)}</span>
        ${meta ? `<span class="route-meta">${esc(meta)}</span>` : ""}
        ${progressBar}
      </span>
    </div>`;
  }).join("");
  return `<div class="route-track" style="height:${visible.length * ROW_H}px">
       <span class="route-line" aria-hidden="true"></span>
       <span class="route-line-fill" style="height:${fillHeight}px" aria-hidden="true"></span>
       ${rows}
       <span class="route-ship" style="bottom:${shipBottom}px" aria-hidden="true">
         <svg viewBox="-30 -16 60 32">${shipMarkerSvg(0, 0, 1, -90)}</svg>
       </span>
       ${next ? (isFull ? "" : `<span class="route-fade" aria-hidden="true"></span>`) : `<div class="route-complete">全目的地到達！</div>`}
     </div>`;
}
function renderProgress() {
  const dist = distanceKm();
  const cur = currentPlace(dist);
  const next = nextPlace(dist);
  // 要約パネルは累計距離のみ（現在地・次の目標は進行路の行で表示）
  document.getElementById("progressSummary").innerHTML =
    `<div class="progress-stat"><span class="progress-num">${fmtKm(dist)}</span><span class="progress-cap">累計距離</span></div>`;

  const span = next ? Math.max(1, next.km - cur.km) : 1;
  const frac = next ? Math.min(1, Math.max(0, (dist - cur.km) / span)) : 0;

  // 次の目標＋その先2惑星（海王星到達後は空、終盤はある分だけ）
  const ahead = DESTINATIONS.filter((p) => p.km > dist).slice(0, 3);
  // 常時表示は現在地＋次の目標＋その先2惑星の最大4行
  const compact = [cur, ...ahead];
  document.getElementById("progressRoute").innerHTML =
    routeTrackHtml(compact, cur, next, dist, frac, span);

  // 全体航路（ポップアップ）: 未到達部分も含めEARTH〜NEPTUNEの全11行を常に表示
  const full = [START_PLACE, ...DESTINATIONS];
  document.getElementById("routeFull").innerHTML =
    routeTrackHtml(full, cur, next, dist, frac, span, true);
}
function openRouteFull() {
  renderProgress();
  document.getElementById("routeModal").classList.remove("hidden");
}
function closeRouteFull() {
  document.getElementById("routeModal").classList.add("hidden");
}
document.getElementById("routeFullOpenBtn").addEventListener("click", openRouteFull);
document.getElementById("routeCloseBtn").addEventListener("click", closeRouteFull);
document.getElementById("routeModal").addEventListener("click", (e) => {
  if (e.target === e.currentTarget) closeRouteFull();
});


/* デイリー候補（自動判定のみ）: [id, タイトル, XP, 自動判定タイプ, 目標値]
   タイプ: focusMin=今日の合計集中分 / sessions=記録回数 / cycles=ポモドーロ完了サイクル数
           distinctTags=タグ種類数（タグなしは1種類として数える） / singleMin=1セッションの集中分
           sameTagMin=同じタグ（タグなし含む）の合計分
           xpToday=今日の集中記録で得たXP / distanceToday=今日の記録で進んだ距離(km)
   手動チェック型は含めない。すべて今日の記録から自動で判定できる。
   似た目標の刻みは間引き、集中時間・回数・タグ・XP・距離の各系統に分散させる。 */
const DAILY_CANDIDATES = [
  // 集中時間（合計）
  ["d02", "10分集中する", 10, "focusMin", 10],
  ["d04", "20分集中する", 15, "focusMin", 20],
  ["d06", "30分集中する", 20, "focusMin", 30],
  ["d08", "45分集中する", 30, "focusMin", 45],
  ["d10", "60分集中する", 30, "focusMin", 60],
  ["d12", "90分集中する", 40, "focusMin", 90],
  // セッション回数
  ["d13", "今日の勉強を記録する", 10, "sessions", 1],
  ["d14", "勉強を2セッション記録する", 20, "sessions", 2],
  ["d15", "勉強を3セッション記録する", 25, "sessions", 3],
  ["d16", "勉強を4セッション記録する", 30, "sessions", 4],
  // ポモドーロサイクル
  ["d17", "ポモドーロを1サイクル完了して記録する", 15, "cycles", 1],
  ["d18", "ポモドーロを2サイクル完了して記録する", 25, "cycles", 2],
  ["d19", "ポモドーロを3サイクル完了して記録する", 30, "cycles", 3],
  // タグ
  ["d21", "2種類のタグで勉強する", 20, "distinctTags", 2],
  ["d22", "3種類のタグで勉強する", 25, "distinctTags", 3],
  ["d30", "同じタグで合計20分勉強する", 20, "sameTagMin", 20],
  ["d31", "同じタグで合計30分勉強する", 25, "sameTagMin", 30],
  ["d33", "同じタグで合計60分勉強する", 35, "sameTagMin", 60],
  // 1セッションの長さ
  ["d24", "1セッションで15分以上集中する", 15, "singleMin", 15],
  ["d26", "1セッションで25分以上集中する", 20, "singleMin", 25],
  ["d28", "1セッションで45分以上集中する", 30, "singleMin", 45],
  // 経験値（集中記録で得たXP。デイリー達成XP自体は数えない）
  ["d34", "集中記録で10XP稼ぐ", 10, "xpToday", 10],
  ["d35", "集中記録で25XP稼ぐ", 15, "xpToday", 25],
  ["d36", "集中記録で40XP稼ぐ", 20, "xpToday", 40],
  ["d37", "集中記録で60XP稼ぐ", 25, "xpToday", 60],
  // 距離（今日の記録で進んだkm）
  ["d38", "10km進む", 10, "distanceToday", 10],
  ["d39", "30km進む", 15, "distanceToday", 30],
  ["d40", "60km進む", 20, "distanceToday", 60],
  ["d41", "100km進む", 25, "distanceToday", 100],
  ["d42", "300km進む", 30, "distanceToday", 300],
].map(([id, title, xp, type, target]) => ({ id, title, xp, type, target }));

/* レベルアップ必要XP（そのレベルから次のレベルまで）:
   Lv1〜3:20XP、Lv4〜10:30XP、Lv11〜20:45XP、Lv21以降:60XP。
   game.xp は累計XPで、レベルは累計から逆算する。 */
function xpRequiredForLevel(level) {
  const lv = Math.max(1, Math.floor(Number(level)) || 1);
  if (lv <= 3) return 20;
  if (lv <= 10) return 30;
  if (lv <= 20) return 45;
  return 60;
}
/* そのレベルに到達するのに必要な累計XP */
function xpBaseForLevel(level) {
  const steps = Math.max(0, (Math.floor(Number(level)) || 1) - 1);
  return Math.min(steps, 3) * 20
    + Math.min(Math.max(steps - 3, 0), 7) * 30
    + Math.min(Math.max(steps - 10, 0), 10) * 45
    + Math.max(steps - 20, 0) * 60;
}
function levelInfo(xp) {
  const safeXp = Math.max(0, Number(xp) || 0);
  // 累計の区切り: Lv4到達=60XP、Lv11到達=270XP、Lv21到達=720XP
  let level;
  if (safeXp < 60) level = Math.floor(safeXp / 20) + 1;
  else if (safeXp < 270) level = 4 + Math.floor((safeXp - 60) / 30);
  else if (safeXp < 720) level = 11 + Math.floor((safeXp - 270) / 45);
  else level = 21 + Math.floor((safeXp - 720) / 60);
  const base = xpBaseForLevel(level);
  const required = xpRequiredForLevel(level);
  const next = base + required;
  return { level, base, next, required, inLevel: safeXp - base, progress: (safeXp - base) / required };
}
/* 日付をシードにした決定的ランダム選出（同じ日は再読み込みしても同じ。
   選出数は基本3つ、デイリー増加スキルで最大5つまで増える） */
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
  return pool.slice(0, skillEffects().dailyCount);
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
      // タグ無し・削除済みタグはまとめて「タグなし」の1種類として数える
      return { current: new Set(records.map((r) => tagKey(r.tagId))).size, target: task.target, unit: "種類" };
    case "singleMin":
      return { current: records.reduce((m, r) => Math.max(m, r.durationSec), 0) / 60, target: task.target, unit: "分" };
    case "sameTagMin": {
      const perTag = {};
      for (const r of records) {
        const key = tagKey(r.tagId) || "__none__";
        perTag[key] = (perTag[key] || 0) + r.durationSec;
      }
      return { current: Math.max(0, ...Object.values(perTag)) / 60, target: task.target, unit: "分" };
    }
    case "xpToday":
      return { current: records.reduce((sum, r) => sum + (r.xpEarned || 0), 0), target: task.target, unit: "XP" };
    case "distanceToday": {
      const fx = skillEffects();
      const dates = new Set(state.records.map((r) => r.date));
      const km = records.reduce((sum, r, i) => sum + recordDistanceKm(r, i + 1, fx, dates), 0);
      return { current: km, target: task.target, unit: "km" };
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
  // 2日連続×1.10、以降1日ごとに+5%、上限×2.00
  const d = days == null ? streakDays() : days;
  if (d < 2) return 1;
  return Math.min(2.00, 1.10 + 0.05 * (d - 2));
}
/* XP付与: 実際に加算し、付与額を返す。
   kind: "focus"（baseXp=集中分。基礎性能の経験値(XP/分)を掛ける）/
         "daily"（baseXp=デイリーの基礎XP）
   どちらも連続倍率（2日×1.10〜上限×2.00）と条件ユニークの倍率が掛かり、
   その合計倍率は×2.5で頭打ち。ステータスの経験値(XP/分)は基礎値で、
   この連続倍率・条件倍率は含まない。 */
function awardXp(baseXp, kind, ctx) {
  const c = ctx || {};
  const fx = skillEffects();
  const dateStr = c.date || todayStr();
  const base = kind === "focus" ? baseXp * fx.xpPerMin : baseXp;
  let mult = streakMultiplier();
  const distinctTags = new Set(recordsOn(dateStr).map((r) => r.tagId).filter(Boolean)).size;
  if (distinctTags >= 2) mult *= 1 + fx.tagXpRate;
  const hour = c.hour == null ? new Date().getHours() : c.hour;
  if (hour < 9) mult *= 1 + fx.morningXpRate;
  mult = Math.min(2.5, mult);
  const amount = Math.round(base * mult * 10) / 10;
  addXp(amount);
  return amount;
}

/* レベルアップ特典: スキルポイントのみ */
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
  const info = levelInfo(state.game.xp);
  document.getElementById("celebrationBody").innerHTML =
    `<p class="celebration-sp">所有スキルポイント：<strong>${availableSp()} SP</strong></p>` +
    `<p class="note">次のレベル（Lv.${info.level + 1}）まで あと ${fmtXp(info.next - state.game.xp)} XP</p>` +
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
  const days = streakDays();
  document.getElementById("streakLabel").textContent = `${days}日連続`;
  const sp = availableSp();
  const spBadge = document.getElementById("spBadge");
  spBadge.textContent = `SP ${sp}`;
  spBadge.classList.toggle("zero", sp <= 0); // 所有SPは常時表示、未使用があるときだけ強調
  document.getElementById("xpBar").style.width = `${pct}%`;
  document.getElementById("xpBarWrap").setAttribute("aria-valuemax", String(info.required));
  document.getElementById("xpBarWrap").setAttribute("aria-valuenow", String(Math.round(info.inLevel)));
  document.getElementById("xpLabel").textContent =
    `${fmtXp(info.inLevel)} / ${info.required} XP`;
  const today = todayStr();
  const doneCount = dailyTasksFor(today).filter((t) => isTaskDone(today, t.id)).length;
  document.getElementById("dailyCount").textContent = `${doneCount}/${dailyTasksFor(today).length}`;
}



/* ---------- スキルツリーUI（基礎性能／ブースト性能の2枝） ---------- */
let selectedSkillId = null;
function skillPrereqMet(skill) {
  return skill.requires.every((req) => skillRank(req.id) >= req.rank);
}
function skillStateClass(skill) {
  const rank = skillRank(skill.id);
  if (rank >= skill.maxRank) return "owned";
  if (!skillPrereqMet(skill)) return "locked";
  const base = availableSp() >= skill.cost ? "buyable" : "poor";
  return rank > 0 ? `${base} partial` : base;
}
function renderSkillTree() {
  const info = levelInfo(state.game.xp);
  const fx = skillEffects();
  // レベル・経験値バー・残りXP・所有SP
  document.getElementById("skillSummary").innerHTML =
    `<span class="level-pill">Lv.${info.level}</span>` +
    `<span class="skill-xp-wrap"><span class="xp-bar"><span class="xp-fill" style="width:${Math.round(info.progress * 100)}%"></span></span>` +
    `<span class="skill-xp-text">${fmtXp(info.inLevel)} / ${info.required} XP（次のレベルまで あと ${fmtXp(info.next - state.game.xp)} XP）</span></span>` +
    "";
  // ステータスパネルは3値のみ: 速度(km/分)・経験値(XP/分)・ブースト(×、1段階あたり)。
  // 速度・経験値は基礎値（ブースト／連続倍率／条件ユニークを含まない）。
  // ブーストを押すと詳細ポップアップが開く。
  document.getElementById("skillStatus").innerHTML =
    `<div class="skill-perf-item"><span class="skill-perf-key">速度</span>` +
    `<span class="skill-perf-val">${fmtPerMin(fx.speedPerMin)}<span class="skill-perf-unit">km/分</span></span>` +
    `<span class="skill-perf-sub">1分の勉強で進む距離</span></div>` +
    `<div class="skill-perf-item"><span class="skill-perf-key">経験値</span>` +
    `<span class="skill-perf-val">${fmtPerMin(fx.xpPerMin)}<span class="skill-perf-unit">XP/分</span></span>` +
    `<span class="skill-perf-sub">1分の勉強でもらえる基礎値</span></div>` +
    `<button type="button" id="boostDetailBtn" class="skill-perf-item skill-perf-boost" aria-haspopup="dialog" aria-label="ブースト詳細を開く">` +
    `<span class="skill-perf-key">ブースト</span>` +
    `<span class="skill-perf-val">×${fx.boostRate.toFixed(3).replace(/0+$/, "").replace(/\.$/, ".0")}</span>` +
    `<span class="skill-perf-sub">1段階あたり・詳細を見る</span></button>`;
  document.getElementById("boostDetailBtn").addEventListener("click", openBoostPopup);
  // 基礎ステータス以外は取得済みユニークスキルを簡潔なカードで表示
  const ownedUniques = SKILLS.filter((sk) => sk.unique && skillRank(sk.id) > 0);
  document.getElementById("skillUniqueCards").innerHTML = ownedUniques.map((sk) => {
    const branch = SKILL_BRANCHES.find((b) => b.id === sk.branch);
    const effect = sk.desc.replace(/^ユニーク：/, "");
    return `<div class="skill-unique-card" style="--branch:${branch.color}">
      <span class="skill-unique-name">${esc(sk.name)}</span>
      <span class="skill-unique-effect">${esc(effect)}</span></div>`;
  }).join("");
  document.getElementById("skillRespecBtn").disabled = spentSp() === 0;
  const notice = document.getElementById("skillRefundNotice");
  const noticeText = state.game.skillNotice
    || (state.game.skillRefundNotice
      ? "スキルツリーが「基礎性能」「ブースト性能」の2本に刷新されました。旧ツリーで使ったSPは全額返還され、未振り分けの状態に戻っています（レベル・記録・到達済み天体はそのままです）。"
      : "");
  if (noticeText) {
    notice.innerHTML = `<span>${esc(noticeText)}</span>`
      + `<button type="button" id="skillRefundDismiss" class="btn small ghost">了解</button>`;
    notice.classList.remove("hidden");
    document.getElementById("skillRefundDismiss").addEventListener("click", () => {
      state.game.skillRefundNotice = false;
      state.game.skillNotice = "";
      save();
      renderSkillTree();
    });
  } else {
    notice.innerHTML = "";
    notice.classList.add("hidden");
  }
  document.getElementById("skillLegend").innerHTML = "";
  document.getElementById("skillSpFixed").textContent = `SP ${availableSp()}`;

  /* git graph風レイアウト: 中央上部の起点(0)から左下・右下へ2枝が分かれ、
     各枝がそのまま下へ伸びる。操作は上下スクロールのみ。 */
  const depthOf = {};
  const calcDepth = (skill) => {
    if (depthOf[skill.id]) return depthOf[skill.id];
    depthOf[skill.id] = skill.requires.length
      ? Math.max(...skill.requires.map((r) => calcDepth(SKILL_BY_ID[r.id]))) + 1 : 1;
    return depthOf[skill.id];
  };
  SKILLS.forEach(calcDepth);
  const fanX = [225, 675];
  const fan = `<div class="git-fan-wrap"><svg class="git-fan" viewBox="0 0 900 92" preserveAspectRatio="none" aria-hidden="true">
    ${SKILL_BRANCHES.map((b, i) =>
      `<path class="git-fan-edge" style="--branch:${b.color}" d="M450 20 C450 58, ${fanX[i]} 40, ${fanX[i]} 92"/>`).join("")}
  </svg><span class="git-fan-core"><svg viewBox="0 0 24 24" aria-hidden="true">${SKILL_ICON_PATHS.core}</svg></span></div>`;
  const columns = SKILL_BRANCHES.map((branch) => {
    const list = SKILLS.filter((sk) => sk.branch === branch.id)
      .sort((a, b) => depthOf[a.id] - depthOf[b.id]
        || (a.slot[0] === "s" ? 0 : 1) - (b.slot[0] === "s" ? 0 : 1)
        || SKILLS.indexOf(a) - SKILLS.indexOf(b));
    const rowHtml = list.map((skill) => {
      const cls = skillStateClass(skill);
      const rank = skillRank(skill.id);
      const status = cls === "owned" ? `Lv.${rank}/${skill.maxRank} 完了` : `Lv.${rank}/${skill.maxRank}`;
      const side = skill.slot[0] !== "s";
      return `<button type="button" class="git-row ${cls}${side ? " side" : ""}${selectedSkillId === skill.id ? " selected" : ""}"
          style="--branch:${branch.color}" data-skill-id="${skill.id}"
          aria-label="${esc(skill.name)} ${status} ${esc(skill.desc)}">
        <span class="git-dot ${cls}${skill.unique ? " unique" : ""}">
          <svg viewBox="0 0 24 24" aria-hidden="true">${SKILL_ICON_PATHS[skill.icon] || SKILL_ICON_PATHS.star}</svg>
        </span>
        <span class="git-row-main"><span class="git-row-name">${esc(skill.name)}</span>
        ${skill.unique ? `<span class="skill-unique-badge">ユニーク</span>` : ""}${skill.final ? `<span class="skill-unique-badge final">最終</span>` : ""}</span>
        <span class="git-row-sub"><span class="git-row-status">${status}</span></span>
      </button>`;
    }).join("");
    return `<div class="git-column" style="--branch:${branch.color}">
      <div class="git-column-head">${esc(branch.name)}<span class="git-column-code">${esc(branch.code)}</span></div>
      <div class="git-lane">${rowHtml}</div>
    </div>`;
  }).join("");
  document.getElementById("skillTree").innerHTML = fan + `<div class="git-columns">${columns}</div>`;
  document.querySelectorAll("#skillTree [data-skill-id]").forEach((el) => {
    el.addEventListener("click", () => selectSkill(el.dataset.skillId));
  });
  renderSkillDetail();
}
let skillPopupOpen = false;
function selectSkill(id) {
  selectedSkillId = id;
  skillPopupOpen = true;
  renderSkillTree();
}
function closeSkillPopup() {
  skillPopupOpen = false;
  document.getElementById("skillPopup").classList.add("hidden");
}
/* 次レベルで増える数値の強調表示（ターミナルグリーン＋太字） */
function nextVal(text) { return `<strong class="skill-next-value">${text}</strong>`; }
/* 1分あたり数値の表示: 小さいうちは小数、大きくなったらカンマ区切り */
function fmtPerMin(v) {
  if (v < 10) return String(Math.round(v * 1000) / 1000);
  if (v < 100) return String(Math.round(v * 100) / 100);
  if (v < 1000) return String(Math.round(v * 10) / 10);
  return fmtNum(Math.round(v));
}
function fmtTrim(v, digits) {
  return v.toFixed(digits).replace(/0+$/, "").replace(/\.$/, "");
}
/* スキル自身の効果値 [ラベル, 数値]（ランクに応じた現在値）。
   数値は skillEffects() の計算式と一致させること。 */
function skillEffectValue(skill, rank) {
  const fx = skill.effect;
  if (fx.kind === "add") {
    const parts = [];
    if (fx.speed) parts.push(`速度+${fmtTrim(fx.speed * rank, 3)}km/分`);
    if (fx.xp) parts.push(`経験値+${fmtTrim(fx.xp * rank, 3)}XP/分`);
    return ["加算", parts.join("・")];
  }
  if (fx.kind === "mult") {
    const parts = [];
    if (fx.speed !== 1) parts.push(`速度×${fmtTrim(Math.pow(fx.speed, rank), 3)}`);
    if (fx.xp !== 1) parts.push(`経験値×${fmtTrim(Math.pow(fx.xp, rank), 3)}`);
    return ["倍率", parts.join("・")];
  }
  if (fx.kind === "boost") {
    return ["ブースト倍率への加算", `+${fmtTrim(fx.per * rank, 3)}`];
  }
  if (fx.kind === "start") return ["開始時間", `${20 - rank}分`];
  if (fx.kind === "interval") return ["間隔", `${fmtTrim(5 - 0.2 * rank, 1)}分ごと`];
  if (fx.kind === "session") return ["必要回数", `${5 - rank}回`];
  const uniqueTable = {
    "base-daily-plus": ["デイリー", rank ? "1つ増加（最大5つ）" : "未取得"],
    "base-daily-plus-2": ["デイリー", rank ? "1つ増加（最大5つ）" : "未取得"],
    "base-morning": ["朝9時前の経験値", rank ? "+10%" : "未取得"],
    "base-arrival": ["到達時 経験値", rank ? "+10" : "未取得"],
    "base-tags": ["タグ2種類で経験値", rank ? "+5%" : "未取得"],
    "boost-weekend": ["土日の距離", rank ? "+10%" : "未取得"],
    "boost-night": ["夜21時以降の距離", rank ? "+10%" : "未取得"],
    "boost-daily-clear": ["全達成した日の距離", rank ? "+15%" : "未取得"],
    "boost-streak": ["前日も記録がある日の距離", rank ? "+10%" : "未取得"],
    "boost-long": ["1回50分以上の距離", rank ? "+15%" : "未取得"],
  };
  return uniqueTable[skill.id] || null;
}
function skillEffectText(skill, rank) {
  const cur = skillEffectValue(skill, rank);
  if (!cur) return "";
  if (rank >= skill.maxRank) return `${cur[0]} ${cur[1]}（最大）`;
  const next = skillEffectValue(skill, rank + 1);
  return `${cur[0]} ${cur[1]} → ${nextVal(next[1])}`;
}
/* 全体ステータスの現在→次レベル（基礎性能は速度・経験値、ブーストは倍率） */
function skillTotalText(skill, rank) {
  const cur = skillEffects();
  const isBase = skill.branch === "base";
  const fmt = (f) => isBase
    ? `速度 ${fmtPerMin(f.speedPerMin)}km/分・経験値 ${fmtPerMin(f.xpPerMin)}XP/分`
    : `ブースト ×${fmtTrim(f.boostRate, 3)}`;
  if (rank >= skill.maxRank) return fmt(cur);
  const next = skillEffects(skill.id, rank + 1);
  if (fmt(cur) === fmt(next)) return fmt(cur);
  return `${fmt(cur)} → ${nextVal(fmt(next))}`;
}
function renderSkillDetail() {
  const popup = document.getElementById("skillPopup");
  const skill = SKILL_BY_ID[selectedSkillId];
  if (!skill || !skillPopupOpen) { popup.classList.add("hidden"); return; }
  const branch = SKILL_BRANCHES.find((b) => b.id === skill.branch);
  const rank = skillRank(skill.id);
  const cls = skillStateClass(skill);
  const canBuy = cls.includes("buyable");
  const reason = cls === "owned" ? "取得完了"
    : cls === "locked" ? `前提未達: ${skill.requires.map((req) => `${SKILL_BY_ID[req.id].name} Lv.${req.rank}`).join("＋")} が必要`
    : cls.includes("poor") ? `SP不足（保有 ${availableSp()} SP）`
    : "";
  const levelText = rank >= skill.maxRank
    ? `Lv.${rank}/${skill.maxRank}（最大）`
    : `Lv.${rank}/${skill.maxRank} → 次は ${nextVal(`Lv.${rank + 1}`)}`;
  const prereqText = skill.requires.length
    ? skill.requires.map((req) => `${SKILL_BY_ID[req.id].name} Lv.${req.rank}`).join("＋")
    : "なし";
  document.getElementById("skillPopupBody").innerHTML = `
    <div class="skill-detail-head">
      <span class="skill-icon" style="color:${branch.color}">${skillIconSvg(skill.icon)}</span>
      <strong id="skillPopupTitle">${esc(skill.name)}</strong>
      ${skill.unique ? `<span class="skill-unique-badge">ユニーク</span>` : ""}
      ${skill.final ? `<span class="skill-unique-badge final">最終</span>` : ""}
    </div>
    <p class="skill-detail-desc">${esc(skill.desc)}</p>
    <dl class="skill-popup-meta">
      <div><dt>レベル</dt><dd>${levelText}</dd></div>
      ${skillEffectValue(skill, rank) !== null ? `<div><dt>効果</dt><dd>${skillEffectText(skill, rank)}</dd></div>` : ""}
      <div><dt>全体</dt><dd>${skillTotalText(skill, rank)}</dd></div>
      ${skill.requires.length ? `<div><dt>前提</dt><dd>${esc(prereqText)}</dd></div>` : ""}
    </dl>
    ${reason ? `<p class="skill-popup-reason">${esc(reason)}</p>` : ""}
    <button type="button" id="skillBuyBtn" class="btn ${canBuy ? "go" : "ghost"} skill-popup-buy" ${canBuy ? "" : "disabled"}>
      ${rank >= skill.maxRank ? "取得完了" : `Lv.${rank + 1} に強化`}
    </button>`;
  popup.classList.remove("hidden");
  const buyBtn = document.getElementById("skillBuyBtn");
  if (buyBtn && canBuy) buyBtn.addEventListener("click", () => buySkill(skill.id));
}
/* ブースト詳細ポップアップ: 2種類の条件・現在の数値・倍率の付き方 */
let boostPopupOpen = false;
function openBoostPopup() {
  boostPopupOpen = true;
  renderBoostDetail();
  document.getElementById("boostPopup").classList.remove("hidden");
}
function closeBoostPopup() {
  boostPopupOpen = false;
  document.getElementById("boostPopup").classList.add("hidden");
}
function renderBoostDetail() {
  const fx = skillEffects();
  const b = fx.boostRate;
  const multFor = (stages) => `×${fmtTrim(1 + (b - 1) * stages, 3)}`;
  const ex = (minutes, ordinal) => {
    const st = boostStages(minutes, ordinal, fx);
    return `${minutes}分・その日${ordinal}回目 → ${st.total}段階（集中${st.focus}＋セッション${st.session}）で距離 ${multFor(st.total)}`;
  };
  const condRows = [
    fx.weekendDistanceRate ? "週末航行: 土日は距離+10%（割合を加算）" : "",
    fx.nightDistanceRate ? "夜間飛行: 夜21時以降は距離+10%（割合を加算）" : "",
    fx.dailyClearDistanceRate ? "デイリー全達成ブースト: 全達成した日は距離+15%（割合を加算）" : "",
    fx.streakDistanceRate ? "連続航行: 前日も記録がある日は距離+10%（割合を加算）" : "",
    fx.longDistanceRate ? "長距離航行: 1回50分以上の集中は距離+15%（割合を加算）" : "",
  ].filter(Boolean);
  document.getElementById("boostPopupBody").innerHTML = `
    <div class="skill-detail-head"><strong id="boostPopupTitle">ブースト詳細</strong></div>
    <dl class="skill-popup-meta boost-meta">
      <div><dt>ブースト</dt><dd>×${fmtTrim(b, 3)}（1段階あたり）</dd></div>
      <div><dt>速度</dt><dd>${fmtPerMin(fx.speedPerMin)}km/分（基礎値）</dd></div>
      <div><dt>経験値</dt><dd>${fmtPerMin(fx.xpPerMin)}XP/分（基礎値）</dd></div>
    </dl>
    <p class="boost-note">記録ごとの距離 = 集中分 × 速度 ×（1 + (ブースト − 1) × 段階数${condRows.length ? " + 条件ユニークの割合" : ""}）。
    段階は2種類の合計で最大4段階です。</p>
    <h3 class="boost-head">集中ブースト（最大3段階）</h3>
    <p class="boost-note">1回の集中が開始時間 ${fx.boostStartMin}分 を超えた後、${fmtTrim(fx.boostIntervalMin, 1)}分ごとに1段階増えます。
    現在は ${fx.boostStartMin + fx.boostIntervalMin}分で1段階、${fmtTrim(fx.boostStartMin + fx.boostIntervalMin * 2, 1)}分で2段階、${fmtTrim(fx.boostStartMin + fx.boostIntervalMin * 3, 1)}分で3段階です。</p>
    <h3 class="boost-head">セッションブースト（1段階）</h3>
    <p class="boost-note">その日の記録回数が ${fx.sessionThreshold}回以上 の記録に1段階付きます。</p>
    <h3 class="boost-head">現在の例</h3>
    <ul class="boost-examples">
      <li>${ex(25, 1)}</li>
      <li>${ex(25, fx.sessionThreshold)}</li>
      <li>${ex(60, fx.sessionThreshold)}</li>
    </ul>
    ${condRows.length ? `<h3 class="boost-head">条件ユニーク</h3><ul class="boost-examples">${condRows.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}
    <p class="boost-note">速度・経験値は基礎値です。経験値には付与時に連続倍率（2日×1.10〜上限×2.00）と条件ユニークの倍率が別途掛かり、合計倍率は×2.5で頭打ちになります。</p>`;
}
function buySkill(id) {
  const skill = SKILL_BY_ID[id];
  if (!skill) return;
  if (skillRank(id) >= skill.maxRank || !skillPrereqMet(skill) || availableSp() < skill.cost) return;
  state.game.skills[id] = skillRank(id) + 1;
  save();
  reconcileAutoTasks(); // デイリー増加スキルを即反映
  renderSkillTree();
  renderDaily();
  renderProgress();
  renderBgThemes();
  syncPlaces(true); // 距離上昇で目的地に到達したらお祝い＋到達ボーナス
  toast(`「${skill.name}」を Lv.${skillRank(id)}/${skill.maxRank} に強化しました`);
}
function openSkillTree() {
  renderSkillTree();
  document.getElementById("skillModal").classList.remove("hidden");
  document.getElementById("skillViewport").scrollTop = 0;
}
function closeSkillTree() {
  document.getElementById("skillModal").classList.add("hidden");
}
document.getElementById("playerCardBtn").addEventListener("click", openSkillTree);
document.getElementById("skillCloseBtn").addEventListener("click", closeSkillTree);
document.getElementById("skillPopupClose").addEventListener("click", closeSkillPopup);
document.getElementById("skillPopup").addEventListener("click", (e) => {
  if (e.target === e.currentTarget) closeSkillPopup();
});
document.getElementById("skillModal").addEventListener("click", (e) => {
  if (e.target === e.currentTarget) closeSkillTree();
});
document.getElementById("boostPopupClose").addEventListener("click", closeBoostPopup);
document.getElementById("boostPopup").addEventListener("click", (e) => {
  if (e.target === e.currentTarget) closeBoostPopup();
});
document.getElementById("skillRespecBtn").addEventListener("click", () => {
  if (spentSp() === 0) return;
  if (!confirm(`スキルを振り直しますか？使用した ${spentSp()} SP が全て戻ります（速度1km/分・経験値1XP/分・ブースト×1.10に戻ります）。`)) return;
  state.game.skills = {};
  save();
  reconcileAutoTasks();
  renderSkillTree();
  renderDaily();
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
/* 機械的なクリック音（Web Audio合成。見た目・サウンドのみのUI変更） */
let lastMechSoundAt = 0;
function mechSound(kind, force) {
  if (!state.settings.sound && !force) return;
  const nowMs = performance.now();
  if (nowMs - lastMechSoundAt < 45) return; // 連打で耳障りにならないよう間引く
  lastMechSoundAt = nowMs;
  try {
    const ctx = beep.ctx || (beep.ctx = new (window.AudioContext || window.webkitAudioContext)());
    if (ctx.state === "suspended") ctx.resume();
    const t = ctx.currentTime;
    const conf = {
      click:   { freq: 1900, dur: 0.045, gain: 0.05,  noise: 0.035 },
      toggle:  { freq: 1250, dur: 0.06,  gain: 0.055, noise: 0.045 },
      confirm: { freq: 840,  dur: 0.11,  gain: 0.07,  noise: 0.05 },
      close:   { freq: 620,  dur: 0.07,  gain: 0.05,  noise: 0.04 },
    }[kind] || { freq: 1600, dur: 0.05, gain: 0.05, noise: 0.04 };
    // 金属スイッチの打撃音: 短いノイズバースト＋矩形波の減衰
    const noiseLen = Math.max(1, Math.floor(ctx.sampleRate * 0.03));
    const buffer = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < noiseLen; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / noiseLen);
    const noise = ctx.createBufferSource(); noise.buffer = buffer;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = "bandpass"; noiseFilter.frequency.value = conf.freq * 1.6; noiseFilter.Q.value = 1.1;
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(conf.noise, t);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, t + 0.035);
    noise.connect(noiseFilter).connect(noiseGain).connect(ctx.destination);
    noise.start(t);
    const osc = ctx.createOscillator(); osc.type = "square";
    osc.frequency.setValueAtTime(conf.freq, t);
    osc.frequency.exponentialRampToValueAtTime(conf.freq * 0.55, t + conf.dur);
    const oscFilter = ctx.createBiquadFilter();
    oscFilter.type = "lowpass"; oscFilter.frequency.value = 3200;
    const oscGain = ctx.createGain();
    oscGain.gain.setValueAtTime(conf.gain, t);
    oscGain.gain.exponentialRampToValueAtTime(0.001, t + conf.dur);
    osc.connect(oscFilter).connect(oscGain).connect(ctx.destination);
    osc.start(t); osc.stop(t + conf.dur + 0.02);
    if (kind === "confirm") { // 確定音は2段のラッチ音
      const osc2 = ctx.createOscillator(); osc2.type = "square";
      osc2.frequency.setValueAtTime(conf.freq * 1.5, t + 0.055);
      const g2 = ctx.createGain();
      g2.gain.setValueAtTime(conf.gain * 0.8, t + 0.055);
      g2.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      osc2.connect(g2).connect(ctx.destination);
      osc2.start(t + 0.055); osc2.stop(t + 0.18);
    }
  } catch (e) { /* 音が出なくても動作は続ける */ }
}
document.addEventListener("pointerdown", (e) => {
  const el = e.target.closest("button, .git-row, .bg-theme-btn, [data-tab]");
  if (!el || el.disabled) return;
  if (el.id === "skillBuyBtn" || el.classList.contains("go")) mechSound("confirm");
  else if (el.classList.contains("modal-close")) mechSound("close");
  else mechSound("click");
}, true);
document.addEventListener("change", (e) => {
  if (e.target.matches('input[type="checkbox"], select')) {
    mechSound("toggle", e.target.id === "soundToggle" && e.target.checked);
  }
}, true);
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
  const phaseEl = document.getElementById("phaseLabel");
  phaseEl.textContent = timer.phase === "focus" ? "集中" : "休憩";
  phaseEl.classList.toggle("break", timer.phase === "break");
  document.getElementById("panel-timer").classList.toggle("running", timer.running);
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
  // 経験値は集中分×経験値(XP/分)×連続倍率など。削除時に同額を引けるよう記録に保存する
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
  toast(`「${tag.name}」${formatDuration(totalSec)}を記録しました（+${fmtXp(record.xpEarned)} XP・${fmtKm(recordDistanceKm(record, recordsOn(record.date).length))} 進みました）`);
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

// 月間グラフ縦軸: 最大値（分）に合わせて、きりのいい目盛り間隔と上限を選ぶ。
// 例) 最大45分→0/15/30/45、最大180分→0/60/120/180、最大100分→0/25/50/75/100。
// データなし（0分）の月は 0〜60分 を既定スケールにする。
function niceMinuteScale(maxMin) {
  if (!(maxMin > 0)) return { top: 60, ticks: [0, 15, 30, 45, 60] };
  let best = null;
  // まず従来の桁範囲で探し、候補が無い場合（数秒だけの記録で0.1分以下、
  // インポートされた極端に大きな記録など）だけ範囲を広げて探し直す。
  // これで通常の記録に対する目盛りの選び方は従来と変わらない。
  for (const [kMin, kMax] of [[-1, 4], [-4, 8]]) {
    for (let k = kMin; k <= kMax; k += 1) {
      for (const base of [1, 1.5, 2, 2.5, 3, 5, 6]) {
        const step = base * Math.pow(10, k);
        const intervals = Math.ceil(maxMin / step - 1e-9);
        if (intervals < 2 || intervals > 5) continue;
        const top = step * intervals;
        // 上限の余りが少なく、区間数が3〜4に近いものを優先
        const score = (top - maxMin) / maxMin + Math.abs(intervals - 4) * 0.08 - step / maxMin * 0.01;
        if (!best || score < best.score) best = { step, intervals, top, score };
      }
    }
    if (best) break;
  }
  if (!best) return { top: 60, ticks: [0, 15, 30, 45, 60] };
  const ticks = [];
  for (let i = 0; i <= best.intervals; i += 1) {
    ticks.push(Number((best.step * i).toPrecision(10)));
  }
  return { top: best.top, ticks };
}

function renderStats() {
  const { year, month } = statsCursor;
  document.getElementById("monthTitle").textContent = `${year}年${month + 1}月`;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthPrefix = `${year}-${String(month + 1).padStart(2, "0")}-`;
  const allMonthRecords = state.records.filter((r) => r.date.startsWith(monthPrefix));
  // フィルター: "all"=すべて / "none"=タグなし（タグ無し＋削除済みタグ）/ それ以外=タグid
  if (statsTagFilter !== "all" && statsTagFilter !== "none"
      && !state.tags.some((t) => t.id === statsTagFilter)) statsTagFilter = "all";
  const matchesFilter = (r) => statsTagFilter === "all"
    || (statsTagFilter === "none" ? tagKey(r.tagId) === null : r.tagId === statsTagFilter);
  const monthRecords = allMonthRecords.filter(matchesFilter);
  const filterEl = document.getElementById("statsTagFilter");
  filterEl.innerHTML = `<option value="all">すべて</option><option value="none">タグなし</option>` +
    state.tags.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("");
  filterEl.value = statsTagFilter;
  const cumSec = state.records.filter(matchesFilter).reduce((s, r) => s + r.durationSec, 0);
  document.getElementById("tagCumulative").textContent = `${statsTagFilter === "all" ? "全タグ" : statsTagFilter === "none" ? "タグなし" : tagById(statsTagFilter).name}の累計勉強時間：${formatDuration(cumSec)}`;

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
    const key = tagKey(r.tagId);
    m.set(key, (m.get(key) || 0) + r.durationSec);
  }
  const maxDaySec = Math.max(0, ...[...perDay.values()].map(
    (m) => [...m.values()].reduce((a, b) => a + b, 0)));

  // 縦軸スケール: その月の最大値（分）から、きりのいい目盛り間隔と上限を決める
  const yScale = niceMinuteScale(maxDaySec / 60);

  // 縦軸ラベル（0〜上限。単位は最上段に「分」を付ける）
  const yAxis = document.getElementById("graphYAxis");
  yAxis.innerHTML = yScale.ticks.map((v, i) => {
    const pct = (v / yScale.top) * 100;
    const text = i === yScale.ticks.length - 1 ? `${fmtNum(v)}分` : fmtNum(v);
    return `<span class="gy-label" style="bottom:${pct}%">${text}</span>`;
  }).join("");

  // 月間グラフ（タグ色で積み上げ）。目盛り線は棒の背面に敷く
  const graph = document.getElementById("monthGraph");
  let graphHtml = `<div class="graph-grid" aria-hidden="true">` +
    yScale.ticks.map((v) =>
      `<span class="grid-line${v === 0 ? " base" : ""}" style="bottom:${(v / yScale.top) * 100}%"></span>`).join("") +
    `</div>`;
  for (let d = 1; d <= daysInMonth; d += 1) {
    const dateStr = `${monthPrefix}${String(d).padStart(2, "0")}`;
    const tagMap = perDay.get(dateStr);
    const dayTotal = tagMap ? [...tagMap.values()].reduce((a, b) => a + b, 0) : 0;
    const stackPct = dayTotal ? (dayTotal / 60 / yScale.top) * 100 : 0;
    const segs = tagMap
      ? [...tagMap.entries()].map(([tagId, sec]) =>
          `<div class="graph-seg" style="height:${(sec / dayTotal) * 100}%;background:${esc(tagById(tagId).color)}"></div>`).join("")
      : "";
    const label = d % 5 === 0 ? d : ""; // 下部数字は5日単位のみ（5・10・…・30）。31日や28日の末尾には出さない
    graphHtml += `<div class="graph-col ${label ? "tick" : ""} ${dateStr === selectedDate ? "selected" : ""}"
        data-date="${dateStr}" title="${month + 1}/${d} 合計${formatDuration(dayTotal)}" role="button" tabindex="0">
        <div class="graph-stack${dayTotal ? " has-data" : ""}" style="height:${stackPct}%">${segs}</div>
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
      const wrap = tooltip.parentElement.getBoundingClientRect();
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
    const key = tagKey(r.tagId);
    tagTotals.set(key, (tagTotals.get(key) || 0) + r.durationSec);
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
    const tagIds = [...new Set(dayRecords.map((r) => tagKey(r.tagId)))].slice(0, 4);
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
  document.getElementById("dailyTitle").textContent = `今日のデイリー（${tasks.length}つ）`;
  const list = document.getElementById("taskList");
  list.innerHTML = tasks.map((task) => {
    const done = isTaskDone(today, task.id);
    const p = autoProgress(task, today);
    const progressPct = Math.min(100, (p.current / p.target) * 100);
    const progressText = p.unit === "分"
      ? `${formatDuration(p.current * 60)} / ${p.target}分`
      : `${fmtNum(Math.floor(p.current))} / ${fmtNum(p.target)}${p.unit}`;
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
    if (boostPopupOpen) { closeBoostPopup(); return; }
    if (skillPopupOpen) { closeSkillPopup(); return; }
    closeDaily();
    closeRouteFull();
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
  });
});



/* ---------- 初期化 ---------- */
function renderAll() {
  renderBgThemes();
  renderTagManage();
  renderStats();
  renderDaily();
  renderProgress();
  renderTimer();
}

// 新ツリーに存在しないスキルIDが残っていたら取り除く（旧JSONでも壊れないように）
{
  let pruned = false;
  for (const id of Object.keys(state.game.skills || {})) {
    if (!SKILL_BY_ID[id]) { delete state.game.skills[id]; pruned = true; }
  }
  if (pruned) save();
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
