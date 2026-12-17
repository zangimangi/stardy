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
      xpScheme: 2, // 2 = 60XPで1レベル固定
      skills: {}, // {skillId: rank}
      skillTreeVersion: 3, // 3 = 回路型・基礎スキル最大Lv.5／ユニーク最大Lv.1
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
    // XP制度の移行: 旧「累計100*(Lv-1)^2」から「60XPで1レベル」へ。
    // 旧レベルと、そのレベル内での進み具合の割合を保って換算し、レベルが下がらないようにする。
    if (!result.game.skills || typeof result.game.skills !== "object" || Array.isArray(result.game.skills)) {
      result.game.skills = {};
    }
    // スキルツリー刷新の移行: 旧ツリー（航行/集中/継続・ユニーク18ノード）で使ったSPは
    // 全額返還して未振り分けに戻す。レベル・XP・記録・タグは保持する。
    // 距離も新倍率で計算し直すため、到達判定済み最大距離は現在値で初期化し直す。
    if (!parsed.game || parsed.game.skillTreeVersion !== 3) {
      if (parsed.game && parsed.game.skillTreeVersion === 2) {
        // 回路型v2からの移行: 取得済みはレベルに変換する（基礎=Lv.1〜、ユニーク=Lv.1で完了）。
        // 基礎スピード5ノードは1スキル「基礎スピード」Lv.1〜5（×1.01〜×1.05）に統合。
        const stage = Math.max(0, ...[1, 2, 3, 4, 5].filter((i) => (Number(result.game.skills[`base-speed-${i}`]) || 0) > 0));
        for (let i = 1; i <= 5; i += 1) delete result.game.skills[`base-speed-${i}`];
        if (stage > 0) result.game.skills["base-speed"] = Math.min(5, stage);
        if (Object.keys(result.game.skills).length > 0) {
          result.game.skillNotice = "基礎スキルは最大Lv.5（Lv.5まで上げると次のスキルへ進めます）、ユニークスキルは最大Lv.1になりました。取得済みスキルはレベルに変換されています。";
        }
      } else if (Object.keys(result.game.skills).length > 0) {
        result.game.skills = {};
        result.game.skillRefundNotice = true;
        result.game.maxDistanceKm = null;
      }
      result.game.skillTreeVersion = 3;
      migrationApplied = true;
    }
    result.game.skillRefundNotice = !!result.game.skillRefundNotice;
    result.game.skillNotice = typeof result.game.skillNotice === "string" ? result.game.skillNotice : "";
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

/* ---------- ゲーム要素（経験値・レベル・デイリー） ---------- */
const ALL_CLEAR_BONUS_XP = 20;

/* ---------- スキルツリー（回路型・3枝48ノード） ----------
   レベルアップごとにSPを1獲得。中央コアから3本の回路が放射状に広がる。
   序盤は控えめ（基礎スピード ×1.01〜×1.05）だが、深いノードほど速度倍率が
   指数的に伸び、全取得で基礎スピードは約×20,000になる（実距離のまま海王星へ
   到達可能にするためのバランス）。XP倍率は連続ボーナス込みでも×2.5で頭打ち。
   効果は skillEffects() に集約し、XP付与・距離計算・デイリー数に実際に反映する。 */
const SKILL_BRANCHES = [
  { id: "base", name: "基礎性能上昇", icon: "gauge", color: "#8aa8a0", desc: "基礎スピードを指数的に引き上げる" },
  { id: "session", name: "セッションブースト", icon: "repeat", color: "#d5a34d", desc: "繰り返し記録するほど速くなる" },
  { id: "continuity", name: "連続時間ブースト", icon: "flame", color: "#80c69a", desc: "1回の集中が長いほど、その集中で進む距離が増える" },
];
/* slot: s1〜s10=本線、a1/a2・b1/b2・c1/c2=支線。座標は skillNodePos() で決める。
   基礎スキルは最大Lv.5で、Lv.5まで上げ切らないと次のスキルへ進めない。
   ユニークスキルは最大Lv.1（1回取得で完了し、次へ進める）。
   必要SPは全スキル・全レベルで1に統一。 */
