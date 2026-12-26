import { createProgress, normalizeCard, REQUIRED_CARD_FIELDS, validateState } from "./storage.js";

function readCsvRows(text) {
  const input = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const rows = [];
  let values = [];
  let field = "";
  let line = 1;
  let firstLine = line;
  let inQuotes = false;
  let afterQuote = false;

  function addRow() {
    values.push(field);
    if (values.some(value => value.trim())) rows.push({ values, line: firstLine });
    field = "";
    values = [];
    afterQuote = false;
    firstLine = line + 1;
  }

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (inQuotes) {
      if (character === '"' && input[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        inQuotes = false;
        afterQuote = true;
      } else {
        field += character;
      }
    } else if (character === ",") {
      values.push(field);
      field = "";
      afterQuote = false;
    } else if (character === "\n") {
      addRow();
    } else if (afterQuote || (character === '"' && field.length)) {
      throw new Error(`CSVの${line}行目の引用符を確認してください。`);
    } else if (character === '"') {
      inQuotes = true;
    } else {
      field += character;
    }
    if (character === "\n") line += 1;
  }

  if (inQuotes) throw new Error(`CSVの${firstLine}行目に閉じていない引用符があります。`);
  addRow();
  return rows;
}

export function parseCardCsv(text) {
  const [headerRow, ...rows] = readCsvRows(text);
  if (!headerRow || !rows.length) throw new Error("ヘッダーと1件以上のカードを入力してください。");
  const headers = headerRow.values.map(value => value.trim());
  if (headers.some(header => !header) || new Set(headers).size !== headers.length) {
    throw new Error("CSVのヘッダーに空欄または重複があります。");
  }
  const missing = REQUIRED_CARD_FIELDS.filter(field => !headers.includes(field));
  if (missing.length) throw new Error(`CSVに必須の列がありません（${missing.join("、")}）。`);

  const ids = new Set();
  return rows.map(({ values, line }) => {
    try {
      if (values.length !== headers.length) throw new Error("ヘッダーと列数が一致しません。");
      const card = normalizeCard(Object.fromEntries(headers.map((header, index) => [header, values[index]])));
      if (ids.has(card.id)) throw new Error(`カードID「${card.id}」がCSV内で重複しています。`);
      ids.add(card.id);
      return card;
    } catch (error) {
      throw new Error(`CSVの${line}行目: ${error.message}`);
    }
  });
}

export function mergeCards(state, incoming, today, overwrite = false) {
  const cards = new Map(state.cards.map(card => [card.id, card]));
  const additions = [];
  const counts = { added: 0, updated: 0, skipped: 0 };

  for (const card of incoming) {
    if (!cards.has(card.id)) {
      cards.set(card.id, card);
      additions.push([card.id, createProgress(card, today)]);
      counts.added += 1;
    } else if (overwrite) {
      cards.set(card.id, card);
      counts.updated += 1;
    } else {
      counts.skipped += 1;
    }
  }

  if (!counts.added && !counts.updated) return { state, ...counts };
  return {
    state: { ...state, cards: [...cards.values()], progress: { ...state.progress, ...Object.fromEntries(additions) } },
    ...counts,
  };
}

export function parseBackup(text) {
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("JSONを読み込めません。バックアップファイルを確認してください。");
  }
  return validateState(data);
}

export function downloadBackup(state, today) {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `instant-english-backup-${today}.json`;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
