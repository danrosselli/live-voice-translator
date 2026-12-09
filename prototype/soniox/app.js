// Protótipo Soniox: STT em tempo real com translation.two_way + TTS em streaming.
// Protocolo conforme docs.soniox.com (dezembro/2026):
// - STT: wss://stt-rt.soniox.com/transcribe-websocket (auth via protocols list)
// - TTS: wss://tts-rt.soniox.com/tts-websocket (até 5 streams por conexão)

const $ = (id) => document.getElementById(id);
const STT_URL = "wss://stt-rt.soniox.com/transcribe-websocket";
const TTS_URL = "wss://tts-rt.soniox.com/tts-websocket";
const STT_MODEL = "stt-rt-v6";
const TTS_MODEL = "tts-rt-v2";
const TTS_SAMPLE_RATE = 24000;
const TARGET_RATE = 16000;
const FLUSH_IDLE_MS = 900;   // pausa de tokens que fecha um segmento de TTS
const MAX_SEGMENT_CHARS = 400;

let state = null;

function log(message) {
  const line = document.createElement("div");
  line.textContent = `${new Date().toLocaleTimeString()} ${message}`;
  const container = $("log");
  container.prepend(line);
  while (container.childElementCount > 120) container.lastChild.remove();
}

function setStatus(text) { $("status").textContent = text; }

function saveConfig() {
  localStorage.setItem("soniox-proto", JSON.stringify({
    apiKey: $("api-key").value, langA: $("lang-a").value, langB: $("lang-b").value,
    voiceA: $("voice-a").value, voiceB: $("voice-b").value
  }));
}

function loadConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem("soniox-proto") || "{}");
    if (saved.apiKey) $("api-key").value = saved.apiKey;
    if (saved.langA) $("lang-a").value = saved.langA;
    if (saved.langB) $("lang-b").value = saved.langB;
    if (saved.voiceA) $("voice-a").value = saved.voiceA;
    if (saved.voiceB) $("voice-b").value = saved.voiceB;
  } catch {}
}

// ---------- Transcript ----------

function sideOf(language) {
  return language === state.langA ? "a" : language === state.langB ? "b" : null;
}

function renderLive() {
  for (const side of ["a", "b"]) {
    $(`orig-${side}`).textContent = state.live[side].original || "—";
    $(`trans-${side}`).textContent = state.live[side].translation || "";
  }
}

function pushHistory(tag, text) {
  if (!text) return;
  const p = document.createElement("p");
  const tagEl = document.createElement("span");
  tagEl.className = "tag";
  tagEl.textContent = `[${tag}]`;
  p.append(tagEl, document.createTextNode(text));
  const feed = $("history");
  feed.append(p);
  feed.scrollTop = feed.scrollHeight;
}

function flushSegments() {
  for (const side of ["a", "b"]) {
    const live = state.live[side];
    const language = side === "a" ? state.langA : state.langB;
    if (live.original) pushHistory(language, live.original);
    if (live.translation) pushHistory(`trad ${language}`, live.translation);
    live.original = "";
    live.translation = "";
  }
  renderLive();
}

// ---------- TTS ----------

function ttsSend(message) {
  if (state?.ttsWs?.readyState === WebSocket.OPEN) state.ttsWs.send(JSON.stringify(message));
}

function startTtsStream(side, text) {
  if (!text.trim()) return;
  const streamId = `tts-${side}-${++state.ttsCounter}`;
  const language = side === "a" ? state.langA : state.langB;
  const voice = side === "a" ? state.voiceA : state.voiceB;
  ttsSend({ stream_id: streamId, model: TTS_MODEL, language, voice, audio_format: "pcm_s16le", sample_rate: TTS_SAMPLE_RATE });
  const chunks = text.match(/[\s\S]{1,220}(\s|$)/g) || [text];
  chunks.forEach((chunk, index) => ttsSend({ stream_id: streamId, text: chunk, text_end: index === chunks.length - 1 }));
  state.ttsStreams.set(streamId, { side, firstAudioAt: 0, startedAt: performance.now(), translationStartedAt: state.segmentStartedAt[side] || performance.now() });
  log(`tts: stream ${streamId} (${language}) "${text.slice(0, 60)}…"`);
}

function queueTranslation(side, text) {
  const buffer = state.ttsBuffer[side];
  if (!buffer.text) buffer.startedAt = performance.now();
  buffer.text += text;
  clearTimeout(buffer.timer);
  if (buffer.text.length >= MAX_SEGMENT_CHARS) {
    flushTtsBuffer(side);
  } else {
    buffer.timer = setTimeout(() => flushTtsBuffer(side), FLUSH_IDLE_MS);
  }
}

function flushTtsBuffer(side) {
  const buffer = state.ttsBuffer[side];
  clearTimeout(buffer.timer);
  const text = buffer.text.trim();
  buffer.text = "";
  if (text) startTtsStream(side, text);
  state.segmentStartedAt[side] = 0;
}