function skillNode(id, branch, slot, name, icon, cost, requires, desc, unique) {
  return { id, branch, slot, name, icon, cost: 1, requires: requires.map((r) => ({ id: r, rank: 1 })),
    desc, unique: !!unique, maxRank: unique ? 1 : 5 };
}
const SKILLS = [
  /* ===== 基礎性能上昇（速度倍率が最も素直に伸びる） =====
     入口の「基礎スピード」は1スキルをLv.1〜5で ×1.01 → ×1.02 → … → ×1.05 と段階上昇 */
  skillNode("base-speed", "base", "s1", "基礎スピード", "gauge", 1, [], "進む距離の倍率（基礎スピード）が、レベルごとに×1.01／×1.02／×1.03／×1.04／×1.05になる。例：Lv.5なら勉強1分で1.05km進む"),
  skillNode("base-xp-1", "base", "s2", "基礎回路の整流", "circuit", 1, ["base-speed"], "勉強で得る経験値が1レベルごとに+0.2%増える（最大+1%）。あわせて基礎スピードが1レベルごとに約×1.009上がる"),
  skillNode("base-speed-plus-1", "base", "s3", "推進コイル微調整", "coil", 1, ["base-xp-1"], "基礎スピードが1レベルごとに約×1.016上がる（最大で約×1.08）"),
  skillNode("base-daily-plus", "base", "s4", "デイリー拡張端子", "list", 2, ["base-speed-plus-1"], "1日に出るデイリーが3つから4つに増える。あわせて基礎スピードが×1.19になる", true),
  skillNode("base-speed-plus-2", "base", "s5", "推進コイル増幅", "coil", 1, ["base-daily-plus"], "基礎スピードが1レベルごとに約×1.033上がる（最大で約×1.18）"),
  skillNode("base-side-xp-3", "base", "s6", "高効率変換器", "chip", 1, ["base-speed-plus-2"], "勉強で得る経験値が1レベルごとに+0.4%増える（最大+2%）。あわせて基礎スピードが1レベルごとに約×1.042上がる"),
  skillNode("base-side-speed", "base", "s7", "予備スラスター", "ship", 1, ["base-side-xp-3"], "基礎スピードが1レベルごとに約×1.052上がる（最大で約×1.29）"),
  skillNode("base-unique-xp", "base", "s8", "経験値増幅コア", "spark", 2, ["base-side-speed"], "すべての経験値（勉強・デイリー）が+3%増える。あわせて基礎スピードが×1.58になる", true),
  skillNode("base-speed-final", "base", "s9", "最終推進コイル", "core", 1, ["base-unique-xp"], "基礎スピードが1レベルごとに約×1.074上がる（最大で約×1.43）"),
  skillNode("base-complete", "base", "s10", "基礎性能・完全回路", "core", 3, ["base-speed-final"], "基礎スピードが×1.84になる", true),
  skillNode("base-side-xp-1", "base", "a1", "補助電源", "bolt", 1, ["base-speed"], "勉強で得る経験値が1レベルごとに+0.2%増える（最大+1%）。あわせて基礎スピードが1レベルごとに約×1.009上がる"),
  skillNode("base-arrival", "base", "a2", "到達信号増幅器", "flag", 2, ["base-side-xp-1"], "目的地（ISSやMOONなど）に到達するたび、経験値を+10もらえる。あわせて基礎スピードが×1.12になる", true),
  skillNode("base-side-xp-2", "base", "b1", "電圧安定化", "wave", 1, ["base-daily-plus"], "勉強で得る経験値が1レベルごとに+0.2%増える（最大+1%）。あわせて基礎スピードが1レベルごとに約×1.033上がる"),
  skillNode("base-xp-resonance", "base", "b2", "基礎XP共鳴", "spark", 2, ["base-side-xp-2"], "勉強で得る経験値が+2%増える。あわせて基礎スピードが×1.36になる", true),
  skillNode("base-aux-speed", "base", "c1", "補助推進回路", "satellite", 1, ["base-unique-xp"], "基礎スピードが1レベルごとに約×1.074上がる（最大で約×1.43）"),
  skillNode("base-unique-xp-2", "base", "c2", "経験値増幅コアII", "spark", 3, ["base-aux-speed"], "すべての経験値（勉強・デイリー）がさらに+3%増える。あわせて基礎スピードが×1.84になる", true),

  /* ===== セッションブースト（繰り返しで速度も伸びる） ===== */
  skillNode("ses-repeat-1", "session", "s1", "リピート回路 I", "repeat", 1, [], "その日2回目以降の勉強では、経験値が1レベルごとに+0.6%増える（最大+3%）。あわせて基礎スピードが1レベルごとに約×1.002上がる"),
  skillNode("ses-cycle-1", "session", "s2", "サイクル同期 I", "timer", 1, ["ses-repeat-1"], "集中と休憩のサイクルを完了するごとに、その勉強の経験値が1レベルごとに+0.2%ずつ増える（1サイクルあたり最大+1%、合計上限+5%）。あわせて基礎スピードが1レベルごとに約×1.006上がる"),
  skillNode("ses-flat-1", "session", "s3", "記録ボーナス端子", "chip", 1, ["ses-cycle-1"], "勉強を記録するたび、経験値が1レベルごとに+0.2追加される（最大+1）。あわせて基礎スピードが1レベルごとに約×1.011上がる"),
  skillNode("ses-daily-xp", "session", "s4", "デイリー信号増幅", "flag", 2, ["ses-flat-1"], "デイリー達成でもらえる経験値が+5%増える。あわせて基礎スピードが×1.13になる", true),
  skillNode("ses-repeat-2", "session", "s5", "リピート回路 II", "repeat", 1, ["ses-daily-xp"], "その日2回目以降の勉強の経験値が、さらに1レベルごとに+0.6%増える（リピート回路Iと合わせて最大+6%）。あわせて基礎スピードが1レベルごとに約×1.023上がる"),
  skillNode("ses-cycle-2", "session", "s6", "サイクル同期 II", "timer", 1, ["ses-repeat-2"], "完了サイクルごとの経験値アップが、さらに1レベルごとに+0.2%増える（サイクル同期Iと合わせて1サイクルあたり最大+2%、合計上限+10%）。あわせて基礎スピードが1レベルごとに約×1.030上がる"),
  skillNode("ses-repeat-dist", "session", "s7", "反復推進", "ship", 1, ["ses-cycle-2"], "その日2回目以降の勉強では、進む距離が1レベルごとに+6%増える（最大+30%）。あわせて基礎スピードが1レベルごとに約×1.037上がる"),
  skillNode("ses-third", "session", "s8", "トリプルセッション", "layers", 2, ["ses-repeat-dist"], "その日3回目以降の勉強では、経験値が+5%増える。あわせて基礎スピードが×1.38になる", true),
  skillNode("ses-repeat-3", "session", "s9", "リピート回路 III", "repeat", 1, ["ses-third"], "その日2回目以降の勉強の経験値が、さらに1レベルごとに+0.8%増える（リピート回路I・IIと合わせて最大+10%）。あわせて基礎スピードが1レベルごとに約×1.052上がる"),
  skillNode("ses-final", "session", "s10", "無限反復エンジン", "infinity", 3, ["ses-repeat-3"], "その日2回目以降の勉強では、経験値がさらに+5%（合計最大+15%）、進む距離がさらに+20%（反復推進と合わせて最大+50%）増える。あわせて基礎スピードが×1.54になる", true),
  skillNode("ses-first", "session", "a1", "起動ブースト", "bolt", 1, ["ses-cycle-1"], "その日最初の勉強では、経験値が1レベルごとに+0.6%増える（最大+3%）。あわせて基礎スピードが1レベルごとに約×1.011上がる"),
  skillNode("ses-tags", "session", "a2", "タグ共鳴", "tag", 2, ["ses-first"], "その日に2種類以上のタグで勉強すると、その日の経験値が+5%増える。あわせて基礎スピードが×1.13になる", true),
  skillNode("ses-cycle-dist", "session", "b1", "サイクル推進", "spiral", 1, ["ses-repeat-2"], "完了サイクルごとに、その勉強で進む距離が1レベルごとに+2%ずつ増える（1サイクルあたり最大+10%、合計上限+30%）。あわせて基礎スピードが1レベルごとに約×1.030上がる"),
  skillNode("ses-weekend", "session", "b2", "週末航行モード", "ufo", 2, ["ses-cycle-dist"], "土曜・日曜の経験値が+5%増える。あわせて基礎スピードが×1.31になる", true),
  skillNode("ses-flat-2", "session", "c1", "記録ボーナス増設", "chip", 1, ["ses-third"], "勉強を記録するたびの追加経験値が、さらに1レベルごとに+0.2増える（記録ボーナス端子と合わせて最大+2）。あわせて基礎スピードが1レベルごとに約×1.052上がる"),
  skillNode("ses-daily-plus", "session", "c2", "デイリー二重拡張", "list", 3, ["ses-flat-2"], "1日に出るデイリーがさらに1つ増えて、最大5つになる。あわせて基礎スピードが×1.54になる", true),

  /* ===== 連続時間ブースト（継続で速度も伸びる） ===== */
  skillNode("con-streak-1", "continuity", "s1", "集中ブースト I", "flame", 1, [], "集中30分から一定間隔（最初は5分ごと、間隔短縮スキルで最短3分ごと）でブーストが1段階上がり（最大20段階）、その集中で進む距離が増える。このスキルは1段階あたりの上がり幅を1レベルごとに+0.04%増やす（最大+0.2%）。全スキル最大では1段階+3.5%、20段階で距離×1.70になる。あわせて基礎スピードが1レベルごとに約×1.002上がる"),
  skillNode("con-long-25", "continuity", "s2", "集中ブースト II", "hourglass", 1, ["con-streak-1"], "集中30分から一定間隔（最初は5分ごと、間隔短縮スキルで最短3分ごと）でブーストが1段階上がり（最大20段階）、その集中で進む距離が増える。このスキルは1段階あたりの上がり幅を1レベルごとに+0.06%増やす（最大+0.3%）。全スキル最大では1段階+3.5%、20段階で距離×1.70になる。あわせて基礎スピードが1レベルごとに約×1.006上がる"),
  skillNode("con-streak-2", "continuity", "s3", "集中ブースト III", "flame", 1, ["con-long-25"], "集中30分から一定間隔（最初は5分ごと、間隔短縮スキルで最短3分ごと）でブーストが1段階上がり（最大20段階）、その集中で進む距離が増える。このスキルは1段階あたりの上がり幅を1レベルごとに+0.04%増やす（最大+0.2%）。全スキル最大では1段階+3.5%、20段階で距離×1.70になる。あわせて基礎スピードが1レベルごとに約×1.011上がる"),
  skillNode("con-streak-cap", "continuity", "s4", "集中ブースト IV", "chart", 2, ["con-streak-2"], "集中30分から一定間隔（最初は5分ごと、間隔短縮スキルで最短3分ごと）でブーストが1段階上がり（最大20段階）、その集中で進む距離が増える。このスキルは1段階あたりの上がり幅を+0.3%増やす。全スキル最大では1段階+3.5%、20段階で距離×1.70になる。あわせて基礎スピードが×1.13になる", true),
  skillNode("con-long-50", "continuity", "s5", "集中ブースト V", "hourglass", 1, ["con-streak-cap"], "集中30分から一定間隔（最初は5分ごと、間隔短縮スキルで最短3分ごと）でブーストが1段階上がり（最大20段階）、その集中で進む距離が増える。このスキルは1段階あたりの上がり幅を1レベルごとに+0.08%増やす（最大+0.4%）。全スキル最大では1段階+3.5%、20段階で距離×1.70になる。あわせて基礎スピードが1レベルごとに約×1.023上がる"),
  skillNode("con-streak-dist", "continuity", "s6", "集中ブースト VI", "ship", 1, ["con-long-50"], "集中30分から一定間隔（最初は5分ごと、間隔短縮スキルで最短3分ごと）でブーストが1段階上がり（最大20段階）、その集中で進む距離が増える。このスキルは1段階あたりの上がり幅を1レベルごとに+0.08%増やす（最大+0.4%）。全スキル最大では1段階+3.5%、20段階で距離×1.70になる。あわせて基礎スピードが1レベルごとに約×1.030上がる"),
  skillNode("con-long-90", "continuity", "s7", "集中ブースト VIII", "scope", 1, ["con-streak-dist"], "集中30分から一定間隔（最初は5分ごと、間隔短縮スキルで最短3分ごと）でブーストが1段階上がり（最大20段階）、その集中で進む距離が増える。このスキルは1段階あたりの上がり幅を1レベルごとに+0.08%増やす（最大+0.4%）。全スキル最大では1段階+3.5%、20段階で距離×1.70になる。あわせて基礎スピードが1レベルごとに約×1.037上がる"),
  skillNode("con-unique-xp", "continuity", "s8", "経験値共鳴コア", "spark", 2, ["con-long-90"], "すべての経験値（勉強・デイリー）が+3%増える。あわせて基礎スピードが×1.38になる", true),
  skillNode("con-streak-3", "continuity", "s9", "集中ブースト IX", "flame", 1, ["con-unique-xp"], "集中30分から一定間隔（最初は5分ごと、間隔短縮スキルで最短3分ごと）でブーストが1段階上がり（最大20段階）、その集中で進む距離が増える。このスキルは1段階あたりの上がり幅を1レベルごとに+0.06%増やす（最大+0.3%）。全スキル最大では1段階+3.5%、20段階で距離×1.70になる。あわせて基礎スピードが1レベルごとに約×1.052上がる"),
  skillNode("con-final", "continuity", "s10", "集中ブースト XI", "infinity", 3, ["con-streak-3"], "集中30分から一定間隔（最初は5分ごと、間隔短縮スキルで最短3分ごと）でブーストが1段階上がり（最大20段階）、その集中で進む距離が増える。このスキルは1段階あたりの上がり幅を+0.3%増やす。全スキル最大では1段階+3.5%、20段階で距離×1.70になる。あわせて基礎スピードが×1.54になる", true),
  skillNode("con-dawn", "continuity", "a1", "暁と黄昏", "horizon", 1, ["con-long-25"], "朝9時前、または夜21時以降の経験値が1レベルごとに+1%増える（最大+5%）。あわせて基礎スピードが1レベルごとに約×1.011上がる"),
  skillNode("con-daily-xp", "continuity", "a2", "デイリー継続増幅", "flag", 2, ["con-dawn"], "デイリー達成でもらえる経験値が+5%増える。あわせて基礎スピードが×1.13になる", true),
  skillNode("con-side-streak", "continuity", "b1", "集中ブースト VII", "circuit", 1, ["con-long-50"], "集中30分から一定間隔（最初は5分ごと、間隔短縮スキルで最短3分ごと）でブーストが1段階上がり（最大20段階）、その集中で進む距離が増える。このスキルは1段階あたりの上がり幅を1レベルごとに+0.04%増やす（最大+0.2%）。全スキル最大では1段階+3.5%、20段階で距離×1.70になる。あわせて基礎スピードが1レベルごとに約×1.030上がる"),
  skillNode("con-arrival", "continuity", "b2", "到達記念回路", "planet", 2, ["con-side-streak"], "目的地（ISSやMOONなど）に到達するたび、経験値を+10もらえる。あわせて基礎スピードが×1.31になる", true),
  skillNode("con-long-25-plus", "continuity", "c1", "集中ブースト X", "coil", 1, ["con-unique-xp"], "集中30分から一定間隔（最初は5分ごと、間隔短縮スキルで最短3分ごと）でブーストが1段階上がり（最大20段階）、その集中で進む距離が増える。このスキルは1段階あたりの上がり幅を1レベルごとに+0.06%増やす（最大+0.3%）。全スキル最大では1段階+3.5%、20段階で距離×1.70になる。あわせて基礎スピードが1レベルごとに約×1.052上がる"),
  skillNode("con-weekly", "continuity", "c2", "集中ブースト XII", "calendar", 3, ["con-long-25-plus"], "集中30分から一定間隔（最初は5分ごと、間隔短縮スキルで最短3分ごと）でブーストが1段階上がり（最大20段階）、その集中で進む距離が増える。このスキルは1段階あたりの上がり幅を+0.2%増やす。全スキル最大では1段階+3.5%、20段階で距離×1.70になる。あわせて基礎スピードが×1.54になる", true),
  skillNode("con-interval", "continuity", "d1", "ブースト間隔短縮", "timer", 1, ["con-long-90"], "集中ブーストの段階が上がる間隔が短くなる。開始は30分のまま、間隔は1レベルごとに0.2分ずつ短くなり、5分ごと→4.8分→4.6分→4.4分→4.2分→4分ごとになる。段階の上限は20段階のままなので、最大倍率は変わらず、より短い集中で上限に近づく"),
  skillNode("con-interval-plus", "continuity", "d2", "ブースト間隔短縮・改", "timer", 1, ["con-interval"], "集中ブーストの段階が上がる間隔がさらに短くなる。開始は30分のまま、間隔は4分ごと→3分ごとになる。段階の上限は20段階のままなので、最大倍率は変わらず、87分以上の集中で上限（全スキル最大で距離×1.70）に達する", true),
];
const SKILL_BY_ID = Object.fromEntries(SKILLS.map((s) => [s.id, s]));
// 前提条件: 基礎スキルはLv.5まで上げ切らないと次へ進めない。ユニークはLv.1で完了。
for (const skill of SKILLS) {
  for (const req of skill.requires) req.rank = SKILL_BY_ID[req.id].maxRank;
}
/* 速度倍率テーブル: 各ノードを最大まで上げたときの基礎スピード乗算係数。
   基礎スキルはレベル比例（係数^(Lv/5)）、ユニークは取得で一括。
   入口の「基礎スピード」（×1.01〜×1.05）と合わせて全取得で約×20,000。
   配分は基礎系40%・セッション系30%・連続系30%（対数比）で、深いノードほど大きい。 */
