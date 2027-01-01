import {
  addDays, CARD_FIELDS, CATEGORIES, createState, localDate, normalizeCard, readStoredState,
  replaceStoredState, SOURCE_LABELS, STATUS_LABELS, STORAGE_KEY, updateStoredState,
} from "./storage.js";
import { getExtraPlan, getStudyPlan, NEW_LIMIT, recordAnswer, reserveNextNew, returnToReview, startExtraRound } from "./review.js";
import { downloadBackup, mergeCards, parseBackup, parseCardCsv } from "./import-export.js";
import { getStudyCalendar, monthStart } from "./calendar.js";
import { bindReadAloud, stopReadAloud, updateSpeechField } from "./speech.js";

const $ = selector => document.querySelector(selector);
const views = ["study", "cards", "settings"];
const dateFormat = new Intl.DateTimeFormat("ja-JP", { month: "long", day: "numeric", weekday: "short", timeZone: "UTC" });
const shortDateFormat = new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", timeZone: "UTC" });
const monthFormat = new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "long", timeZone: "UTC" });
const categoryStyles = [
  ["work", "mint"], ["technical", "blue"], ["talk", "purple"], ["home", "amber"],
  ["shopping", "rose"], ["car", "blue"], ["service", "mint"], ["culture", "purple"],
];
const PAGE_SIZE = 40;

let state = null;
let activeView = "study";
let today = localDate();
let calendarDay = today;
let studyMode = "dashboard";
let studyRound = null;
let shownEntry = null;
let shownCard = null;
let answerVisible = false;
let studyBusy = false;
let editorOriginal = null;
let listLimit = PAGE_SIZE;
let toastTimer;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name) {
  const node = element("span", `icon icon-${name}`);
  node.setAttribute("aria-hidden", "true");
  return node;
}

function updateText(id, text) {
  $(`#${id}`).textContent = text;
}

function formatDate(key, formatter = dateFormat) {
  return formatter.format(new Date(`${key}T12:00:00Z`));
}

function categories() {
  return [...new Set(CATEGORIES.concat(state.cards.map(card => card.category)))];
}

function fillSelect(select, choices, selected = "") {
  select.replaceChildren(...choices.map(([value, label]) => new Option(label, value)));
  if (choices.some(([value]) => value === selected)) select.value = selected;
}

