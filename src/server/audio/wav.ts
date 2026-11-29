export interface ParsedWavHeader {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  byteRate: number;
  blockAlign: number;
  bitsPerSample: number;
  dataOffset: number;
  dataSize: number;
  durationMs: number;
}

export const WAV_HEADER_SIZE = 44;

function readAscii(bytes: Uint8Array, offset: number, len: number): string {
  let s = "";
  for (let i = 0; i < len; i++) {
    s += String.fromCharCode(bytes[offset + i]!);
  }
  return s;
}

/**
 * Parses a standard RIFF/WAVE header, locating the `fmt ` and `data` chunks.
 * Returns null if the buffer is not a valid PCM WAV container.
 */
export function parseWavHeader(wav: Uint8Array): ParsedWavHeader | null {
  if (wav.byteLength < WAV_HEADER_SIZE) {
    return null;
  }
  if (readAscii(wav, 0, 4) !== "RIFF" || readAscii(wav, 8, 4) !== "WAVE") {
    return null;
  }

  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let byteRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;
  let foundFmt = false;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= wav.byteLength) {
    const chunkId = readAscii(wav, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const chunkDataStart = offset + 8;

    if (chunkId === "fmt ") {
      if (chunkSize < 16 || chunkDataStart + 16 > wav.byteLength) {
        return null;
      }
      audioFormat = view.getUint16(chunkDataStart, true);
      channels = view.getUint16(chunkDataStart + 2, true);
      sampleRate = view.getUint32(chunkDataStart + 4, true);
      byteRate = view.getUint32(chunkDataStart + 8, true);
      blockAlign = view.getUint16(chunkDataStart + 12, true);
      bitsPerSample = view.getUint16(chunkDataStart + 14, true);
      foundFmt = true;
    } else if (chunkId === "data") {
      dataOffset = chunkDataStart;
      dataSize = Math.min(chunkSize, wav.byteLength - chunkDataStart);
      break;
    }

    // Chunks are word-aligned (padded to even size)
    const paddedSize = chunkSize + (chunkSize % 2);
    offset = chunkDataStart + paddedSize;
  }

  if (!foundFmt || dataOffset < 0 || channels === 0 || sampleRate === 0 || byteRate === 0) {
    return null;
  }

  const durationMs = Math.round((dataSize / byteRate) * 1000);

  return {
    audioFormat,
    channels,
    sampleRate,
    byteRate,
    blockAlign,
    bitsPerSample,
    dataOffset,
    dataSize,
    durationMs,
  };
}

/**
 * Validates that a WAV buffer is canonical 16 kHz mono signed 16-bit LE PCM.
 */
export function validateWav16kMono(wav: Uint8Array): ParsedWavHeader {
  const parsed = parseWavHeader(wav);
  if (!parsed) {
    throw new Error("Invalid WAV file: missing RIFF/WAVE header.");
  }
  if (parsed.audioFormat !== 1) {
    throw new Error(`Unsupported WAV format (audioFormat=${parsed.audioFormat}); PCM (1) is required.`);
  }
  if (parsed.channels !== 1) {
    throw new Error(`Expected mono audio (1 channel), got ${parsed.channels} channels.`);
  }
  if (parsed.sampleRate !== 16000) {
    throw new Error(`Expected 16000 Hz sample rate, got ${parsed.sampleRate} Hz.`);
  }
  if (parsed.bitsPerSample !== 16) {
    throw new Error(`Expected 16-bit PCM, got ${parsed.bitsPerSample}-bit.`);
  }
  return parsed;
}

/**
 * Strips the RIFF/WAVE header in O(1) using subarray, returning raw PCM bytes.
 */
export function stripWavHeader(wav: Uint8Array): Uint8Array {
  const parsed = parseWavHeader(wav);
  if (!parsed) {
    throw new Error("Unable to extract PCM: invalid WAV header.");
  }
  return wav.subarray(parsed.dataOffset, parsed.dataOffset + parsed.dataSize);
}

/**
 * Wraps raw signed 16-bit LE PCM bytes into a 44-byte RIFF/WAVE container.
 */
export function wrapPcm16AsWav(
  pcmBytes: Uint8Array,
  sampleRate = 16000,
  channels = 1,
): Uint8Array {
  const bitsPerSample = 16;
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = pcmBytes.byteLength;
  const out = new Uint8Array(WAV_HEADER_SIZE + dataSize);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  // "RIFF"
  out[0] = 0x52;
  out[1] = 0x49;
  out[2] = 0x46;
  out[3] = 0x46;
  view.setUint32(4, 36 + dataSize, true);
  // "WAVE"
  out[8] = 0x57;
  out[9] = 0x41;
  out[10] = 0x56;
  out[11] = 0x45;
  // "fmt "
  out[12] = 0x66;
  out[13] = 0x6d;
  out[14] = 0x74;
  out[15] = 0x20;
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  // "data"
  out[36] = 0x64;
  out[37] = 0x61;
  out[38] = 0x74;
  out[39] = 0x61;
  view.setUint32(40, dataSize, true);
  out.set(pcmBytes, WAV_HEADER_SIZE);

  return out;
}
