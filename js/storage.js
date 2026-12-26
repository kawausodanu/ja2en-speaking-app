export const STORAGE_KEY = "ja2en-speaking-app:v1";
export const STATE_VERSION = 2;

export const CARD_FIELDS = [
  "id", "category", "source", "source_date", "ja", "en", "alternative", "chunk", "note",
];
export const REQUIRED_CARD_FIELDS = ["id", "category", "ja", "en"];

export const CATEGORIES = [
  "職場・会議", "技術・研究", "日常・雑談", "住居・契約",
  "買い物・飲食", "交通・車", "家庭・サービス", "日本文化",
];

export const STATUS_LABELS = {
  NEW: "未学習",
  ACTIVE: "復習中",
  MASTERED: "卒業済み",
  KNOWN: "初回で習得",
};

export const SOURCE_LABELS = {
  actual_error: "実際の誤答",
  past_study: "学習表現ベース",
  new: "新規作成",
  starter_review: "復習用の初期例文",
  manual: "手動登録",
};

export function localDate(date = new Date()) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function isDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function addDays(date, days) {
  // 日付キーをUTCで加算し、夏時間が切り替わる日も暦どおりに進める。
  const result = new Date(`${date}T12:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

export function normalizeCard(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("カードの形式が正しくありません。");
  }

  const card = Object.fromEntries(CARD_FIELDS.map(field => {
    const value = input[field] ?? "";
    if (typeof value !== "string") throw new Error(`${field} は文字列で入力してください。`);
    return [field, value.trim()];
  }));
  for (const field of REQUIRED_CARD_FIELDS) {
    if (!card[field]) throw new Error(`${field} は必須です。`);
  }
  if (card.source_date && !isDate(card.source_date)) {
    throw new Error("学習日は YYYY-MM-DD 形式で入力してください。");
  }
  card.source ||= "manual";
  return card;
}

export function createProgress(card, today) {
  const needsReview = card.source === "actual_error" || card.source === "starter_review";
  return {
    cardId: card.id,
    status: needsReview ? "ACTIVE" : "NEW",
    successStreak: 0,
    failureCount: 0,
    lastReviewedDate: null,
    nextReviewDate: needsReview ? today : null,
  };
}

export function createState(cards, today) {
  return {
    version: STATE_VERSION,
    cards,
    progress: Object.fromEntries(cards.map(card => [card.id, createProgress(card, today)])),
    history: [],
    dailyNew: { date: null, ids: [] },
    extraRound: null,
  };
}

function validateProgress(progress, cardId) {
  const { status, successStreak, failureCount, lastReviewedDate, nextReviewDate } = progress ?? {};
  const active = status === "ACTIVE";
  const streakValid = active
    ? Number.isInteger(successStreak) && successStreak >= 0 && successStreak < 3
    : successStreak === (status === "MASTERED" ? 3 : 0);
  if (progress?.cardId !== cardId || !Object.hasOwn(STATUS_LABELS, status) ||
      !streakValid || !Number.isSafeInteger(failureCount) || failureCount < 0 ||
      (lastReviewedDate !== null && !isDate(lastReviewedDate)) ||
      (active ? !isDate(nextReviewDate) : nextReviewDate !== null)) {
    throw new Error(`カード「${cardId}」の学習状況が正しくありません。`);
  }
  return { cardId, status, successStreak, failureCount, lastReviewedDate, nextReviewDate };
}

function validIds(ids) {
  return Array.isArray(ids) && ids.every(id => typeof id === "string" && id) &&
    new Set(ids).size === ids.length;
}

function validRound(round) {
  return Number.isSafeInteger(round) && round > 0;
}

export function validateState(input) {
  if (![1, STATE_VERSION].includes(input?.version) || !Array.isArray(input.cards) ||
      !input.progress || typeof input.progress !== "object" || Array.isArray(input.progress) ||
      !Array.isArray(input.history)) {
    throw new Error("Instant English のバックアップファイルを使用してください。");
  }

  const cards = input.cards.map(normalizeCard);
  const ids = new Set(cards.map(card => card.id));
  if (ids.size !== cards.length || Object.keys(input.progress).length !== ids.size) {
    throw new Error("カードIDと学習状況が一致しません。");
  }
  const progress = Object.fromEntries(cards.map(({ id }) => [id, validateProgress(input.progress[id], id)]));
  const history = input.history.map(event => {
    if (!event || !ids.has(event.cardId) || !isDate(event.date) ||
        !["pass", "miss"].includes(event.outcome)) {
      throw new Error("バックアップ内の学習履歴が正しくありません。");
    }
    const { cardId, date, type, outcome, round } = event;
    if (round === undefined && ["new", "review", "retry"].includes(type)) {
      return { cardId, date, type, outcome };
    }
    if (input.version === STATE_VERSION && validRound(round) && ["new", "practice", "retry"].includes(type)) {
      return { cardId, date, type, outcome, round };
    }
    throw new Error("バックアップ内の学習履歴が正しくありません。");
  });

  const daily = input.dailyNew;
  if (!daily || (daily.date !== null && !isDate(daily.date)) ||
      !validIds(daily.ids) || (daily.date === null && daily.ids.length)) {
    throw new Error("バックアップ内の新規出題の記録が正しくありません。");
  }
  const extra = input.version === STATE_VERSION ? input.extraRound : null;
  if (extra !== null && (!isDate(extra?.date) || !validRound(extra.number) || !validIds(extra.ids) || !extra.ids.length)) {
    throw new Error("バックアップ内の追加学習の記録が正しくありません。");
  }
  return {
    version: STATE_VERSION,
    cards,
    progress,
    history,
    dailyNew: { date: daily.date, ids: daily.ids },
    extraRound: extra && { date: extra.date, number: extra.number, ids: extra.ids },
  };
}

export function readStoredState() {
  const raw = localStorage.getItem(STORAGE_KEY);
  return raw === null ? null : validateState(JSON.parse(raw));
}

function withStorageLock(callback) {
  return navigator.locks ? navigator.locks.request(STORAGE_KEY, callback) : Promise.resolve().then(callback);
}

export function updateStoredState(update) {
  return withStorageLock(() => {
    const previous = readStoredState();
    const next = update(previous);
    if (next !== previous) localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    return next;
  });
}

export function replaceStoredState(next) {
  return withStorageLock(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    return next;
  });
}