const SPEED_FACTORS = {
  "base-xp-1": 1.0444, "base-speed-plus-1": 1.0814, "base-daily-plus": 1.1936,
  "base-speed-plus-2": 1.1750, "base-side-xp-3": 1.2304, "base-side-speed": 1.2910,
  "base-unique-xp": 1.5798, "base-speed-final": 1.4265, "base-complete": 1.838461,
  "base-side-xp-1": 1.0444, "base-arrival": 1.1245, "base-side-xp-2": 1.1750,
  "base-xp-resonance": 1.3648, "base-aux-speed": 1.4265, "base-unique-xp-2": 1.8387,
  "ses-repeat-1": 1.0111, "ses-cycle-1": 1.0313, "ses-flat-1": 1.0571,
  "ses-daily-xp": 1.1336, "ses-repeat-2": 1.1211, "ses-cycle-2": 1.1584,
  "ses-repeat-dist": 1.1985, "ses-third": 1.3830, "ses-repeat-3": 1.2865,
  "ses-final": 1.5401, "ses-first": 1.0571, "ses-tags": 1.1336,
  "ses-cycle-dist": 1.1584, "ses-weekend": 1.3121, "ses-flat-2": 1.2865,
  "ses-daily-plus": 1.5401,
  "con-streak-1": 1.0111, "con-long-25": 1.0313, "con-streak-2": 1.0571,
  "con-streak-cap": 1.1336, "con-long-50": 1.1211, "con-streak-dist": 1.1584,
  "con-long-90": 1.1985, "con-unique-xp": 1.3830, "con-streak-3": 1.2865,
  "con-final": 1.5401, "con-dawn": 1.0571, "con-daily-xp": 1.1336,
  "con-side-streak": 1.1584, "con-arrival": 1.3121, "con-long-25-plus": 1.2865,
  "con-weekly": 1.5401,
};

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

