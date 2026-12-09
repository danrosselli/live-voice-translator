const REALTIME_MODEL = "gpt-realtime-translate";
const REALTIME_URL = `https://api.openai.com/v1/realtime/translations/calls?model=${encodeURIComponent(REALTIME_MODEL)}`;

export class RealtimeTranslator {
  // gpt-realtime-translate translates continuously: no turn detection, no
  // response cycle, no voice selection. The source language is detected
  // automatically; only the target language is configured.
  constructor({ apiKey, inputStream, outputElement, monitorElement, targetLanguage, noiseReduction = "near", onState, onTranscript, onActivity, onError, onDisconnect, onOutputTrack, exchangeSdp }) {
    this.apiKey = apiKey;
    this.inputStream = inputStream;
    this.outputElement = outputElement;
    this.monitorElement = monitorElement;
    this.targetLanguage = targetLanguage;
    // near_field suits a close microphone; far_field suits conference/tab audio.
    this.noiseReduction = noiseReduction === "far" ? "far_field" : "near_field";
    this.onState = onState || (() => {});
    this.onTranscript = onTranscript || (() => {});
    // Fires on every output transcript delta: a reliable real-time signal
    // that the translation is being spoken, independent of WebAudio taps.
    this.onActivity = onActivity || (() => {});
    this.onError = onError || (() => {});
    this.onDisconnect = onDisconnect || (() => {});
    this.onOutputTrack = onOutputTrack || (() => {});
    this.exchangeSdp = exchangeSdp || null;
    this.sourceBuffer = "";
    this.translatedBuffer = "";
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
        if (event.type === "error") {
          this.onError?.(event.error?.message || "Unknown realtime error");
        }
        if (event.type === "session.output_transcript.delta") {
          this.translatedBuffer += event.delta || "";
          this.onActivity();
        }
        if (event.type === "session.output_transcript.done") {
          const translated = (event.transcript || this.translatedBuffer).trim();
          this.translatedBuffer = "";
          if (translated) this.onTranscript({ source: "", translated });
        }
        if (event.type === "session.input_transcript.delta") {
          this.sourceBuffer += event.delta || "";
        }
        if (event.type === "session.input_transcript.done") {
          const source = (event.transcript || this.sourceBuffer).trim();
          this.sourceBuffer = "";
          if (source) this.onTranscript({ source, translated: "" });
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
              noise_reduction: { type: this.noiseReduction }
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

  close() {
    this.closedByUser = true;
    this.dataChannel?.close();
    this.pc?.close();
    this.pc = null;
  }
}
