import { addDays } from "./storage.js";

export const NEW_LIMIT = 5;
const RETRY_GAP = 2;

function shownNewIds(state, today, attempts) {
  const reserved = state.dailyNew.date === today ? state.dailyNew.ids : [];
  return new Set([...reserved, ...attempts.filter(event => event.type === "new").map(event => event.cardId)]);
}

export function getStudyPlan(state, today) {
  const attempts = state.history.filter(event => event.date === today);
  const newIds = shownNewIds(state, today, attempts);
  const alreadyRetried = new Set(attempts.filter(event => event.type === "retry").map(event => event.cardId));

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

  const retries = [];
  attempts.forEach((event, index) => {
    if (event.outcome === "miss" && !alreadyRetried.has(event.cardId) &&
        state.progress[event.cardId]?.status === "ACTIVE") {
      retries.push({ cardId: event.cardId, type: "retry", after: index + 1 + RETRY_GAP });
    }
  });

  const readyRetry = retries.find(entry => entry.after <= attempts.length);
  return {
    next: readyRetry ?? reviews[0] ?? fresh[0] ?? retries[0] ?? null,
    reviews,
    fresh,
    retries,
    attempts,
    total: attempts.length + reviews.length + fresh.length + retries.length,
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

export function recordAnswer(state, expected, outcome, today) {
  const next = getStudyPlan(state, today).next;
  if (!next || next.cardId !== expected.cardId || next.type !== expected.type ||
      !["pass", "miss"].includes(outcome)) return state;

  const { cardId, type } = next;
  return {
    ...state,
    progress: {
      ...state.progress,
      [cardId]: rateProgress(state.progress[cardId], type, outcome, today),
    },
    history: [...state.history, { cardId, date: today, type, outcome }],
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
