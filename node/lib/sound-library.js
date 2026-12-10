"use strict";

const fs = require("fs");
const crypto = require("crypto");

const SEED_ASSETS = Object.freeze([
  Object.freeze({ id: "corda-vitoria", name: "Vitória", category: "Celebração", tags: ["vitória", "final", "curto"], duration_ms: 1490, public_url: "/corda-audio/win.mp3" }),
  Object.freeze({ id: "corda-movimento", name: "Movimento", category: "Efeitos", tags: ["corda", "movimento", "energia"], duration_ms: 7654, public_url: "/corda-audio/movimento.mp3" }),
  Object.freeze({ id: "corda-pressao", name: "Tensão", category: "Suspense", tags: ["corda", "tensão", "suspense"], duration_ms: 5854, public_url: "/corda-audio/pressao.mp3" }),
]);

const MPEG1_LAYER3_KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MPEG2_LAYER3_KBPS = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const BASE_SAMPLE_RATES = [44100, 48000, 32000];

function frameInfo(buffer, offset) {
  if (buffer[offset] !== 0xff || (buffer[offset + 1] & 0xe0) !== 0xe0) return null;
  const version = (buffer[offset + 1] >> 3) & 3;
  const layer = (buffer[offset + 1] >> 1) & 3;
  const bitrateIndex = (buffer[offset + 2] >> 4) & 15;
  const sampleIndex = (buffer[offset + 2] >> 2) & 3;
  if (version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || sampleIndex === 3) return null;
  const mpeg1 = version === 3;
  const bitrate = (mpeg1 ? MPEG1_LAYER3_KBPS : MPEG2_LAYER3_KBPS)[bitrateIndex] * 1000;
  let sampleRate = BASE_SAMPLE_RATES[sampleIndex];
  if (version === 2) sampleRate /= 2;
  else if (version === 0) sampleRate /= 4;
  const padding = (buffer[offset + 2] >> 1) & 1;
  const frameLength = Math.floor((mpeg1 ? 144 : 72) * bitrate / sampleRate) + padding;
  if (frameLength < 24 || offset + frameLength > buffer.length) return null;
  return { frameLength, duration: (mpeg1 ? 1152 : 576) / sampleRate };
}

function validateMp3(filePath, { maxBytes = 8 * 1024 * 1024, maxDurationSeconds = 30 } = {}) {
  const bytes = fs.readFileSync(filePath);
  if (bytes.length < 1024 || bytes.length > maxBytes) throw new Error("AUDIO_SIZE_INVALID");
  let offset = 0;
  if (bytes.subarray(0, 3).toString("ascii") === "ID3") {
    const sizeBytes = bytes.subarray(6, 10);
    if (sizeBytes.length !== 4 || [...sizeBytes].some((value) => value & 0x80)) throw new Error("AUDIO_INVALID");
    const tagSize = (sizeBytes[0] << 21) | (sizeBytes[1] << 14) | (sizeBytes[2] << 7) | sizeBytes[3];
    offset = 10 + tagSize + ((bytes[5] & 0x10) ? 10 : 0);
  }
  let frames = 0;
  let duration = 0;
  for (; offset < bytes.length - 4;) {
    const info = frameInfo(bytes, offset);
    if (!info) { offset += 1; continue; }
    frames += 1;
    duration += info.duration;
    if (duration > maxDurationSeconds) throw new Error("AUDIO_DURATION_LIMIT");
    offset += info.frameLength;
  }
  if (frames < 3 || !duration) throw new Error("AUDIO_INVALID");
  return { size_bytes: bytes.length, duration_ms: Math.round(duration * 1000), checksum_sha256: crypto.createHash("sha256").update(bytes).digest("hex") };
}

function audioUrl(asset) {
  return `/sound-library/${encodeURIComponent(asset.id)}/audio`;
}

module.exports = { SEED_ASSETS, validateMp3, audioUrl };
