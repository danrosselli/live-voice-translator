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
  targetLanguage: "en",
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
  const settings = await chrome.storage.local.get(DEFAULT_SETTINGS);
  // One-time migration: pre-migration preferences stored verbose names
  // ("Portuguese") instead of language codes ("pt").
  const targetLanguage = normalizeTargetLanguage(settings.targetLanguage);
  const mediaTargetLanguage = normalizeTargetLanguage(settings.mediaTargetLanguage, "pt");
  if (targetLanguage !== settings.targetLanguage || mediaTargetLanguage !== settings.mediaTargetLanguage) {
    await chrome.storage.local.set({ targetLanguage, mediaTargetLanguage });
  }
  return { ...settings, targetLanguage, mediaTargetLanguage };
}

export async function saveSettings(next) {
  await chrome.storage.local.set(next);
  return loadSettings();
}

export function maskKey(value) {
  if (!value) return "";
  return `${value.slice(0, 7)}••••••••${value.slice(-4)}`;
}
