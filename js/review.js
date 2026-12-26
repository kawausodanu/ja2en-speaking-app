import { addDays } from "./storage.js";

export const NEW_LIMIT = 5;
const EXTRA_LIMIT = 5;
const RETRY_GAP = 2;

function shownNewIds(state, today, attempts) {
  const reserved = state.dailyNew.date === today ? state.dailyNew.ids : [];
  return new Set([...reserved, ...attempts.filter(event => event.type === "new").map(event => event.cardId)]);
}

export function getStudyPlan(state, today) {
  const attempts = state.history.filter(event => event.date === today && event.round === undefined);
  const newIds = shownNewIds(state, today, attempts);

  const reviews = [];
  const reservedNew = [];
  const unseen = [];
  for (const card of state.cards) {
    const progress = state.progress[card.id];
    if (progress.status === "NEW") {
      const entry = { cardId: card.id, type: "new" };
      (newIds.has(card.id) ? reservedNew : unseen).push(entry);
    } else if (progress.status === "ACTIVE" && progress.nextReviewDate <= today &&
               (!progress.lastReviewedDate || progress.lastReviewedDate < today)) {
      reviews.push({ cardId: card.id, type: "review" });
    }
  }
  reviews.sort((left, right) => state.progress[left.cardId].nextReviewDate
    .localeCompare(state.progress[right.cardId].nextReviewDate));
  const fresh = [...reservedNew, ...unseen.slice(0, Math.max(0, NEW_LIMIT - newIds.size))];

  const retries = pendingRetries(attempts, event => state.progress[event.cardId]?.status === "ACTIVE");
  return {
    ...planAttempts(attempts, [...reviews, ...fresh], retries),
    reviews,
    fresh,
    retries,
  };
}

function pendingRetries(attempts, canRetry) {
  const alreadyRetried = new Set(attempts.filter(event => event.type === "retry").map(event => event.cardId));
  return attempts.flatMap((event, index) => {
    if (event.outcome !== "miss" || alreadyRetried.has(event.cardId) || !canRetry(event)) return [];
    const entry = { cardId: event.cardId, type: "retry", after: index + 1 + RETRY_GAP };
    if (event.type === "practice") entry.practiceOnly = true;
    return [entry];
  });
}

function planAttempts(attempts, pending, retries) {
  const readyRetry = retries.find(entry => entry.after <= attempts.length);
  return {
    next: readyRetry ?? pending[0] ?? retries[0] ?? null,
    attempts,
    total: attempts.length + pending.length + retries.length,
  };
}

export function reserveNextNew(state, today) {
  const plan = getStudyPlan(state, today);
  if (plan.next?.type !== "new") return state;
  const ids = shownNewIds(state, today, plan.attempts);
  if (ids.has(plan.next.cardId)) return state;
  ids.add(plan.next.cardId);
  return { ...state, dailyNew: { date: today, ids: [...ids] } };
}

export function getExtraPlan(state, today) {
  const round = state.extraRound;
  if (round?.date !== today) return { round: null, ...planAttempts([], [], []) };

  const attempts = state.history.filter(event => event.date === today && event.round === round.number);
  const answered = new Set(attempts.map(event => event.cardId));
  const pending = round.ids.flatMap(cardId => {
    if (answered.has(cardId) || !Object.hasOwn(state.progress, cardId)) return [];
    return [{ cardId, type: state.progress[cardId].status === "NEW" ? "new" : "practice" }];
  });
  const retries = pendingRetries(attempts, event => {
    return event.type === "practice" || state.progress[event.cardId]?.status === "ACTIVE";
  });
  return { round: round.number, ...planAttempts(attempts, pending, retries) };
}

export function startExtraRound(state, today) {
  if (!state.cards.length || getExtraPlan(state, today).next || getStudyPlan(state, today).next) return state;

  const lastAttempt = new Map();
  let latestRound = 0;
  state.history.forEach((event, index) => {
    lastAttempt.set(event.cardId, index);
    if (event.date === today && event.round) latestRound = Math.max(latestRound, event.round);
  });
  const fresh = [];
  const practiced = [];
  for (const { id } of state.cards) {
    (state.progress[id].status === "NEW" ? fresh : practiced).push(id);
  }
  practiced.sort((left, right) => (lastAttempt.get(left) ?? -1) - (lastAttempt.get(right) ?? -1));
  const ids = [...fresh, ...practiced].slice(0, EXTRA_LIMIT);
  return { ...state, extraRound: { date: today, number: latestRound + 1, ids } };
}

function rateProgress(previous, type, outcome, today) {
  const progress = { ...previous, lastReviewedDate: today };
  if (outcome === "miss") {
    return {
      ...progress,
      status: "ACTIVE",
      successStreak: 0,
      failureCount: previous.failureCount + 1,
      nextReviewDate: addDays(today, 1),
    };
  }
  if (type === "retry") return progress;
  if (type === "new") return { ...progress, status: "KNOWN" };

  const successStreak = progress.successStreak + 1;
  if (successStreak === 3) {
    return { ...progress, successStreak, status: "MASTERED", nextReviewDate: null };
  }
  return { ...progress, successStreak, nextReviewDate: addDays(today, successStreak === 1 ? 3 : 7) };
}

export function recordAnswer(state, expected, outcome, today, round = null) {
  const plan = round === null ? getStudyPlan(state, today) : getExtraPlan(state, today);
  if (round !== null && plan.round !== round) return state;
  const { next } = plan;
  if (!next || next.cardId !== expected.cardId || next.type !== expected.type ||
      !["pass", "miss"].includes(outcome)) return state;

  const { cardId, type } = next;
  const event = { cardId, date: today, type, outcome };
  if (round !== null) event.round = round;
  const progress = type === "practice" || next.practiceOnly
    ? state.progress
    : { ...state.progress, [cardId]: rateProgress(state.progress[cardId], type, outcome, today) };
  return {
    ...state,
    progress,
    history: [...state.history, event],
  };
}

export function returnToReview(state, cardId, today) {
  const previous = state.progress[cardId];
  if (!["MASTERED", "KNOWN"].includes(previous?.status)) return state;

  return {
    ...state,
    progress: {
      ...state.progress,
      [cardId]: {
        ...previous,
        status: "ACTIVE",
        successStreak: 0,
        nextReviewDate: previous.lastReviewedDate >= today ? addDays(previous.lastReviewedDate, 1) : today,
      },
    },
  };
}