function focusSection(selector) {
  $(selector)?.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function feedback(id, text, error = false) {
  const target = $(`#${id}`);
  target.textContent = text;
  target.classList.toggle("error", error);
  target.hidden = !text;
}

function toast(text, error = false) {
  clearTimeout(toastTimer);
  feedback("toast", text, error);
  toastTimer = setTimeout(() => { $("#toast").hidden = true; }, 4800);
}

function errorMessage(error) {
  if (error?.name === "QuotaExceededError") return "端末の保存容量が不足しています。";
  if (error?.name === "SecurityError") return "このブラウザでは端末への保存を利用できません。";
  return error?.message || "処理を完了できませんでした。";
}

async function persist(action) {
  state = await updateStoredState(previous => {
    if (!previous) throw new Error("学習データが見つかりません。アプリを再読み込みしてください。");
    return action(previous);
  });
  return state;
}

function summarizeCards() {
  const totals = { NEW: 0, ACTIVE: 0, MASTERED: 0, KNOWN: 0 };
  const groups = new Map(categories().map(category => [category, { total: 0, learned: 0 }]));
  let nextReview = null;

  for (const card of state.cards) {
    const { status, nextReviewDate } = state.progress[card.id];
    const group = groups.get(card.category);
    totals[status] += 1;
    group.total += 1;
    if (status === "KNOWN" || status === "MASTERED") group.learned += 1;
    if (nextReviewDate > today && (!nextReview || nextReviewDate < nextReview)) nextReview = nextReviewDate;
  }
  return { totals, groups, nextReview };
}

function nextStudyText({ totals, nextReview }) {
  if (nextReview) return `次回の復習は ${formatDate(nextReview)} です。`;
  if (totals.NEW) return "次の通常学習は明日です。";
  return "カード一覧から新しい表現を追加できます。";
}

function renderCalendar(focusDay = false) {
  const { weeks, activity } = getStudyCalendar(state.history, calendarDay);
  const rows = weeks.map(week => {
    const row = element("tr");
    for (const date of week) {
      const cell = element("td");
      if (date) {
        const learned = activity.get(date);
        const selected = date === calendarDay;
        const day = element("button", learned ? "calendar-day learned" : "calendar-day", Number(date.slice(-2)));
        day.type = "button";
        day.dataset.date = date;
        day.tabIndex = selected ? 0 : -1;
        day.setAttribute("aria-pressed", String(selected));
        if (date === today) day.setAttribute("aria-current", "date");
        day.setAttribute("aria-label", `${formatDate(date)}${learned ? `、${learned.cards.size} 問を学習` : ""}`);
        cell.append(day);
      }
      row.append(cell);
    }
    return row;
  });
  const days = $("#calendar-days");
  days.replaceChildren(...rows);
  const month = formatDate(calendarDay, monthFormat);
  if ($("#calendar-month").textContent !== month) updateText("calendar-month", month);
  updateText("calendar-month-count", `${activity.size} 日学習`);
  const date = $("#calendar-date");
  date.dateTime = calendarDay;
  date.textContent = formatDate(calendarDay);
  const summary = activity.get(calendarDay);
  updateText("calendar-summary", summary
    ? `${summary.cards.size} 問を学習 · 出た ${summary.pass} 回 · まだ ${summary.miss} 回`
    : "学習記録はありません。");
  if (focusDay) days.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
}

function stepCalendarMonth(offset) {
  const date = monthStart(calendarDay, offset);
  calendarDay = date === monthStart(today) ? today : date;
  renderCalendar();
}

function renderCategories(groups) {
  const items = [];
  for (const [name, { total, learned }] of groups) {
    const [symbol, tone] = categoryStyles[CATEGORIES.indexOf(name)] ?? ["cards", "mint"];
    const badge = element("span", `metric-icon category-icon tone-${tone}`);
    badge.append(icon(symbol));

    const detail = element("div");
    const progress = element("progress");
    progress.max = total || 1;
    progress.value = learned;
    progress.setAttribute("aria-label", `${name}の習得済みカード`);
    detail.append(element("p", "category-name", name), progress);
    const row = element("div", "category-row");
    row.append(badge, detail, element("span", "category-fraction", `${learned} / ${total}`));
    items.push(row);
  }
  $("#category-list").replaceChildren(...items);
}

function renderDashboard(plan) {
  const stats = summarizeCards();
  const remaining = plan.total - plan.attempts.length;
  const extra = getExtraPlan(state, today);
  const extraAvailable = Boolean(state.cards.length && (!plan.next || extra.next));
  const date = $("#today-date");
  date.dateTime = today;
  date.textContent = formatDate(today);
  updateText("due-count", plan.reviews.length + plan.retries.length);
  updateText("active-count", `復習中 ${stats.totals.ACTIVE} 問`);
  updateText("new-count", plan.fresh.length);
  updateText("new-limit", `通常は1日 ${NEW_LIMIT} 問まで`);
  updateText("mastered-count", stats.totals.MASTERED);
  updateText("known-count", `初回で習得 ${stats.totals.KNOWN} 問`);
  renderCategories(stats.groups);
  renderCalendar();

  $("#extra-study").hidden = !extraAvailable;
  $("#extra-study").classList.toggle("hero-button-quiet", Boolean(plan.next));
  $("#start-study").classList.toggle("hero-button-quiet", extraAvailable && !plan.next);
  updateText("extra-label", extra.next ? "追加学習を再開" : "追加で学習する");

  const title = $("#hero-title");
  if (remaining) {
    const prefix = plan.attempts.length ? "今日の残りは" : "今日の練習は";
    title.replaceChildren(`${prefix} `, element("span", "hero-number", remaining), " 問");
    updateText("hero-detail", plan.reviews.length && plan.fresh.length
      ? "復習から始めて、新しい表現へ。"
      : "一問ずつ、声に出してみましょう。");
    updateText("start-label", plan.attempts.length ? "学習を再開" : "本日の学習を開始");
  } else {
    title.textContent = plan.attempts.length ? "今日の学習は完了" : "通常の出題はありません";
    updateText("hero-detail", nextStudyText(stats));
    updateText("start-label", plan.attempts.length ? "本日の結果を見る" : "カードを確認");
  }
  updateText("hero-kicker", remaining > 0 && remaining <= 10 ? "約1〜3分のスピーキング" : "本日のスピーキング");
}

function fillOptionalText(id, value) {
  const target = $(`#${id}`);
  target.textContent = value;
  target.hidden = !value;
}

function displayAnswer(open) {
  const draft = $("#answer-draft");
  const hasDraft = Boolean(draft.value.trim());
  answerVisible = open;
  document.body.toggleAttribute("data-answer-visible", open);
  $("#reveal-area").hidden = open && !hasDraft;
  $("#reveal-answer").hidden = open;
  $("#answer-draft-optional").hidden = open;
  $("#answer").hidden = !open;
  $("#grade").hidden = !open;
  draft.readOnly = open;
  draft.style.height = "";
  if (open && hasDraft) {
    draft.style.height = "0px";
    draft.style.height = `${draft.scrollHeight + draft.offsetHeight - draft.clientHeight}px`;
    draft.scrollTop = 0;
  }
}

function updateRevealLabel() {
  const hasDraft = Boolean($("#answer-draft").value.trim());
  updateText("reveal-label", hasDraft ? "回答を確定して答えを見る" : "答えを見る");
}

function renderPractice(plan) {
  const { type, cardId } = plan.next;
  const card = state.cards.find(item => item.id === cardId);
  shownEntry = plan.next;
  shownCard = card;
  const typeLabels = { new: "新規", review: "復習", retry: "再挑戦" };
  const tags = [element("span", "tag", card.category)];
  if (typeLabels[type]) tags.push(element("span", type === "new" ? "tag tag-new" : "tag tag-active", typeLabels[type]));
  if (plan.round) tags.push(element("span", "tag tag-known", "追加学習"));
  $("#practice-tags").replaceChildren(...tags);
  updateText("practice-count", `${plan.attempts.length + 1} / ${plan.total}`);
  const progress = $("#practice-progress");
  progress.max = plan.total;
  progress.value = plan.attempts.length;
  updateText("prompt", card.ja);
  updateText("model-answer", card.en);
  updateText("alternative", card.alternative);
  updateText("chunk", card.chunk);
  fillOptionalText("note", card.note);
  $("#alternative-block").hidden = !card.alternative;
  $("#chunk-block").hidden = !card.chunk;
  $("#reference-block").hidden = !card.chunk && !card.note;
  $("#answer-draft").value = "";
  updateRevealLabel();
  displayAnswer(false);
}

function renderResult(plan) {
  updateText("result-title", plan.round ? "追加学習は完了" : "本日の学習は完了");
  const { attempts } = plan;
  const pass = attempts.filter(event => event.outcome === "pass").length;
  const retry = attempts.filter(event => event.type === "retry").length;
  updateText("result-reviewed", new Set(attempts.map(event => event.cardId)).size);
  updateText("result-pass", pass);
  updateText("result-miss", attempts.length - pass);
  updateText("result-detail", retry ? `再挑戦 ${retry} 回を含む学習結果です。` : "学習カレンダーに記録しました。");
  updateText("result-next", nextStudyText(summarizeCards()));
  const extra = getExtraPlan(state, today);
  $("#result-extra-study").hidden = !state.cards.length || (!extra.next && Boolean(getStudyPlan(state, today).next));
  updateText("result-extra-label", extra.next ? "追加学習を再開" : "追加で学習する");
}

function showStudyMode(mode, focus = false, plan = getStudyPlan(state, today)) {
  stopReadAloud();
  studyMode = mode;
  studyRound = mode === "dashboard" ? null : plan.round ?? null;
  document.body.dataset.studyMode = mode;
  for (const section of ["dashboard", "practice", "result"]) $(`#${section}`).hidden = section !== mode;
  if (mode === "practice") renderPractice(plan);
  if (mode === "result") renderResult(plan);
  if (mode === "dashboard") renderDashboard(plan);
  if (focus) focusSection(`#${mode} h1`);
}

function sameCard(left, right) {
  return Boolean(left && right && CARD_FIELDS.every(field => left[field] === right[field]));
}

function setStudyBusy(busy) {
  studyBusy = busy;
  for (const id of ["start-study", "extra-study", "result-extra-study", "grade-pass", "grade-miss"]) {
    $(`#${id}`).disabled = busy;
  }
}

async function advanceStudy(outcome = null, startExtra = false) {
  if (studyBusy || (outcome && (studyMode !== "practice" || !answerVisible)) || refreshDate()) return;
  const previousMode = studyMode;
  const expectedEntry = shownEntry;
  const expectedCard = shownCard;
  const round = outcome ? studyRound : null;
  const date = today;
  let recorded = !outcome;
  setStudyBusy(true);
  try {
    await persist(previous => {
      if (startExtra) return startExtraRound(previous, date);
      let updated = previous;
      if (outcome && sameCard(expectedCard, previous.cards.find(card => card.id === expectedEntry.cardId))) {
        updated = recordAnswer(previous, expectedEntry, outcome, date, round);
        recorded = updated !== previous;
      }
      return round === null ? reserveNextNew(updated, date) : updated;
    });
    if (refreshDate()) return;
    if (activeView !== "study" || previousMode !== studyMode) {
      renderView();
      return;
    }
    const plan = startExtra || round !== null ? getExtraPlan(state, today) : getStudyPlan(state, today);
    if (!plan.total || (startExtra && !plan.next) || (round !== null && plan.round !== round)) {
      showStudyMode("dashboard", true);
    } else {
      showStudyMode(plan.next ? "practice" : "result", true, plan);
    }
    if (!recorded) toast("カードまたは学習状況が更新されたため、出題を更新しました。");
  } catch (error) {
    toast(errorMessage(error), true);
  } finally {
    setStudyBusy(false);
  }
}

function refreshDate() {
  const date = localDate();
  if (date === today) return false;
  if (calendarDay === today) calendarDay = date;
  today = date;
  studyMode = "dashboard";
  if (state) {
    renderView();
    if (activeView === "study") toast("日付が変わったため、今日の出題を更新しました。");
  }
  return true;
}

function searchKey(text) {
  return text.normalize("NFKC").toLocaleLowerCase("en-US").replace(/[’‘]/g, "'");
}

function cardAction(label, action, id, style) {
  const button = element("button", `button ${style}`, label);
  button.type = "button";
  button.dataset.action = action;
  button.dataset.cardId = id;
  return button;
}

function renderCardRow(card) {
  const progress = state.progress[card.id];
  const { status, successStreak, nextReviewDate } = progress;
  const row = element("li", "card-row");
  row.dataset.speechGroup = "";
  const content = element("div", "card-row-content");
  const labels = element("div", "card-tags");
  labels.append(
    element("span", "tag", card.category),
    element("span", `tag tag-${status.toLowerCase()}`, STATUS_LABELS[status]),
  );
  const english = element("p", "card-row-answer", card.en);
  english.lang = "en";
  english.dataset.speechText = "";
  content.append(labels, element("h2", "", card.ja), english);
  if (nextReviewDate) {
    const dueText = nextReviewDate <= today ? "本日の復習対象" : `次回 ${formatDate(nextReviewDate, shortDateFormat)}`;
    content.append(element("p", "card-row-meta", `${dueText} · 連続成功 ${successStreak} / 3`));
  }
  const actions = element("div", "card-row-actions");
  const readAloud = element("button", "icon-button speech-button");
  readAloud.type = "button";
  readAloud.dataset.readAloud = "";
  readAloud.title = "英文の読み上げ";
  readAloud.setAttribute("aria-label", readAloud.title);
  readAloud.setAttribute("aria-pressed", "false");
  readAloud.append(icon("speaker"));
  actions.append(readAloud);
  if (status === "MASTERED" || status === "KNOWN") {
    actions.append(cardAction("復習に戻す", "review", card.id, "text-button"));
  }
  actions.append(cardAction("編集", "edit", card.id, "secondary"));
  row.append(content, actions);
  return row;
}

function renderCardList() {
  stopReadAloud();
  const terms = searchKey($("#search").value).trim().split(/\s+/).filter(Boolean);
  const category = $("#category-filter").value;
  const status = $("#status-filter").value;
  const matches = state.cards.filter(card => {
    if (category && card.category !== category) return false;
    if (status && state.progress[card.id].status !== status) return false;
    if (!terms.length) return true;
    const content = searchKey([card.id, card.ja, card.en, card.alternative, card.chunk, card.note].join(" "));
    return terms.every(term => content.includes(term));
  });
  const page = matches.slice(0, listLimit);
  $("#card-list").replaceChildren(...page.map(renderCardRow));
  updateText("list-count", matches.length > page.length ? `${matches.length} 件中 ${page.length} 件を表示` : `${matches.length} 件`);
  $("#show-more").hidden = page.length === matches.length;
  $("#empty-list").hidden = Boolean(matches.length);
  if (!matches.length) {
    updateText("empty-list-title", state.cards.length ? "一致するカードがありません" : "カードがまだありません");
    updateText("empty-list-detail", state.cards.length ? "検索語や絞り込みを変更してください。" : "「カードを追加」から最初のカードを登録できます。");
  }
}

function renderCards() {
  const categoryFilter = $("#category-filter");
  const statusFilter = $("#status-filter");
  fillSelect(categoryFilter, [["", "すべてのカテゴリ"], ...categories().map(name => [name, name])], categoryFilter.value);
  fillSelect(statusFilter, [["", "すべての状態"], ...Object.entries(STATUS_LABELS)], statusFilter.value);
  renderCardList();
}

function renderView(focus = false) {
  if (!state) return;
  document.body.dataset.view = activeView;
  $("#boot").hidden = true;
  $("#device-status").hidden = false;
  for (const view of views) {
    $(`#${view}-view`).hidden = view !== activeView;
    const link = $(`.main-nav [data-view="${view}"]`);
    if (view === activeView) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (activeView === "study") {
    const inExtra = studyMode !== "dashboard" && studyRound !== null;
    const plan = inExtra ? getExtraPlan(state, today) : getStudyPlan(state, today);
    if ((inExtra && plan.round !== studyRound) ||
        (studyMode === "practice" && !plan.next) || (studyMode === "result" && plan.next)) {
      showStudyMode("dashboard", focus);
    } else {
      showStudyMode(studyMode, focus, plan);
    }
  }
  if (activeView === "cards") renderCards();
  if (focus && activeView !== "study") focusSection(`#${activeView}-view h1`);
}

function readRoute(focus = false) {
  stopReadAloud();
  const route = window.location.hash.slice(1);
  activeView = views.includes(route) ? route : "study";
  studyMode = "dashboard";
  renderView(focus);
}

function resetFilters() {
  listLimit = PAGE_SIZE;
  renderCardList();
}

function openEditor(card = null) {
  stopReadAloud();
  editorOriginal = card;
  const form = $("#editor-form");
  form.reset();
  const fields = form.elements;
  fillSelect(fields.category, categories().map(name => [name, name]), card?.category);
  const sources = Object.entries(SOURCE_LABELS);
  if (card && !Object.hasOwn(SOURCE_LABELS, card.source)) sources.push([card.source, card.source]);
  fillSelect(fields.source, sources, card?.source ?? "manual");
  if (card) {
    for (const field of ["ja", "en", "alternative", "chunk", "note", "source_date"]) fields[field].value = card[field];
  }
  form.querySelectorAll("[data-speech-text]").forEach(updateSpeechField);
  $("#editor-source").open = false;
  $("#editor-id").hidden = !card;
  updateText("editor-id", card ? `カードID ${card.id}` : "");
  updateText("editor-title", card ? "カードを編集" : "カードを追加");
  $("#delete-card").hidden = !card;
  feedback("editor-feedback", "");
  $("#editor").showModal();
  fields.ja.focus();
}

function checkEditorCard(previous, original) {
  if (original && !sameCard(original, previous.cards.find(card => card.id === original.id))) {
    throw new Error("カードが別の画面で変更されました。閉じて開き直してください。");
  }
}

function busyEditor(busy) {
  for (const id of ["save-card", "delete-card", "close-editor", "cancel-editor"]) $(`#${id}`).disabled = busy;
}

async function submitEditor(event) {
  event.preventDefault();
  const original = editorOriginal;
  const formData = Object.fromEntries(new FormData(event.currentTarget));
  const id = original?.id ?? `card-${crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
  busyEditor(true);
  try {
    const card = normalizeCard({ ...formData, id });
    await persist(previous => {
      checkEditorCard(previous, original);
      return mergeCards(previous, [card], localDate(), Boolean(original)).state;
    });
    $("#editor").close();
    renderView();
    toast(original ? "カードを更新しました。" : "カードを追加しました。");
  } catch (error) {
    feedback("editor-feedback", errorMessage(error), true);
  } finally {
    busyEditor(false);
  }
}

async function deleteEditorCard() {
  const original = editorOriginal;
  if (!original || !confirm("このカードと学習履歴を削除しますか？")) return;
  busyEditor(true);
  try {
    await persist(previous => {
      checkEditorCard(previous, original);
      const progress = { ...previous.progress };
      delete progress[original.id];
      return {
        ...previous,
        cards: previous.cards.filter(card => card.id !== original.id),
        progress,
        history: previous.history.filter(event => event.cardId !== original.id),
      };
    });
    $("#editor").close();
    renderView();
    toast("カードを削除しました。");
  } catch (error) {
    feedback("editor-feedback", errorMessage(error), true);
  } finally {
    busyEditor(false);
  }
}

async function useCardAction(event) {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const card = state.cards.find(item => item.id === button.dataset.cardId);
  if (!card) return;
  if (button.dataset.action === "edit") {
    openEditor(card);
    return;
  }
  button.disabled = true;
  try {
    await persist(previous => returnToReview(previous, card.id, localDate()));
    renderView();
    const progress = state.progress[card.id];
    if (progress?.status === "ACTIVE") toast(`復習に戻しました。次回は ${formatDate(progress.nextReviewDate)} です。`);
  } catch (error) {
    toast(errorMessage(error), true);
  } finally {
    button.disabled = false;
  }
}

async function readCsvFile(event) {
  const [file] = event.target.files;
  if (!file) return;
  event.target.value = "";
  try {
    $("#csv-text").value = await file.text();
    feedback("csv-feedback", `「${file.name}」を読み込みました。`);
  } catch (error) {
    feedback("csv-feedback", errorMessage(error), true);
  }
}

async function importCsv(event) {
  event.preventDefault();
  $("#import-csv").disabled = true;
  try {
    const incoming = parseCardCsv($("#csv-text").value);
    const overwrite = $("#csv-update").checked;
    let result;
    await persist(previous => {
      result = mergeCards(previous, incoming, localDate(), overwrite);
      return result.state;
    });
    $("#csv-text").value = "";
    feedback("csv-feedback", `追加 ${result.added} 件、更新 ${result.updated} 件、重複スキップ ${result.skipped} 件。`);
  } catch (error) {
    feedback("csv-feedback", errorMessage(error), true);
  } finally {
    $("#import-csv").disabled = false;
  }
}

async function restoreBackup(event) {
  const [file] = event.target.files;
  if (!file) return;
  event.target.value = "";
  try {
    const restored = parseBackup(await file.text());
    if (!confirm(`カード ${restored.cards.length} 件と学習履歴 ${restored.history.length} 件を復元します。この端末のデータを置き換えますか？`)) return;
    state = await replaceStoredState(restored);
    studyMode = "dashboard";
    renderView();
    feedback("backup-feedback", `${restored.cards.length} 件のカードと学習履歴を復元しました。`);
    if (activeView !== "settings") toast("バックアップを復元しました。");
  } catch (error) {
    if (state) feedback("backup-feedback", errorMessage(error), true);
    else updateText("boot-detail", errorMessage(error));
  }
}

function showBootError(error) {
  stopReadAloud();
  state = null;
  delete document.body.dataset.view;
  for (const view of views) $(`#${view}-view`).hidden = true;
  $("#device-status").hidden = true;
  $("#boot").hidden = false;
  updateText("boot-title", "学習データを読み込めませんでした");
  updateText("boot-detail", errorMessage(error));
  $("#reload-app").hidden = false;
  $("#boot-restore").hidden = false;
}

async function initialize() {
  try {
    state = readStoredState();
    if (!state) {
      const response = await fetch(new URL("../data/cards.csv", import.meta.url)).catch(() => null);
      if (!response?.ok) throw new Error("初期カードを読み込めませんでした。接続を確認してください。");
      const seed = parseCardCsv(await response.text());
      state = await updateStoredState(previous => previous ?? createState(seed, localDate()));
    }
    today = localDate();
    calendarDay = today;
    readRoute();
  } catch (error) {
    showBootError(error);
  }
}

function bindApp() {
  bindReadAloud((message, button) => {
    if (button.closest("#editor")) {
      feedback("editor-feedback", message, true);
      $("#editor-feedback").scrollIntoView({ block: "nearest" });
    } else {
      toast(message, true);
    }
  });
  $(".skip-link").addEventListener("click", event => {
    event.preventDefault();
    $("#main").focus();
  });
  window.addEventListener("hashchange", () => readRoute(true));
  window.addEventListener("storage", event => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    try {
      state = readStoredState();
      if (!state) throw new Error("この端末の保存データが見つかりません。");
      if (!studyBusy && activeView === "study" && studyMode === "practice") {
        studyMode = "dashboard";
        toast("学習データが更新されました。学習を再開してください。");
      }
      renderView();
    } catch (error) {
      showBootError(error);
    }
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshDate(); });
  window.setInterval(refreshDate, 30000);

  $("#start-study").addEventListener("click", () => {
    if (refreshDate()) return;
    const plan = getStudyPlan(state, today);
    if (plan.next) advanceStudy();
    else if (plan.attempts.length) showStudyMode("result", true, plan);
    else window.location.hash = "cards";
  });
  for (const id of ["extra-study", "result-extra-study"]) {
    $(`#${id}`).addEventListener("click", () => advanceStudy(null, true));
  }
  $("#jump-calendar").addEventListener("click", () => {
    calendarDay = today;
    renderCalendar();
    $("#calendar-heading").focus({ preventScroll: true });
    $("#study-calendar").scrollIntoView({ block: "start" });
  });
  $("#calendar-previous").addEventListener("click", () => stepCalendarMonth(-1));
  $("#calendar-next").addEventListener("click", () => stepCalendarMonth(1));
  $("#calendar-days").addEventListener("click", event => {
    const day = event.target.closest("button[data-date]");
    if (!day) return;
    calendarDay = day.dataset.date;
    renderCalendar(true);
  });
  $("#calendar-days").addEventListener("keydown", event => {
    const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    const offset = offsets[event.key];
    if (!offset) return;
    event.preventDefault();
    calendarDay = addDays(calendarDay, offset);
    renderCalendar(true);
  });
  for (const id of ["pause-study", "finish-study"]) {
    $(`#${id}`).addEventListener("click", () => {
      if (!refreshDate()) showStudyMode("dashboard", true);
    });
  }
  $("#answer-draft").addEventListener("input", updateRevealLabel);
  $("#reveal-answer").addEventListener("click", () => {
    if (refreshDate()) return;
    displayAnswer(true);
    $("#model-answer").focus({ preventScroll: true });
  });
  $("#grade-miss").addEventListener("click", () => advanceStudy("miss"));
  $("#grade-pass").addEventListener("click", () => advanceStudy("pass"));

  $("#search").addEventListener("input", resetFilters);
  $("#category-filter").addEventListener("change", resetFilters);
  $("#status-filter").addEventListener("change", resetFilters);
  $("#show-more").addEventListener("click", () => {
    listLimit += PAGE_SIZE;
    renderCardList();
  });
  $("#card-list").addEventListener("click", useCardAction);
  $("#add-card").addEventListener("click", () => openEditor());
  $("#editor").addEventListener("close", stopReadAloud);
  $("#editor-form").addEventListener("input", event => updateSpeechField(event.target));
  $("#editor-form").addEventListener("submit", submitEditor);
  $("#delete-card").addEventListener("click", deleteEditorCard);
  for (const id of ["close-editor", "cancel-editor"]) $(`#${id}`).addEventListener("click", () => $("#editor").close());

  $("#csv-file").addEventListener("change", readCsvFile);
  $("#csv-form").addEventListener("submit", importCsv);
  $("#export-backup").addEventListener("click", () => {
    try {
      downloadBackup(readStoredState() ?? state, localDate());
      feedback("backup-feedback", "バックアップを書き出しました。");
    } catch (error) {
      feedback("backup-feedback", errorMessage(error), true);
    }
  });
  $("#restore-file").addEventListener("change", restoreBackup);
  $("#boot-restore").addEventListener("click", () => $("#restore-file").click());
  $("#reload-app").addEventListener("click", () => window.location.reload());

  initialize();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(error => console.warn("Service Worker registration failed.", error));
  }
}

if ($("#answer-draft-optional")) {
  bindApp();
} else {
  // 更新中に旧版のHTMLが先に表示された場合は、現在の画面を読み直す。
  const url = new URL(window.location.href);
  const revision = "5";
  if (url.searchParams.get("app-refresh") === revision) {
    showBootError(new Error("新しい画面を読み込めませんでした。もう一度読み込んでください。"));
    $("#boot-restore").hidden = true;
    $("#reload-app").addEventListener("click", () => window.location.reload());
  } else {
    url.searchParams.set("app-refresh", revision);
    window.location.replace(url.href);
  }
}