/* 回路基板レイアウト: 中央コア (700,500) から3枝が放射状に広がる。
   本線は直角に折れながら外へ進み、支線は本線の節から横へ伸びる。 */
const CIRCUIT_W = 1600;
const CIRCUIT_H = 1240;
const CIRCUIT_CORE = { x: 800, y: 640 };
const BRANCH_DIR = {
  base: { dx: 0, dy: -1 },
  session: { dx: -0.866, dy: 0.5 },
  continuity: { dx: 0.866, dy: 0.5 },
};
function skillNodePos(skill) {
  const { dx, dy } = BRANCH_DIR[skill.branch];
  const px = -dy, py = dx; // 進行方向に対する垂直ベクトル
  const spineOffset = [0, -36, 36, -36, 36, -36, 36, -36, 36, 0];
  const at = (dist, off) => ({
    x: Math.round(CIRCUIT_CORE.x + dx * dist + px * off),
    y: Math.round(CIRCUIT_CORE.y + dy * dist + py * off),
  });
  const slot = skill.slot;
  if (slot[0] === "s") {
    const i = Number(slot.slice(1));
    return at(88 + (i - 1) * 52, spineOffset[i - 1]);
  }
  // 支線: a は s2、b は s5、c は s8 の節から横へ
  const anchor = { a: 2, b: 5, c: 8 }[slot[0]];
  const side = slot[0] === "b" ? 1 : -1;
  const step = Number(slot.slice(1));
  const anchorDist = 88 + (anchor - 1) * 52;
  return at(anchorDist + (step - 1) * 66, spineOffset[anchor - 1] + side * (118 + (step - 1) * 30));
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
  const u = (id) => (skillRank(id) > 0 ? 1 : 0); // ユニーク（最大Lv.1）
  const n = (id) => skillRank(id) / 5; // 基礎スキル（最大Lv.5、効果はレベル比例）
  // 基礎スピード: 入口はLv.1〜5で ×1.01〜×1.05、その先は各ノードの係数を乗算し
  // 指数的に伸びる（全取得で約×20,000）
  let baseSpeed = 1 + 0.01 * skillRank("base-speed");
  for (const skill of SKILLS) {
    const factor = SPEED_FACTORS[skill.id];
    if (factor) baseSpeed *= Math.pow(factor, skillRank(skill.id) / skill.maxRank);
  }
  return {
    baseSpeed,
    distanceMult: baseSpeed,
    // 条件付き距離ボーナス（基礎スピード込みの距離に対する割合で乗算的に効く）
    repeatDistanceRate: 0.30 * n("ses-repeat-dist") + 0.20 * u("ses-final"), // 最大+50%
    cycleDistanceRate: 0.10 * n("ses-cycle-dist"), // サイクルごと、上限+30%
    // 集中時間ブースト: 集中30分から5分ごとに1段階上がり、最大20段階（125分以上）。
    // 1段階あたりの上がり幅はスキルで増え、全取得で+3.5%/段階、最大で距離×1.70。
    longFocusPerStageRate: 0.002 * n("con-streak-1") + 0.003 * n("con-long-25")
      + 0.002 * n("con-streak-2") + 0.003 * u("con-streak-cap")
      + 0.004 * n("con-long-50") + 0.004 * n("con-streak-dist")
      + 0.002 * n("con-side-streak") + 0.004 * n("con-long-90")
      + 0.003 * n("con-streak-3") + 0.003 * n("con-long-25-plus")
      + 0.003 * u("con-final") + 0.002 * u("con-weekly"), // 最大+3.5%/段階
    // 段階が上がる間隔（分）: 5分ごと → 間隔短縮Lv.5で4分ごと → 改で3分ごと
    longFocusIntervalMin: 5 - 0.2 * skillRank("con-interval") - 1 * u("con-interval-plus"),
    arrivalBonusXp: 10 * u("base-arrival") + 10 * u("con-arrival"),
    baseXpMult: 1 + 0.01 * n("base-xp-1") + 0.01 * n("base-side-xp-1")
      + 0.01 * n("base-side-xp-2") + 0.02 * n("base-side-xp-3")
      + 0.02 * u("base-xp-resonance"), // 最大+7%
    allXpMult: 1 + 0.03 * u("base-unique-xp") + 0.03 * u("base-unique-xp-2")
      + 0.03 * u("con-unique-xp"), // 最大+9%
    dailyCount: 3 + u("base-daily-plus") + u("ses-daily-plus"), // 最大5つ
    dailyXpMult: 1 + 0.05 * u("ses-daily-xp") + 0.05 * u("con-daily-xp"),
    firstSessionBonus: 0.03 * n("ses-first"),
    repeatXpBonus: 0.03 * n("ses-repeat-1") + 0.03 * n("ses-repeat-2")
      + 0.04 * n("ses-repeat-3") + 0.05 * u("ses-final"), // 最大+15%
    thirdPlusBonus: 0.05 * u("ses-third"),
    cycleXpPer: 0.01 * n("ses-cycle-1") + 0.01 * n("ses-cycle-2"),
    cycleXpCap: 0.05 * n("ses-cycle-1") + 0.05 * n("ses-cycle-2"),
    flatXpPerSession: 1 * n("ses-flat-1") + 1 * n("ses-flat-2"),
    tagDiversityBonus: 0.05 * u("ses-tags"),
    weekendBonus: 0.05 * u("ses-weekend"),
    dawnDuskBonus: 0.05 * n("con-dawn"),
  };
}
function distanceMultiplier() { return skillEffects().distanceMult; }
/* 集中時間ブースト倍率: 集中30分から5分ごとに1段階上がる段階制。
   30分で1段階、以降は間隔ごと（最初は5分、間隔短縮スキルで最短3分）に1段階、最大20段階。
   30分未満は×1.00（ブーストなし）。1段階あたりの上がり幅はスキルで増える。 */
