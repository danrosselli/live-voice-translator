import { RealtimeTranslator } from "./realtime.js";

const OUTPUT_ELEMENT_ID = "live-voice-translated-output";
const MIXED_ELEMENT_ID = "live-voice-mixed-output";
// Sidechain ducking: while the translation is audible the original voice is
// suppressed almost completely, so the participant hears only the translation.
// gpt-realtime-translate stays silent for speech already in the target
// language (and whenever it produces nothing), so once the translation goes
// quiet the original microphone passes through at full volume again.
const DUCK_ACTIVE_VOLUME = 0.03;
const DUCK_IDLE_VOLUME = 1;
const DUCK_HOLD_MS = 700;
const DUCK_CHECK_MS = 80;
let translator = null;
let microphoneStream = null;
let outputElement = null;
let mixedElement = null;
let mixerContext = null;
let mixerDestination = null;
let duckGain = null;
let duckTimer = null;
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
  // A MediaStreamDestination (not context.destination, which is the local
  // speakers) so the mix is sent to the meeting instead of played back.
  mixerDestination = mixerContext.createMediaStreamDestination();
  duckGain = mixerContext.createGain();
  duckGain.gain.value = DUCK_IDLE_VOLUME;
  mixerContext.createMediaStreamSource(microphoneStream).connect(duckGain).connect(mixerDestination);
  // The start click happens in the side panel, not on the page, so the
  // context may be created suspended and the mixed track would stay silent.
  await mixerContext.resume().catch(() => {});
  return mixerDestination.stream;
}

function stopDuckingController() {
  clearInterval(duckTimer);
  duckTimer = null;
}

function startDuckingController(sourceNode) {
  stopDuckingController();
  const analyser = mixerContext.createAnalyser();
  analyser.fftSize = 256;
  sourceNode.connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);
  let lastActiveAt = 0;
  duckTimer = setInterval(() => {
    if (!duckGain) return;
    analyser.getByteTimeDomainData(samples);
    let peak = 0;
    for (const sample of samples) {
      const level = Math.abs(sample - 128) / 128;
      if (level > peak) peak = level;
    }
    if (peak > 0.02) lastActiveAt = Date.now();
    const ducked = Date.now() - lastActiveAt < DUCK_HOLD_MS;
    const now = mixerContext.currentTime;
    duckGain.gain.cancelScheduledValues(now);
    duckGain.gain.setTargetAtTime(ducked ? DUCK_ACTIVE_VOLUME : DUCK_IDLE_VOLUME, now, ducked ? 0.05 : 0.2);
  }, DUCK_CHECK_MS);
}

function connectTranslatedAudio(stream) {
  if (!mixerDestination) return;
  translatedSource?.disconnect();
  translatedSource = mixerContext.createMediaStreamSource(stream);
  translatedSource.connect(mixerDestination);
  startDuckingController(translatedSource);
}

async function stopOutgoing({ restore = true } = {}) {
  translator?.close();
  translator = null;
  microphoneStream?.getTracks().forEach((track) => track.stop());
  microphoneStream = null;
  stopDuckingController();
  translatedSource?.disconnect();
  translatedSource = null;
  duckGain = null;
  mixerDestination = null;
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
    // "mute" (default) sends only the translated voice to the meeting.
    // "duck" keeps the original microphone in the mix at a level that follows
    // the translated audio, so mixed-language speech still gets through when
    // the model stays silent.
    const duckOriginal = settings.originalVoice === "duck";
    let handleOutputTrack;
    if (duckOriginal) {
      mixedElement = ensureHiddenAudio(MIXED_ELEMENT_ID);
      mixedElement.srcObject = await buildDuckingMixer();
      // The meeting receives the ducked mix immediately; translated speech is
      // blended into the same track as soon as the model produces it.
      dispatch("live-voice:translated-track", { elementId: MIXED_ELEMENT_ID });
      handleOutputTrack = (_track, stream) => connectTranslatedAudio(stream);
    } else {
      // pc.ontrack fills outputElement.srcObject before this callback runs.
      handleOutputTrack = () => dispatch("live-voice:translated-track", { elementId: OUTPUT_ELEMENT_ID });
    }
    translator = new RealtimeTranslator({
      inputStream: microphoneStream,
      outputElement: outputElement,
      targetLanguage: settings.targetLanguage,
      exchangeSdp,
      onOutputTrack: handleOutputTrack,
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
