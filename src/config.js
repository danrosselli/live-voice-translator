export const TARGET_LANGUAGES = ["en", "pt", "es", "fr", "ja", "ru", "zh", "de", "ko", "hi", "id", "vi", "it"];

// Legacy verbose names saved before the gpt-realtime-translate migration.
const LEGACY_LANGUAGE_CODES = {
  english: "en",
  portuguese: "pt",
  spanish: "es",
  french: "fr",
  japanese: "ja",
  russian: "ru",
  chinese: "zh",
  german: "de",
  korean: "ko",
  hindi: "hi",
  indonesian: "id",
  vietnamese: "vi",
  italian: "it"
};

export const DEFAULT_SETTINGS = {
  apiKey: "",
  interfaceLanguage: "en",
  mode: "both",
  audioProfile: "solo",
  targetLanguage: "pt",
  outgoingLanguage: "en",
  mediaTargetLanguage: "pt",
  originalVoice: "mute",
  outgoingDeviceId: "default",
  incomingDeviceId: "default",
  monitorLevel: "off",
  summaryDetail: "standard",
  summarySections: {
    overview: true,
    topics: true,
    decisions: true,
    tasks: true,
    deadlines: true,
    owners: true,
    questions: true
  },
  speakerDiarization: true,
  saveTranscript: true,
  retentionDays: 30,
  maxSessionMinutes: 90,
  recordingNoticeAccepted: false,
  usageSeconds: 0,
  sessionCount: 0
};

export function normalizeTargetLanguage(value, fallback = "en") {
  const code = String(value || "").trim().toLowerCase();
  if (TARGET_LANGUAGES.includes(code)) return code;
  const legacy = LEGACY_LANGUAGE_CODES[code];
  return legacy || fallback;
}

export async function loadSettings() {
  const stored = await chrome.storage.local.get({ ...DEFAULT_SETTINGS, languageSchema: 0 });
  let { targetLanguage, outgoingLanguage, mediaTargetLanguage } = stored;
  if (stored.languageSchema < 2) {
    // One-time migration from the pre-gpt-realtime-translate preferences, which
    // stored verbose names and opposite semantics: sourceLanguage = the language
    // you hear, targetLanguage = the language the participant hears. The schema
    // flag guarantees legacy values can never override languages the user has
    // already configured in the current UI.
    const legacyHeard = typeof stored.sourceLanguage === "string" ? normalizeTargetLanguage(stored.sourceLanguage, "") : "";
    const legacyOutgoing = typeof stored.targetLanguage === "string" ? normalizeTargetLanguage(stored.targetLanguage, "") : "";
    if (legacyHeard && legacyOutgoing) {
      targetLanguage = legacyHeard;
      outgoingLanguage = legacyOutgoing;
    }
    targetLanguage = normalizeTargetLanguage(targetLanguage, "pt");
    outgoingLanguage = normalizeTargetLanguage(outgoingLanguage, "en");
    mediaTargetLanguage = normalizeTargetLanguage(mediaTargetLanguage, "pt");
    await chrome.storage.local.remove(["sourceLanguage", "mediaSourceLanguage"]);
    await chrome.storage.local.set({ languageSchema: 2, targetLanguage, outgoingLanguage, mediaTargetLanguage });
  }
  return { ...stored, targetLanguage, outgoingLanguage, mediaTargetLanguage };
}

export async function saveSettings(next) {
  await chrome.storage.local.set(next);
  return loadSettings();
}

export function maskKey(value) {
  if (!value) return "";
  return `${value.slice(0, 7)}••••••••${value.slice(-4)}`;
}
