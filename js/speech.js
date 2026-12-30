let playback = null;

function language(voice) {
  return voice.lang.replaceAll("_", "-");
}

function preferredVoice(engine) {
  const english = engine.getVoices().filter(voice => voice.localService && /^en(?:-|$)/i.test(language(voice)));
  return english.find(voice => language(voice).toLowerCase() === "en-us" && voice.default) ??
    english.find(voice => language(voice).toLowerCase() === "en-us") ??
    english.find(voice => language(voice).toLowerCase() === "en-ca") ??
    english.find(voice => voice.default) ?? english[0];
}

function speechText(button) {
  const source = button.closest("[data-speech-group]")?.querySelector("[data-speech-text]");
  const text = (source?.value ?? source?.textContent ?? "").trim();
  return source?.hasAttribute("data-speech-phrases")
    ? text.replace(/\s+\/\s+/g, ". ").replace(/\s*(?:\.{3}|…)/g, "")
    : text;
}

function showPlayback(button, playing) {
  button.setAttribute("aria-pressed", String(playing));
  button.title = playing ? "読み上げを停止" : button.getAttribute("aria-label");
}

function finishPlayback(utterance) {
  if (playback?.utterance !== utterance) return false;
  showPlayback(playback.button, false);
  playback = null;
  return true;
}

export function stopReadAloud() {
  if (!playback) return;
  const { engine, utterance } = playback;
  finishPlayback(utterance);
  engine.cancel();
}

function readAloud(button, onError) {
  if (button === playback?.button) {
    stopReadAloud();
    return;
  }
  const text = speechText(button);
  if (!text) return;
  const engine = window.speechSynthesis;
  if (!engine || typeof window.SpeechSynthesisUtterance !== "function") {
    onError("このブラウザでは英文の読み上げを利用できません。", button);
    return;
  }

  stopReadAloud();
  const unavailable = "英文を読み上げられませんでした。端末の音声設定を確認してください。";
  const utterance = new window.SpeechSynthesisUtterance(text);
  utterance.lang = "en-US";
  utterance.onend = () => finishPlayback(utterance);
  utterance.onerror = event => {
    const wasPlaying = finishPlayback(utterance);
    if (wasPlaying && !["canceled", "interrupted"].includes(event.error)) onError(unavailable, button);
  };
  playback = { engine, utterance, button };
  showPlayback(button, true);
  try {
    const voice = preferredVoice(engine);
    if (voice) {
      utterance.voice = voice;
      utterance.lang = language(voice);
    }
    // Safariで音声を開始できるよう、タップから同期的に呼び出す。
    engine.speak(utterance);
  } catch {
    if (finishPlayback(utterance)) onError(unavailable, button);
  }
}

export function bindReadAloud(onError) {
  document.addEventListener("click", event => {
    const button = event.target.closest("button[data-read-aloud]");
    if (button && !button.disabled) readAloud(button, onError);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopReadAloud();
  });
  window.addEventListener("pagehide", stopReadAloud);
}

export function updateSpeechField(field) {
  if (!field.matches("[data-speech-text]")) return;
  const button = field.closest("[data-speech-group]").querySelector("button[data-read-aloud]");
  if (button === playback?.button) stopReadAloud();
  button.disabled = !field.value.trim();
}