// ---------- Playback ----------

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function playPcmChunk(side, base64, stream) {
  const bytes = base64ToBytes(base64);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  if (!sampleCount) return;
  const samples = new Float32Array(sampleCount);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < sampleCount; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
  const buffer = state.playCtx.createBuffer(1, sampleCount, TTS_SAMPLE_RATE);
  buffer.copyToChannel(samples, 0);
  const source = state.playCtx.createBufferSource();
  source.buffer = buffer;
  source.connect(state.playCtx.destination);
  // Jitter buffer por stream: a primeira parcela começa com uma pequena
  // antecipação e as seguintes são encadeadas de forma contígua, absorvendo
  // o jitter de rede entre chunks (sem isso, palavras curtas ficam cortadas).
  if (!stream.cursor) {
    stream.cursor = Math.max(state.playCtx.currentTime + 0.25, state.playCursor[side]);
  }
  const startAt = Math.max(stream.cursor, state.playCtx.currentTime + 0.02);
  source.start(startAt);
  stream.cursor = startAt + buffer.duration;
  state.playCursor[side] = stream.cursor;
}

// ---------- STT ----------

function handleSttMessage(message) {
  if (message.error_code || message.error_type) {
    log(`stt ERRO: ${message.error_type || ""} ${message.error_code || ""} ${message.error_message || JSON.stringify(message).slice(0, 200)}`);
    return;
  }
  const tokens = message.tokens;
  if (!Array.isArray(tokens)) {
    if (message.type) log(`stt: ${message.type}`);
    return;
  }
  for (const token of tokens) {
    const status = token.translation_status || "none";
    const text = token.text || "";
    if (status === "translation") {
      const side = sideOf(token.language);
      if (!side) continue;
      state.live[side].translation += text;
      if (!state.segmentStartedAt[side]) state.segmentStartedAt[side] = performance.now();
      // Tokens não-finais são provisórios e podem ser reenviados revisados;
      // só o texto confirmado (is_final) vai para o TTS, senão a fala
      // traduzida sai duplicada/sobreposta.
      if (token.is_final !== false) queueTranslation(side, text);
    } else {
      const side = sideOf(token.language);
      if (!side) continue; // idioma fora do par: apenas transcrito
      state.live[side].original += text;
      // nova fala original indica que o segmento anterior terminou
      if (token.is_final && /\s[.!?…]$/.test(text.trim()) === false && text.trim()) {
        // sem ação: o flush ocorre por pausa de tokens
      }
    }
  }
  renderLive();
  scheduleIdleFlush();
}

function scheduleIdleFlush() {
  clearTimeout(state.idleTimer);
  state.idleTimer = setTimeout(() => {
    for (const side of ["a", "b"]) {
      if (state.ttsBuffer[side].text) flushTtsBuffer(side);
    }
    flushSegments();
  }, FLUSH_IDLE_MS);
}

function downsample(input) {
  const ratio = state.captureCtx.sampleRate / TARGET_RATE;
  if (ratio === 1) return input;
  const outputLength = Math.floor(input.length / ratio);
  const output = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    output[i] = sum / Math.max(1, end - start);
  }
  return output;
}

function floatToInt16(input) {
  const output = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const value = Math.max(-1, Math.min(1, input[i]));
    output[i] = value < 0 ? value * 0x8000 : value * 0x7fff;
  }
  return output;
}

// ---------- Ciclo de vida ----------