function longFocusStage(minutes, fx) {
  if (minutes < 30) return 0;
  const f = fx || skillEffects();
  return Math.min(20, Math.floor((minutes - 30) / f.longFocusIntervalMin) + 1);
}
function longFocusMultiplier(minutes, fx) {
  const f = fx || skillEffects();
  return 1 + f.longFocusPerStageRate * longFocusStage(minutes, f);
}

/* ---------- 星間航路：距離システム ----------
   基本は勉強1分 = 1km。スキルで基礎スピードが指数的に上がり（全取得で約×20,000）、
   セッション／連続時間ブーストの条件ボーナスが基礎スピード込みの距離に割合で加わる。
   目的地までの距離は実距離のままで、全スキル取得＋継続勉強で海王星へ到達できる。 */
const START_PLACE = { id: "earth", name: "EARTH", km: 0, realKm: 0, color: "#3a7bd5", color2: "#7db3e8", desc: "出発地点", area: "宇宙" };
const DESTINATIONS = [
  { id: "iss",     name: "ISS",    km: 400,   realKm: 400,        color: "#9fd8e8", color2: "#e8f6ff", desc: "国際宇宙ステーション", area: "宇宙" },
  { id: "moon",    name: "MOON",     km: 384400,  realKm: 384400,     color: "#b8bcc9", color2: "#eef0f5", desc: "EARTHの衛星", area: "宇宙" },
  { id: "venus",   name: "VENUS",   km: 41900000,  realKm: 41900000,   color: "#d9a441", color2: "#f2d492", desc: "明けの明星", area: "宇宙" },
  { id: "mars",    name: "MARS",   km: 78300000,  realKm: 78300000,   color: "#c1553b", color2: "#e08a63", desc: "赤い惑星", area: "宇宙" },
  { id: "mercury", name: "MERCURY",   km: 91600000,  realKm: 91600000,   color: "#9a8f85", color2: "#c9beb2", desc: "SUNに最も近い惑星", area: "宇宙" },
  { id: "sun",     name: "SUN",   km: 149600000, realKm: 149600000,  color: "#e8760a", color2: "#ffc93a", desc: "SOLAR SYSTEMの中心", area: "宇宙" },
  { id: "jupiter", name: "JUPITER",   km: 628000000, realKm: 628000000,  color: "#c89b6d", color2: "#e8d3ae", desc: "SOLAR SYSTEM最大の惑星", area: "宇宙" },
  { id: "saturn",  name: "SATURN",   km: 1275000000, realKm: 1275000000, color: "#cbb26a", color2: "#efe0b0", desc: "環を持つ惑星", area: "宇宙" },
  { id: "uranus",  name: "URANUS", km: 2720000000, realKm: 2720000000, color: "#5fb8b5", color2: "#a8e0dd", desc: "横倒しの惑星", area: "宇宙" },
  { id: "neptune", name: "NEPTUNE", km: 4350000000, realKm: 4350000000, color: "#3556c9", color2: "#7d9bf0", desc: "SOLAR SYSTEM最果ての惑星", area: "宇宙" },
];
function totalStudyMinutes() {
  return Math.floor(state.records.reduce((a, r) => a + (r.durationSec || 0), 0) / 60);
}
function totalStudyMinutesExact() {
  return state.records.reduce((a, r) => a + (r.durationSec || 0), 0) / 60;
}
/* 条件付き距離ボーナス: 記録履歴から決定的に計算する（スキル取得で即反映される）。
   2回目以降のセッション／完了サイクル／30分以上の集中、の集中分に割合を掛ける。 */
