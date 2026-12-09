import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const background = await readFile(new URL("../src/background.js", import.meta.url), "utf8");
const offscreen = await readFile(new URL("../src/offscreen.js", import.meta.url), "utf8");
const popup = await readFile(new URL("../src/popup.js", import.meta.url), "utf8");
const config = await readFile(new URL("../src/config.js", import.meta.url), "utf8");
const realtime = await readFile(new URL("../src/realtime.js", import.meta.url), "utf8");

const actionStart = background.indexOf("chrome.action.onClicked.addListener");
const captureAuthorization = background.indexOf("chrome.tabCapture.getMediaStreamId", actionStart);
const preparedMessage = background.indexOf('type: "PREPARE_TAB_CAPTURE"', captureAuthorization);
const panelOpen = background.indexOf("chrome.sidePanel.open", actionStart);
const firstAwait = background.indexOf("await ", actionStart);

assert.match(background, /setPanelBehavior\(\{ openPanelOnActionClick: false \}\)/, "Chrome's persisted automatic panel behavior must be disabled");
assert.ok(actionStart >= 0, "the toolbar action must own capture authorization");
assert.ok(captureAuthorization > actionStart, "tab capture must be authorized inside the toolbar action");
assert.ok(panelOpen > actionStart && panelOpen < firstAwait, "the panel must open before the action gesture expires");
assert.ok(captureAuthorization < firstAwait, "tab capture must be requested before the first async boundary");
assert.ok(preparedMessage > captureAuthorization, "the stream ID must be consumed immediately by the offscreen document");

const startHandler = background.slice(background.indexOf('message.type === "START_TRANSLATION"'));
assert.equal(startHandler.includes("chrome.tabCapture.getMediaStreamId"), false, "Start must not request a new stream after the action event expires");
assert.match(offscreen, /prepareTabCapture\(streamId, tabId\)/, "offscreen must consume and retain the authorized stream");
assert.match(offscreen, /takePreparedCapture\(settings\.captureTabId\)/, "translation must use the prepared stream");
assert.equal(popup.includes("chrome.tabCapture.capture"), false, "the side panel must not attempt foreground tab capture");
assert.match(popup, /preparedTabId = result\?\.preparedTabId/, "the panel must expose whether the current tab was prepared");
assert.match(config, /mediaTargetLanguage:\s*"pt"/, "video translation must default to Portuguese output");
assert.equal(/sourceLanguage:\s*"/.test(config), false, "gpt-realtime-translate detects the source language automatically");
assert.match(popup, /activeCaptureKind === "media"[\s\S]*mediaTargetLanguage/, "video language settings must be independent from meeting languages");
assert.match(background, /settings\.targetLanguage = message\.targetLanguage \|\| settings\.mediaTargetLanguage/, "a media session must use its own target language");
assert.match(background, /targetLanguage: settings\.outgoingLanguage/, "the outgoing route must translate into the participant's language");
assert.match(offscreen, /outgoing \? settings\.outgoingLanguage : settings\.targetLanguage/, "each direction must translate into its own destination language");
assert.match(config, /outgoingLanguage:\s*"en"/, "the participant must hear English by default");
assert.match(config, /targetLanguage:\s*"pt"/, "you must hear Portuguese by default");
assert.match(offscreen, /translatedUtteranceCount \+= 1/, "completed spoken translations must be observable in session state");
assert.match(popup, /Переведено фраз:/, "the panel must show that translated speech was generated");
assert.match(realtime, /realtime\/translations\/calls/, "translation sessions must use the gpt-realtime-translate WebRTC endpoint");
assert.match(realtime, /gpt-realtime-translate/, "the dedicated translation model must be requested");
assert.match(realtime, /gpt-realtime-whisper/, "the input transcript must be produced by the whisper transcription model");
assert.match(realtime, /session\.output_transcript\.delta/, "the translation transcript must stream through session.output_transcript.delta");
assert.match(realtime, /session\.input_transcript\.done/, "the original-language transcript must arrive through session.input_transcript.done");
assert.match(realtime, /output: \{ language: this\.targetLanguage \}/, "only the target language is configured on the session");
assert.equal(realtime.includes("turn_detection"), false, "continuous translation must not configure turn detection");
assert.equal(realtime.includes("response.create"), false, "continuous translation must not drive a response cycle");
assert.equal(realtime.includes("manualChunkMs"), false, "manual chunking is removed with the response cycle");
assert.equal(realtime.includes("verbatim"), false, "verbatim mode is removed with the response cycle");
assert.match(realtime, /playoutDelayHint/, "the WebRTC playout jitter buffer must be minimized for lower latency");
assert.match(realtime, /far_field/, "conference and tab audio must use far-field noise reduction");
assert.match(offscreen, /noiseReduction: outgoing \? "near" : "off"/, "microphone input uses near-field processing while already-processed tab audio skips noise reduction");
assert.match(offscreen, /muted: true/, "the captured tab must be muted during the session so only the translation is audible");
assert.match(offscreen, /muted: false/, "the captured tab must be unmuted when the session stops");
assert.match(offscreen, /if \(mode\.audio\) await muteCaptureTab/, "notes and transcript modes keep the tab audio audible");
assert.match(offscreen, /onTranscript: \(\{ source, translated \}\)/, "offscreen must consume both transcripts delivered by the model");
assert.match(offscreen, /reason === "user"[\s\S]*captureKind === "media"[\s\S]*tabStream\?\.active/, "manual media stop must retain a live authorized stream");
assert.match(offscreen, /holdPreparedCapture\(reusableTabStream, activeSettings\.captureTabId\)/, "a stopped media session must be immediately ready to restart");

console.log("capture routing regression test: OK");
