import { addDays } from "./storage.js";

export function monthStart(date, offset = 0) {
  const first = new Date(`${date.slice(0, 7)}-01T12:00:00Z`);
  first.setUTCMonth(first.getUTCMonth() + offset);
  return first.toISOString().slice(0, 10);
}

export function getStudyCalendar(history, selectedDate) {
  const first = monthStart(selectedDate);
  const month = first.slice(0, 7);
  const weekday = new Date(`${first}T12:00:00Z`).getUTCDay();
  const days = Number(addDays(monthStart(first, 1), -1).slice(-2));
  const weeks = Array.from({ length: Math.ceil((weekday + days) / 7) }, (_, row) => {
    return Array.from({ length: 7 }, (_, column) => {
      const day = row * 7 + column - weekday + 1;
      return day >= 1 && day <= days ? `${month}-${String(day).padStart(2, "0")}` : null;
    });
  });
  const activity = new Map();
  for (const { date, cardId, outcome } of history) {
    if (date.slice(0, 7) !== month) continue;
    if (!activity.has(date)) activity.set(date, { cards: new Set(), pass: 0, miss: 0 });
    const day = activity.get(date);
    day.cards.add(cardId);
    day[outcome] += 1;
  }
  return { weeks, activity };
}