function distanceBonusKm() {
  const fx = skillEffects();
  if (!fx.repeatDistanceRate && !fx.cycleDistanceRate && !fx.longFocusPerStageRate) return 0;
  const byDate = new Map();
  for (const r of state.records) {
    if (!byDate.has(r.date)) byDate.set(r.date, []);
    byDate.get(r.date).push(r);
  }
  let bonus = 0;
  for (const [dateStr, records] of byDate) {
    const sorted = [...records].sort((a, b) => String(a.endedAt).localeCompare(String(b.endedAt)));
    sorted.forEach((r, idx) => {
      const minutes = (r.durationSec || 0) / 60;
      if (idx >= 1) bonus += minutes * fx.baseSpeed * fx.repeatDistanceRate;
      if (r.cycles) bonus += minutes * fx.baseSpeed * Math.min(0.30, fx.cycleDistanceRate * r.cycles);
      bonus += minutes * fx.baseSpeed * (longFocusMultiplier(minutes, fx) - 1);
    });
  }
  return bonus;
}
function distanceKm() { return totalStudyMinutesExact() * distanceMultiplier() + distanceBonusKm(); }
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
/* ---------- 背景テーマ（到達した天体で解放） ---------- */
const BG_THEMES = [START_PLACE, ...DESTINATIONS];
function bgThemeUnlocked(id) {
  if (id === "earth") return true;
  return reachedPlaces().some((p) => p.id === id);
}
function nextDestination() {
  return nextPlace(distanceKm()) || DESTINATIONS[DESTINATIONS.length - 1];
}
function applyBgTheme() {
  const selected = state.settings.bgTheme || "auto";
  let id = selected === "auto" ? nextDestination().id : selected;
  if (selected !== "auto" && !bgThemeUnlocked(id)) id = "earth";
  document.body.dataset.bgTheme = id;
  // v38: 背景は画像ではなくCSSの宇宙背景。テーマ天体の色をCSS変数で渡す。
  const themePlace = BG_THEMES.find((p) => p.id === id) || START_PLACE;
  document.body.style.setProperty("--theme-color", themePlace.color);
  document.body.style.setProperty("--theme-color2", themePlace.color2);
  const label = document.getElementById("windowTarget");
  if (label) {
    const place = BG_THEMES.find((p) => p.id === id);
    label.textContent = selected === "auto" ? `次の目的地 ${place.name}` : place.name;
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
  const autoPlace = nextDestination();
  const autoBtn = `<button type="button" class="bg-theme-btn ${current === "auto" ? "selected" : ""}"
      data-bg-theme="auto" aria-pressed="${current === "auto"}" aria-label="背景テーマ 自動（次の目的地 ${esc(autoPlace.name)}）">
    <span class="bg-theme-preview" style="background:
      radial-gradient(1px 1px at 22% 30%, rgba(255,255,255,.9), transparent 60%),
      radial-gradient(1px 1px at 64% 18%, rgba(255,255,255,.7), transparent 60%),
      radial-gradient(circle at 82% -30%, ${autoPlace.color2} 0, ${autoPlace.color} 46%, transparent 47.5%),
      radial-gradient(ellipse at 12% 108%, ${autoPlace.color}66, transparent 62%),
      linear-gradient(180deg, #0a0e12, #07090b)"></span>
    <span class="bg-theme-name">自動</span>
    <span class="bg-theme-status">${current === "auto" ? "選択中" : `次の目的地 ${esc(autoPlace.name)}`}</span>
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
      const name = btn.dataset.bgTheme === "auto" ? "自動（次の目的地）"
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
/* 進捗タブ：縦型ルート表示。
   近い順に下から上へ並び、到達済み・現在地・次の目標だけを表示する。
   それより先の目標は到達するまで伏せ、目標に到達するたびに次の目標が上に現れる。
   星一覧リストは置かない。 */
function routeOrbHtml(p, sizeClass) {
  if (p.id === "iss") {
    return `<span class="route-orb iss ${sizeClass}" aria-hidden="true">
      <svg viewBox="-16 -8 32 16"><rect x="-15" y="-4" width="10" height="8" rx="1" class="iss-panel"/><rect x="5" y="-4" width="10" height="8" rx="1" class="iss-panel"/><rect x="-5" y="-2.6" width="10" height="5.2" rx="2.4" class="iss-body"/></svg>
    </span>`;
  }
  return `<span class="route-orb ${sizeClass}${p.id === "saturn" ? " saturn" : ""}${p.id === "sun" ? " sun" : ""}"
    style="background:radial-gradient(circle at 32% 30%, ${p.color2}, ${p.color} 62%, #0a0e2a 105%)" aria-hidden="true"></span>`;
}
function renderProgress() {
  const dist = distanceKm();
  const cur = currentPlace(dist);
  const next = nextPlace(dist);
  const reached = reachedPlaces();
  document.getElementById("progressSummary").innerHTML =
    `<div class="progress-stat"><span class="progress-num">${fmtKm(dist)}</span><span class="progress-cap">累計距離</span></div>` +
    `<div class="progress-stat"><span class="progress-num">${esc(cur.name)}</span><span class="progress-cap">現在地（${esc(cur.desc)}）</span></div>` +
    `<div class="progress-stat"><span class="progress-num">${next ? `あと${fmtKm(next.km - dist)}` : "到達完了"}</span><span class="progress-cap">${next ? `次の目標：${esc(next.name)}（勉強 約${fmtNum(remainingStudyMinutes(next.km - dist))}分）` : "全目的地到達"}</span></div>`;

  // 表示するのは地球・到達済み・次の目標だけ（先の目標は伏せる）
  const visible = [START_PLACE, ...DESTINATIONS.filter((p) => reached.some((r) => r.id === p.id))];
  if (next) visible.push(next);
  const ROW_H = 104;
  const curIndex = visible.findIndex((p) => p.id === cur.id);
  const span = next ? Math.max(1, next.km - cur.km) : 1;
  const frac = next ? Math.min(1, Math.max(0, (dist - cur.km) / span)) : 0;
  // 現在地マーカー（宇宙船）の縦位置: 現在地の行中心から次の目標へ向けて進む
  const shipBottom = curIndex * ROW_H + ROW_H / 2 + (next ? frac * ROW_H : 0);
  const fillHeight = curIndex * ROW_H + ROW_H / 2 + (next ? frac * ROW_H : 0);

  const rows = [...visible].reverse().map((p) => {
    const done = p.id === "earth" || reached.some((r) => r.id === p.id);
    const isCur = cur.id === p.id;
    const isNext = next && next.id === p.id;
    const cls = isNext ? "next" : isCur ? "current" : "reached";
    const status = isNext ? "次の目標" : isCur ? "現在地" : "到達済み";
    const meta = isNext
      ? `あと${fmtKm(p.km - dist)}（勉強 約${fmtNum(remainingStudyMinutes(p.km - dist))}分）`
      : p.id === "earth" ? "EARTHから 0km"
      : `EARTHから実距離 約${fmtKm(p.realKm)}`;
    const progressBar = isNext
      ? `<span class="route-progress"><span class="route-progress-fill" style="width:${(frac * 100).toFixed(1)}%"></span></span>
         <span class="route-progress-text">${esc(cur.name)}→${esc(p.name)} 進行 ${Math.floor(frac * 100)}%（${fmtKm(Math.max(0, dist - cur.km))} / ${fmtKm(span)}）</span>`
      : "";
    return `<div class="route-row ${cls}" data-place="${p.id}">
      <span class="route-node">${routeOrbHtml(p, isNext || isCur ? "big" : "")}${isNext ? `<span class="route-pulse" aria-hidden="true"></span>` : ""}</span>
      <span class="route-info">
        <span class="route-name">${esc(p.name)}<span class="route-status">${status}</span></span>
        <span class="route-desc">${esc(p.desc)}</span>
        <span class="route-meta">${esc(meta)}</span>
        ${progressBar}
      </span>
    </div>`;
  }).join("");
  document.getElementById("progressRoute").innerHTML =
    `<div class="route-track" style="height:${visible.length * ROW_H}px">
       <span class="route-line" aria-hidden="true"></span>
       <span class="route-line-fill" style="height:${fillHeight}px" aria-hidden="true"></span>
       ${rows}
       <span class="route-ship" style="bottom:${shipBottom}px" aria-hidden="true">
         <svg viewBox="-30 -16 60 32">${shipMarkerSvg(0, 0, 1, -90)}</svg>
       </span>
       ${next ? `<span class="route-fade" aria-hidden="true"></span>` : `<div class="route-complete">全目的地到達！</div>`}
     </div>`;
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
  // 2日連続×1.10、以降1日ごとに+5%、上限×2.00
  const d = days == null ? streakDays() : days;
  if (d < 2) return 1;
  return Math.min(2.00, 1.10 + 0.05 * (d - 2));
}
/* XP付与: 基礎XPに連続倍率とスキル効果を掛けて実際に加算し、付与額を返す。
   kind: "focus"（集中1分=1XP）/ "daily"（デイリー） */
function awardXp(baseXp, kind, ctx) {
  const c = ctx || {};
  const fx = skillEffects();
  const dateStr = c.date || todayStr();
  let base = baseXp;
  let mult = streakMultiplier() * fx.allXpMult * fx.baseXpMult;
  if (kind === "focus") {
    base += fx.flatXpPerSession; // 記録ごとの固定ボーナス
    const minutes = c.minutes || 0;
    // その日の何回目のセッションか（記録追加後に呼ばれるので現在の記録を含む）
    const sessionIndex = c.sessionIndex != null ? c.sessionIndex : recordsOn(dateStr).length;
    if (sessionIndex <= 1) mult *= 1 + fx.firstSessionBonus;
    if (sessionIndex >= 2) mult *= 1 + fx.repeatXpBonus;
    if (sessionIndex >= 3) mult *= 1 + fx.thirdPlusBonus;
    mult *= 1 + Math.min(fx.cycleXpCap, fx.cycleXpPer * (c.cycles || 0));
  } else if (kind === "daily") {
    mult *= fx.dailyXpMult;
  }
  const distinctTags = new Set(recordsOn(dateStr).map((r) => r.tagId).filter(Boolean)).size;
  if (distinctTags >= 2) mult *= 1 + fx.tagDiversityBonus;
  const dow = parseDate(dateStr).getDay();
  if (dow === 0 || dow === 6) mult *= 1 + fx.weekendBonus;
  const hour = c.hour == null ? new Date().getHours() : c.hour;
  if (hour < 9 || hour >= 21) mult *= 1 + fx.dawnDuskBonus;
  // ゲームを崩壊させないため、連続ボーナス込みのXP倍率は×2.5で頭打ち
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
  document.getElementById("celebrationBody").innerHTML =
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
  document.getElementById("xpBarWrap").setAttribute("aria-valuenow", String(Math.round(info.inLevel)));
  document.getElementById("xpLabel").textContent =
    `${fmtXp(info.inLevel)} / ${XP_PER_LEVEL} XP`;
  const today = todayStr();
  const doneCount = dailyTasksFor(today).filter((t) => isTaskDone(today, t.id)).length;
  document.getElementById("dailyCount").textContent = `${doneCount}/${dailyTasksFor(today).length}`;
}



/* ---------- スキルツリーUI（壮大な回路基板） ---------- */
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
/* 直角に折れるトレース（配線）のパス */
function tracePath(x1, y1, x2, y2) {
  const mx = Math.round((x1 + x2) / 2);
  return { d: `M${x1} ${y1} H${mx} V${y2} H${x2}`, vias: [[mx, y1], [mx, y2]] };
}
function circuitDecor() {
  // 基板らしい装飾トレースとビア（決定的に生成）
  let seed = 1234567;
  const rand = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  let out = "";
  for (let i = 0; i < 46; i += 1) {
    const x = Math.round(rand() * CIRCUIT_W / 20) * 20;
    const y = Math.round(rand() * CIRCUIT_H / 20) * 20;
    const len = 60 + Math.round(rand() * 5) * 40;
    const horiz = rand() > 0.5;
    const x2 = horiz ? x + len : x;
    const y2 = horiz ? y : y + len;
    const bend = rand() > 0.5 ? 40 : -40;
    out += `<path class="circuit-decor" d="M${x} ${y} L${x2} ${y2} ${horiz ? `L${x2} ${y2 + bend}` : `L${x2 + bend} ${y2}`}"/>`
      + `<circle class="circuit-via decor" cx="${x}" cy="${y}" r="3"/>`;
  }
  return out;
}
function renderSkillTree() {
  const info = levelInfo(state.game.xp);
  const fx = skillEffects();
  const days = streakDays();
  // レベル・経験値バー・残りXP・所有SP
  document.getElementById("skillSummary").innerHTML =
    `<span class="level-pill">Lv.${info.level}</span>` +
    `<span class="skill-xp-wrap"><span class="xp-bar"><span class="xp-fill" style="width:${Math.round(info.progress * 100)}%"></span></span>` +
    `<span class="skill-xp-text">${fmtXp(info.inLevel)} / ${XP_PER_LEVEL} XP（次のレベルまで あと ${fmtXp(info.next - state.game.xp)} XP）</span></span>` +
    "";
  // 宇宙船の性能のみ、4値に統一して表示する
  const streakMult = streakMultiplier(days);
  const sessionBoostPct = Math.round((fx.repeatDistanceRate + Math.min(0.30, fx.cycleDistanceRate * 3)) * 100);
  const longFocusText = `${fx.longFocusIntervalMin.toFixed(1)}分ごと+${(fx.longFocusPerStageRate * 100).toFixed(1)}%・最大×${(1 + fx.longFocusPerStageRate * 20).toFixed(2)}`;
  const xpMult = Math.min(2.5, streakMult * fx.baseXpMult * fx.allXpMult);
  const perfItems = [
    ["基礎スピード", `×${fmtMult(fx.baseSpeed)}`],
    ["セッションブースト", `最大+${sessionBoostPct}%`],
    ["集中時間ブースト", longFocusText],
    ["経験値倍率", `×${xpMult.toFixed(2)}`],
  ];
  document.getElementById("skillStatus").innerHTML = perfItems.map(([k, v]) =>
    `<div class="skill-perf-item"><span class="skill-perf-key">${esc(k)}</span><span class="skill-perf-val">${esc(v)}</span></div>`).join("");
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
  const noticeText = state.game.skillRefundNotice
    ? "スキルツリーが回路型に刷新されました。旧ツリーで使ったSPは全額返還され、未振り分けの状態に戻っています（レベル・記録はそのままです）。"
    : state.game.skillNotice;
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

  /* git graph風レイアウト: 中央上部の起点(0)から左下・真下・右下へ3枝が分かれ、
     各枝がそのまま下へ伸びる。操作は上下スクロールのみ。 */
  const depthOf = {};
  const calcDepth = (skill) => {
    if (depthOf[skill.id]) return depthOf[skill.id];
    depthOf[skill.id] = skill.requires.length
      ? Math.max(...skill.requires.map((r) => calcDepth(SKILL_BY_ID[r.id]))) + 1 : 1;
    return depthOf[skill.id];
  };
  SKILLS.forEach(calcDepth);
  const fanX = [150, 450, 750];
  const fan = `<div class="git-fan-wrap"><svg class="git-fan" viewBox="0 0 900 92" preserveAspectRatio="none" aria-hidden="true">
    ${SKILL_BRANCHES.map((b, i) =>
      `<path class="git-fan-edge" style="--branch:${b.color}" d="M450 20 C450 58, ${fanX[i]} 40, ${fanX[i]} 92"/>`).join("")}
  </svg><span class="git-fan-core"><svg viewBox="0 0 24 24" aria-hidden="true">${SKILL_ICON_PATHS.core}</svg></span></div>`;
  const columns = SKILL_BRANCHES.map((branch) => {
    const list = SKILLS.filter((sk) => sk.branch === branch.id)
      .sort((a, b) => depthOf[a.id] - depthOf[b.id]
        || (a.slot[0] === "s" ? 0 : 1) - (b.slot[0] === "s" ? 0 : 1));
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
        ${skill.unique ? `<span class="skill-unique-badge">ユニーク</span>` : ""}</span>
        <span class="git-row-sub"><span class="git-row-status">${status}</span></span>
      </button>`;
    }).join("");
    return `<div class="git-column" style="--branch:${branch.color}">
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
function skillSpeedText(skill, rank) {
  if (skill.id === "base-speed") {
    const cur = (1 + 0.01 * rank).toFixed(2);
    return rank >= skill.maxRank ? `×${cur}` : `×${cur} → ×${(1 + 0.01 * (rank + 1)).toFixed(2)}`;
  }
  const factor = SPEED_FACTORS[skill.id];
  if (!factor) return "変化なし";
  const cur = Math.pow(factor, rank / skill.maxRank);
  if (rank >= skill.maxRank) return `このスキルで ×${cur.toFixed(2)}`;
  const next = Math.pow(factor, (rank + 1) / skill.maxRank);
  return `このスキルで ×${cur.toFixed(2)} → ×${next.toFixed(2)}`;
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
    : `Lv.${rank}/${skill.maxRank} → 次は Lv.${rank + 1}`;
  const prereqText = skill.requires.length
    ? skill.requires.map((req) => `${SKILL_BY_ID[req.id].name} Lv.${req.rank}`).join("＋")
    : "なし";
  document.getElementById("skillPopupBody").innerHTML = `
    <div class="skill-detail-head">
      <span class="skill-icon" style="color:${branch.color}">${skillIconSvg(skill.icon)}</span>
      <strong id="skillPopupTitle">${esc(skill.name)}</strong>
      ${skill.unique ? `<span class="skill-unique-badge">ユニーク</span>` : ""}
    </div>
    <p class="skill-detail-desc">${esc(skill.desc)}</p>
    <dl class="skill-popup-meta">
      <div><dt>現在の効果</dt><dd>${rank === 0 ? "未取得（効果なし）" : skill.unique ? "取得済み（上の効果が有効）" : `Lv.${rank} 分（最大効果の${Math.round(rank / skill.maxRank * 100)}%）`}</dd></div>
      <div><dt>次のレベル</dt><dd>${rank >= skill.maxRank ? "最大レベル" : skill.unique ? "取得すると上の効果が有効になる" : `Lv.${rank + 1} 分（最大効果の${Math.round((rank + 1) / skill.maxRank * 100)}%）`}</dd></div>
      <div><dt>基礎スピード</dt><dd>${skillSpeedText(skill, rank)}</dd></div>
    </dl>
    <dl class="skill-popup-meta">
      <div><dt>レベル</dt><dd>${levelText}</dd></div>
      <div><dt>前提</dt><dd>${esc(prereqText)}</dd></div>
    </dl>
    ${reason ? `<p class="skill-popup-reason">${esc(reason)}</p>` : ""}
    <button type="button" id="skillBuyBtn" class="btn ${canBuy ? "go" : "ghost"} skill-popup-buy" ${canBuy ? "" : "disabled"}>
      ${rank >= skill.maxRank ? "取得完了" : `Lv.${rank + 1} に強化`}
    </button>`;
  popup.classList.remove("hidden");
  const buyBtn = document.getElementById("skillBuyBtn");
  if (buyBtn && canBuy) buyBtn.addEventListener("click", () => buySkill(skill.id));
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
document.getElementById("skillRespecBtn").addEventListener("click", () => {
  if (spentSp() === 0) return;
  if (!confirm(`スキルを振り直しますか？使用した ${spentSp()} SP が全て戻ります（基礎スピードは×1.00に戻ります）。`)) return;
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
  if (typeof renderSysbar === "function") renderSysbar();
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

// 月間グラフ縦軸: 最大値（分）に合わせて、きりのいい目盛り間隔と上限を選ぶ。
// 例) 最大45分→0/15/30/45、最大180分→0/60/120/180、最大100分→0/25/50/75/100。
// データなし（0分）の月は 0〜60分 を既定スケールにする。
function niceMinuteScale(maxMin) {
  if (!(maxMin > 0)) return { top: 60, ticks: [0, 15, 30, 45, 60] };
  let best = null;
  for (let k = -1; k <= 4; k += 1) {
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
  const ticks = [];
  for (let i = 0; i <= best.intervals; i += 1) {
    ticks.push(Math.round(best.step * i * 100) / 100);
  }
  return { top: best.top, ticks };
}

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
  document.getElementById("dailyTitle").textContent = `今日のデイリー（${tasks.length}つ）`;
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


/* ---------- ターミナル: システムステータスバー ---------- */
function termNow() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function timerStateWord() {
  if (timer.running) return timer.phase === "focus" ? "ACTIVE/FOCUS" : "ACTIVE/BREAK";
  return timer.started ? "PAUSED" : "STANDBY";
}
function renderSysbar() {
  const clock = termNow();
  const sc = document.getElementById("sysClock");
  if (sc) sc.textContent = clock;
  const net = document.getElementById("sysNet");
  if (net) net.textContent = `NET: ${navigator.onLine ? "ONLINE" : "OFFLINE"}`;
  const st = document.getElementById("sysState");
  if (st) {
    const word = timerStateWord();
    if (st.textContent !== word) st.textContent = word;
    st.classList.toggle("active", timer.running);
  }
}
window.addEventListener("online", renderSysbar);
window.addEventListener("offline", renderSysbar);
setInterval(renderSysbar, 1000);
renderSysbar();

/* ---------- 初期化 ---------- */
function renderAll() {
  renderBgThemes();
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
