const REALTIME_MODEL = "gpt-realtime-translate";
const REALTIME_URL = `https://api.openai.com/v1/realtime/translations/calls?model=${encodeURIComponent(REALTIME_MODEL)}`;

export class RealtimeTranslator {
  // gpt-realtime-translate translates continuously: no turn detection, no
  // response cycle, no voice selection. The source language is detected
  // automatically; only the target language is configured.
  constructor({ apiKey, inputStream, outputElement, monitorElement, targetLanguage, noiseReduction = "near", onState, onTranscript, onActivity, onError, onEventType, onDisconnect, onOutputTrack, exchangeSdp }) {
    this.apiKey = apiKey;
    this.inputStream = inputStream;
    this.outputElement = outputElement;
    this.monitorElement = monitorElement;
    this.targetLanguage = targetLanguage;
    // "near" suits a close microphone; "far" suits distant microphones; "off"
    // suits conference/tab audio, which is already a clean processed mix and
    // can lose short utterances if noise reduction is applied on top of it.
    this.noiseReduction = noiseReduction;
    this.onState = onState || (() => {});
    this.onTranscript = onTranscript || (() => {});
    // Fires on every output transcript delta: a reliable real-time signal
    // that the translation is being spoken, independent of WebAudio taps.
    this.onActivity = onActivity || (() => {});
    this.onError = onError || (() => {});
    // Diagnostic: fires once per distinct data-channel event type, with the
    // payload field names, so unexpected event schemas become visible.
    this.onEventType = onEventType || (() => {});
    this.seenEventTypes = new Set();
    this.onDisconnect = onDisconnect || (() => {});
    this.onOutputTrack = onOutputTrack || (() => {});
    this.exchangeSdp = exchangeSdp || null;
    // Streaming utterance buffers: the translations model streams transcript
    // deltas and delimits utterances with output_audio_buffer events; it does
    // not reliably send .done events, so utterances are finalized on buffer
    // boundaries or after a short pause in deltas.
    this.sourceText = "";
    this.translatedText = "";
    this.finalizeTimer = null;
    this.pc = null;
    this.dataChannel = null;
    this.closedByUser = false;
    this.wasConnected = false;
  }

  async connect() {
    this.onState("connecting");
    this.closedByUser = false;
    const pc = new RTCPeerConnection();
    this.pc = pc;

    for (const track of this.inputStream.getAudioTracks()) {
      pc.addTrack(track, this.inputStream);
    }

    pc.ontrack = (event) => {
      this.outputElement.srcObject = event.streams[0];
      // Minimize the WebRTC playout jitter buffer for lower translation latency.
      try { this.outputElement.playoutDelayHint = 0; } catch {}
      this.outputElement.play().catch(() => {});
      this.onOutputTrack(event.track, event.streams[0]);
      if (this.monitorElement) {
        this.monitorElement.srcObject = event.streams[0];
        try { this.monitorElement.playoutDelayHint = 0; } catch {}
        this.monitorElement.play().catch(() => {});
      }
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === "connected") this.wasConnected = true;
      this.onState(state === "connected" ? "live" : state);
      if (!this.closedByUser && this.wasConnected && ["disconnected", "failed"].includes(state)) {
        this.onDisconnect(state);
      }
    };

    const dc = pc.createDataChannel("oai-events");
    this.dataChannel = dc;
    dc.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data);
        if (event.type && !this.seenEventTypes.has(event.type)) {
          this.seenEventTypes.add(event.type);
          this.onEventType?.(event.type, Object.keys(event).filter((key) => key !== "type").join(","));
        }
        if (event.type === "error") {
          this.onError?.(event.error?.message || "Unknown realtime error");
        }
        if (event.type === "output_audio_buffer.started") {
          // A new utterance begins: flush whatever was pending.
          this.finalizeUtterance();
        }
        if (event.type === "output_audio_buffer.stopped") {
          this.finalizeUtterance();
        }
        if (event.type === "session.output_transcript.delta") {
          this.translatedText += event.delta || "";
          this.onActivity();
          this.scheduleFinalize();
        }
        if (event.type === "session.output_transcript.done") {
          this.finalizeUtterance();
        }
        if (event.type === "session.input_transcript.delta") {
          this.sourceText += event.delta || "";
          this.scheduleFinalize();
        }
        if (event.type === "session.input_transcript.done") {
          this.finalizeUtterance();
        }
      } catch {}
    };
    dc.onopen = () => {
      dc.send(JSON.stringify({
        type: "session.update",
        session: {
          audio: {
            input: {
              transcription: { model: "gpt-realtime-whisper" },
              ...(this.noiseReduction === "off" ? {} : { noise_reduction: { type: this.noiseReduction === "far" ? "far_field" : "near_field" } })
            },
            output: { language: this.targetLanguage }
          }
        }
      }));
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    let answerSdp;
    if (this.exchangeSdp) {
      answerSdp = await this.exchangeSdp(offer.sdp);
    } else {
      const response = await fetch(REALTIME_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/sdp"
        },
        body: offer.sdp
      });
      if (!response.ok) {
        const detail = await response.text();
        throw new Error(`OpenAI ${response.status}: ${detail.slice(0, 180)}`);
      }
      answerSdp = await response.text();
    }
    await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
  }

  scheduleFinalize() {
    clearTimeout(this.finalizeTimer);
    this.finalizeTimer = setTimeout(() => this.finalizeUtterance(), 1500);
  }

  finalizeUtterance() {
    clearTimeout(this.finalizeTimer);
    this.finalizeTimer = null;
    const source = this.sourceText.trim();
    const translated = this.translatedText.trim();
    this.sourceText = "";
    this.translatedText = "";
    if (source || translated) this.onTranscript({ source, translated });
  }

  close() {
    this.closedByUser = true;
    clearTimeout(this.finalizeTimer);
    this.dataChannel?.close();
    this.pc?.close();
    this.pc = null;
  }
}
