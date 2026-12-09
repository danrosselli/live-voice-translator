import { RealtimeTranslator } from "./realtime.js";

const OUTPUT_ELEMENT_ID = "live-voice-translated-output";
const MIXED_ELEMENT_ID = "live-voice-mixed-output";
// Ducking: instead of muting the original microphone while the translation
// plays, keep it audible at a reduced volume. gpt-realtime-translate stays
// silent for speech already in the target language, so a full mute would
// drop the participant's audio entirely in mixed-language conversations.
const DUCK_VOLUME = 0.2;
let translator = null;
let microphoneStream = null;
let outputElement = null;
let mixedElement = null;
let mixerContext = null;
let translatedSource = null;
let currentSettings = null;
let routeStatus = { status: "unknown", detail: "" };

window.addEventListener("live-voice:route-status", (event) => {
  routeStatus = event.detail || { status: "unknown", detail: "" };
});

function dispatch(type, detail = {}) {
  window.dispatchEvent(new CustomEvent(type, { detail }));
}

function ensureHiddenAudio(id) {
  const existing = document.getElementById(id);
  if (existing) existing.remove();
  const audio = document.createElement("audio");
  audio.id = id;
  audio.autoplay = true;
  audio.muted = true;
  audio.hidden = true;
  (document.documentElement || document.body).append(audio);
  return audio;
}

async function exchangeSdp(sdp) {
  const result = await chrome.runtime.sendMessage({ type: "CONFERENCE_REALTIME_SDP", sdp });
  if (!result?.ok || !result.answerSdp) throw new Error(result?.error || "REALTIME_SDP_FAILED");
  return result.answerSdp;
}

async function buildDuckingMixer() {
  mixerContext = new AudioContext();
  const duckGain = mixerContext.createGain();
  duckGain.gain.value = DUCK_VOLUME;
  mixerContext.createMediaStreamSource(microphoneStream).connect(duckGain).connect(mixerContext.destination);
  // The start click happens in the side panel, not on the page, so the
  // context may be created suspended and the mixed track would stay silent.
  await mixerContext.resume().catch(() => {});
  return mixerContext.destination.stream;
}

function connectTranslatedAudio(stream) {
  if (!mixerContext) return;
  translatedSource?.disconnect();
  translatedSource = mixerContext.createMediaStreamSource(stream);
  translatedSource.connect(mixerContext.destination);
}

async function stopOutgoing({ restore = true } = {}) {
  translator?.close();
  translator = null;
  microphoneStream?.getTracks().forEach((track) => track.stop());
  microphoneStream = null;
  translatedSource?.disconnect();
  translatedSource = null;
  outputElement?.remove();
  outputElement = null;
  mixedElement?.remove();
  mixedElement = null;
  await mixerContext?.close().catch(() => {});
  mixerContext = null;
  currentSettings = null;
  if (restore) dispatch("live-voice:deactivate");
  return { ok: true };
}

async function startOutgoing(settings) {
  await stopOutgoing({ restore: false });
  currentSettings = settings;
  dispatch("live-voice:activate");
  try {
    microphoneStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    outputElement = ensureHiddenAudio(OUTPUT_ELEMENT_ID);
    mixedElement = ensureHiddenAudio(MIXED_ELEMENT_ID);
    mixedElement.srcObject = await buildDuckingMixer();
    // The meeting receives the ducked mix immediately; translated speech is
    // blended into the same track as soon as the model produces it.
    dispatch("live-voice:translated-track", { elementId: MIXED_ELEMENT_ID });
    translator = new RealtimeTranslator({
      inputStream: microphoneStream,
      outputElement: outputElement,
      targetLanguage: settings.targetLanguage,
      exchangeSdp,
      onOutputTrack: (_track, stream) => connectTranslatedAudio(stream),
      onTranscript: ({ source, translated }) => {
        const text = translated || source;
        if (!text) return;
        chrome.runtime.sendMessage({ type: "CONFERENCE_OUTGOING_TRANSCRIPT", text, language: translated ? settings.targetLanguage : "original" }).catch(() => {});
      },
      onDisconnect: (reason) => chrome.runtime.sendMessage({ type: "CONFERENCE_OUTGOING_DISCONNECTED", reason }).catch(() => {})
    });
    await translator.connect();
    return { ok: true };
  } catch (error) {
    await stopOutgoing();
    throw error;
  }
}

export async function handleConferenceMessage(message) {
  if (message.type === "CONFERENCE_START_OUTGOING") return startOutgoing(message.settings || {});
  if (message.type === "CONFERENCE_STOP_OUTGOING") return stopOutgoing();
  if (message.type === "CONFERENCE_GET_OUTGOING_STATUS") return { ok: true, active: Boolean(translator), routeStatus, settings: currentSettings ? { targetLanguage: currentSettings.targetLanguage } : null };
  return { ok: false, error: "UNKNOWN_CONFERENCE_COMMAND" };
}