async function start() {
  const apiKey = $("api-key").value.trim();
  if (!apiKey) { setStatus("Informe a API key"); return; }
  saveConfig();
  state = {
    langA: $("lang-a").value, langB: $("lang-b").value,
    voiceA: $("voice-a").value.trim() || "Daniel", voiceB: $("voice-b").value.trim() || "Daniel",
    live: { a: { original: "", translation: "" }, b: { original: "", translation: "" } },
    ttsBuffer: { a: { text: "", timer: null, startedAt: 0 }, b: { text: "", timer: null, startedAt: 0 } },
    segmentStartedAt: {},
    ttsStreams: new Map(), ttsCounter: 0,
    playCursor: { a: 0, b: 0 },
    timers: [],
  };
  $("label-a").textContent = `Idioma A (${state.langA})`;
  $("label-b").textContent = `Idioma B (${state.langB})`;
  $("history").replaceChildren();
  $("metric-list").replaceChildren();
  $("metric-summary").textContent = "";

  // TTS: uma conexão, streams multiplexados por stream_id
  state.ttsWs = new WebSocket(TTS_URL, ["soniox-api-key", apiKey]);
  state.ttsWs.onmessage = (event) => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.error_code || message.error_type) {
      log(`tts ERRO: ${message.error_type || ""} ${message.error_code || ""} ${message.error_message || ""}`);
      return;
    }
    if (message.stream_id && message.audio) {
      let stream = state.ttsStreams.get(message.stream_id);
      if (!stream) {
        // áudio pode chegar após o terminated do registro; reproduz mesmo assim
        stream = { side: "a", cursor: 0 };
        state.ttsStreams.set(message.stream_id, stream);
      }
      if (!stream.firstAudioAt) {
        stream.firstAudioAt = performance.now();
        recordLatency(stream);
      }
      playPcmChunk(stream.side, message.audio, stream);
    }
    if (message.terminated && message.stream_id) state.ttsStreams.delete(message.stream_id);
  };
  state.ttsWs.onerror = () => log("tts: erro de conexão");
  state.timers.push(setInterval(() => ttsSend({ keep_alive: true }), 25000));

  // STT com tradução two_way
  state.sttWs = new WebSocket(STT_URL, ["soniox-api-key", apiKey]);
  state.sttWs.onopen = () => {
    state.sttWs.send(JSON.stringify({
      model: STT_MODEL,
      audio_format: "pcm_s16le",
      sample_rate: TARGET_RATE,
      num_channels: 1,
      enable_language_identification: true,
      enable_endpoint_detection: true,
      max_endpoint_delay_ms: 500,
      translation: { type: "two_way", language_a: state.langA, language_b: state.langB }
    }));
    log("stt: sessão configurada (two_way)");
  };
  state.sttWs.onmessage = (event) => {
    try { handleSttMessage(JSON.parse(event.data)); } catch (error) { log(`stt parse: ${error.message}`); }
  };
  state.sttWs.onerror = () => log("stt: erro de conexão");
  state.sttWs.onclose = (event) => log(`stt: fechado (${event.code})`);
  state.timers.push(setInterval(() => {
    if (state.sttWs?.readyState === WebSocket.OPEN) state.sttWs.send(JSON.stringify({ type: "keepalive" }));
  }, 25000));

  // Microfone → PCM 16 kHz mono
  state.playCtx = new AudioContext();
  state.captureCtx = new AudioContext();
  const micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  state.micStream = micStream;
  const source = state.captureCtx.createMediaStreamSource(micStream);
  const processor = state.captureCtx.createScriptProcessor(4096, 1, 1);
  processor.onaudioprocess = (event) => {
    if (state.sttWs?.readyState !== WebSocket.OPEN) return;
    const pcm = floatToInt16(downsample(event.inputBuffer.getChannelData(0)));
    if (pcm.length) state.sttWs.send(pcm.buffer);
  };
  source.connect(processor);
  // O ScriptProcessor só roda conectado ao destination; o ganho zero evita
  // reproduzir o próprio microfone nos alto-falantes.
  const silentGain = state.captureCtx.createGain();
  silentGain.gain.value = 0;
  processor.connect(silentGain).connect(state.captureCtx.destination);
  state.processor = processor;
  await state.captureCtx.resume().catch(() => {});
  await state.playCtx.resume().catch(() => {});

  $("start").disabled = true;
  $("stop").disabled = false;
  setStatus("Ao vivo — fale em qualquer um dos dois idiomas");
  log("sessão iniciada");
}

function recordLatency(stream) {
  const latencyMs = Math.round(stream.firstAudioAt - stream.translationStartedAt);
  const item = document.createElement("div");
  item.textContent = `${stream.side.toUpperCase()} · primeiro áudio ${latencyMs} ms após o 1º token de tradução`;
  $("metric-list").prepend(item);
  while ($("metric-list").childElementCount > 12) $("metric-list").lastChild.remove();
  state.latencies = state.latencies || [];
  state.latencies.push(latencyMs);
  const average = Math.round(state.latencies.reduce((sum, value) => sum + value, 0) / state.latencies.length);
  $("metric-summary").textContent = `— média ${average} ms em ${state.latencies.length} segmentos`;
}

async function stop() {
  if (!state) return;
  try { state.sttWs?.send(JSON.stringify({ type: "finalize" })); } catch {}
  clearTimeout(state.idleTimer);
  state.timers.forEach(clearInterval);
  for (const side of ["a", "b"]) flushTtsBuffer(side);
  setTimeout(() => {
    try { state.sttWs?.close(); } catch {}
    try { state.ttsWs?.close(); } catch {}
  }, 400);
  state.processor?.disconnect();
  state.micStream?.getTracks().forEach((track) => track.stop());
  await state.captureCtx?.close().catch(() => {});
  await state.playCtx?.close().catch(() => {});
  flushSegments();
  $("start").disabled = false;
  $("stop").disabled = true;
  setStatus("Parado");
  log("sessão encerrada");
  state = null;
}

$("start").addEventListener("click", () => start().catch((error) => { log(`erro: ${error.message}`); setStatus(`Erro: ${error.message}`); }));
$("stop").addEventListener("click", stop);
loadConfig();
