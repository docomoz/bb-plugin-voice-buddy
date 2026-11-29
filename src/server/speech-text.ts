import type { VoiceLanguage } from "../shared/protocol.js";

/**
 * Resolves the spoken BCP-47 language ("en-US" | "ru-RU") for a given text chunk
 * or STT hint, honoring explicit configuration and falling back to script detection
 * and the client's browser locale when set to "auto".
 */
export function resolveSpokenLanguage(
  text: string,
  configured: VoiceLanguage,
  clientLocale?: string,
): "en-US" | "ru-RU" {
  if (configured === "en-US" || configured === "ru-RU") {
    return configured;
  }

  const cyrillicCount = (text.match(/[А-Яа-яЁё]/g) ?? []).length;
  const latinCount = (text.match(/[A-Za-z]/g) ?? []).length;

  if (cyrillicCount > 0 && cyrillicCount >= latinCount * 0.25) {
    return "ru-RU";
  }
  if (latinCount > 0) {
    return "en-US";
  }

  return clientLocale?.toLowerCase().startsWith("ru") ? "ru-RU" : "en-US";
}

const ABBREVIATIONS = new Set([
  "т.е",
  "т.д",
  "т.п",
  "т.к",
  "см",
  "стр",
  "рис",
  "табл",
  "г",
  "гг",
  "вв",
  "руб",
  "коп",
  "млн",
  "млрд",
  "тыс",
  "мин",
  "сек",
  "мс",
  "кг",
  "мб",
  "гб",
  "кб",
  "др",
  "пр",
  "напр",
  "e.g",
  "i.e",
  "etc",
  "vs",
  "mr",
  "mrs",
  "ms",
  "dr",
  "prof",
  "st",
  "no",
  "fig",
]);

const FIRST_CHUNK_MIN_CHARS = 32;
const FIRST_CHUNK_COMMA_FALLBACK_CHARS = 110;
const NEXT_CHUNK_MIN_CHARS = 60;
const NEXT_CHUNK_SOFT_MAX_CHARS = 380;
const CHUNK_HARD_MAX_CHARS = 450;

/**
 * Converts a markdown-formatted fragment (outside fenced code blocks) into natural spoken text.
 */
export function sanitizeTextForSpeech(raw: string): string {
  if (!raw) return "";

  let text = raw.replace(/\r\n?/g, "\n");

  // Drop fenced blocks if someone passed a full markdown text directly to sanitizeTextForSpeech
  text = text.replace(/```[\s\S]*?```/g, " ");

  // Remove markdown tables (lines with pipes + separator rows)
  const lines = text.split("\n");
  const filteredLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    const isTableSep = /^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed) && trimmed.includes("-");
    const isTableRow = /^\|.*\|$/.test(trimmed);
    if (isTableSep || isTableRow) {
      continue;
    }
    filteredLines.push(line);
  }
  text = filteredLines.join("\n");

  // Remove markdown images ![alt](url)
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");

  // Convert markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\((?:[^()]+|\([^)]*\))*\)/g, "$1");

  // Replace bare URLs with short domain mention
  text = text.replace(/https?:\/\/([a-zA-Z0-9.-]+)(?:\/[^\s)\]]*)?/g, (_match, host: string) => {
    const cleanHost = host.replace(/^www\./, "");
    return `link to ${cleanHost}`;
  });

  // Remove HTML tags
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<\/?[a-zA-Z][^>]*>/g, " ");

  // Unwrap inline code and shorten deep file paths (>2 segments) to basename
  text = text.replace(/`([^`]+)`/g, (_match, code: string) => shortenPathIfNeeded(code));

  // Shorten bare absolute/relative paths with >=3 segments (e.g. /home/node/foo/server.ts -> server.ts)
  text = text.replace(/(?:^|\s)((?:\/|\.{1,2}\/|[a-zA-Z0-9_.-]+\/){2,}[a-zA-Z0-9_.-]+\.[a-zA-Z0-9]{1,8})(?=[\s,.;:!?)]|$)/g, (match, p: string) => {
    const prefix = match.startsWith(" ") || match.startsWith("\n") ? match[0]! : "";
    return prefix + shortenPathIfNeeded(p);
  });

  // Headings: ### Title -> Title.
  text = text.replace(/^\s{0,3}#{1,6}\s+(.+?)\s*#*$/gm, (_m, title: string) => {
    const t = title.trim();
    return /[.!?…:]$/.test(t) ? t : `${t}.`;
  });

  // Blockquotes & list markers
  text = text.replace(/^\s*>\s?/gm, "");
  text = text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "");

  // Horizontal rules
  text = text.replace(/^\s*[-*_]{3,}\s*$/gm, " ");

  // Bold / italic / strikethrough markers
  text = text.replace(/(\*\*|__|~~)(.*?)\1/g, "$2");
  text = text.replace(/(?<!\w)[*_]([^*_\n]+)[*_](?!\w)/g, "$1");

  // Replace em-dash / decorative arrows / bullets with natural pauses
  text = text.replace(/[→⇒➔➜]/g, ", ");
  text = text.replace(/\s+[—–]\s+/g, ", ");
  text = text.replace(/[•▪▫◦]/g, ", ");

  // Strip decorative emoji and pictographs while keeping Cyrillic, Latin, digits, punctuation
  text = text.replace(
    /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0E}\u{FE0F}\u{200D}]/gu,
    " ",
  );

  // Convert newlines into sentence-friendly spacing
  text = text.replace(/\n{2,}/g, "\n");
  text = text.replace(/[ \t]+/g, " ");
  text = text.replace(/ *\n */g, "\n");
  text = text.replace(/\n+/g, " ");

  // Clean stray spaces before punctuation and duplicate punctuation
  text = text.replace(/\s+([,.;:!?])/g, "$1");
  text = text.replace(/,{2,}/g, ",");
  text = text.replace(/\s{2,}/g, " ");

  return text.trim();
}

function shortenPathIfNeeded(input: string): string {
  const trimmed = input.trim();
  if (!trimmed.includes("/")) return trimmed;
  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length <= 2) return trimmed;
  const last = parts[parts.length - 1];
  return last ?? trimmed;
}

/**
 * Checks whether the dot at `dotIndex` in `text` is a real sentence boundary
 * rather than a decimal, version number, filename/domain, abbreviation, or initial.
 */
function isRealSentenceDot(text: string, dotIndex: number): boolean {
  const prev = dotIndex > 0 ? text[dotIndex - 1]! : "";
  const next = dotIndex + 1 < text.length ? text[dotIndex + 1]! : "";

  // Ellipsis: wait for the last dot
  if (next === ".") return false;

  // Must be followed by whitespace, end-of-string, or closing quote/paren + whitespace
  if (next !== "" && !/[\s"'»)\]]/.test(next)) {
    // e.g. v1.2.3, node.js, docomoz.getbb.app, server.ts
    return false;
  }

  // Decimal/version right before dot followed by digit
  if (/\d/.test(prev) && /\d/.test(next)) {
    return false;
  }

  // Extract token immediately preceding the dot (allowing internal dots like "т.е" or "e.g")
  let start = dotIndex - 1;
  while (start >= 0 && /[A-Za-zА-Яа-яЁё0-9.]/.test(text[start]!)) {
    start--;
  }
  const token = text.slice(start + 1, dotIndex).toLowerCase();

  if (!token) return false;

  // Known abbreviations: т.е., т.д., e.g., см., etc.
  if (ABBREVIATIONS.has(token)) {
    return false;
  }

  // Single-letter initial like "А. С. Пушкин" when next non-space char is uppercase
  if (token.length === 1 && /[a-zа-яё]/i.test(token)) {
    const after = text.slice(dotIndex + 1).trimStart();
    if (after.length > 0 && /[A-ZА-ЯЁ]/.test(after[0]!)) {
      return false;
    }
  }

  return true;
}

/**
 * Splits cleaned spoken text into individual sentences, respecting versions, filenames,
 * abbreviations, and initials.
 */
export function splitSpeechSentences(text: string): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];

  const sentences: string[] = [];
  let start = 0;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    let isBoundary = false;

    if (ch === "!" || ch === "?" || ch === "…" || ch === ";") {
      // Consume repeated !?
      while (i + 1 < cleaned.length && (cleaned[i + 1] === "!" || cleaned[i + 1] === "?")) {
        i++;
      }
      isBoundary = true;
    } else if (ch === ".") {
      if (isRealSentenceDot(cleaned, i)) {
        isBoundary = true;
      }
    }

    if (isBoundary) {
      // Include trailing closing quote/paren if attached
      while (i + 1 < cleaned.length && /["'»)\]]/.test(cleaned[i + 1]!)) {
        i++;
      }
      const piece = cleaned.slice(start, i + 1).trim();
      if (piece) {
        sentences.push(piece);
      }
      start = i + 1;
      while (start < cleaned.length && /\s/.test(cleaned[start]!)) {
        start++;
      }
      i = start - 1;
    }
  }

  const tail = cleaned.slice(start).trim();
  if (tail) {
    sentences.push(tail);
  }

  return sentences;
}

/**
 * Splits a single oversized chunk (> CHUNK_HARD_MAX_CHARS) on comma/space boundaries.
 */
function splitHardLimit(chunk: string, maxLen = CHUNK_HARD_MAX_CHARS): string[] {
  const trimmed = chunk.trim();
  if (trimmed.length <= maxLen) return trimmed ? [trimmed] : [];

  const out: string[] = [];
  let remaining = trimmed;

  while (remaining.length > maxLen) {
    const window = remaining.slice(0, maxLen);
    let cut = Math.max(window.lastIndexOf(", "), window.lastIndexOf(": "));
    if (cut < Math.floor(maxLen * 0.45)) {
      cut = window.lastIndexOf(" ");
    }
    if (cut <= 0) {
      cut = maxLen;
    } else {
      cut += 1; // keep comma/colon or skip space on trim
    }
    const piece = remaining.slice(0, cut).trim();
    if (piece) out.push(piece);
    remaining = remaining.slice(cut).trim();
  }

  if (remaining) out.push(remaining);
  return out;
}

/**
 * Stateful streaming markdown cleaner & sentence chunker for low-latency pipelined TTS.
 */
export class SpeechStreamChunker {
  private readonly onChunk: (chunk: string) => void;
  private emittedCount = 0;

  // Raw line-buffered markdown state (handles fenced ``` blocks and markdown tables across delta boundaries)
  private inFence = false;
  private fenceMarker = "";
  private lineBuffer = "";
  private activeItemId: string | null = null;

  // Cleaned spoken text waiting for sentence boundary / grouping
  private spokenBuffer = "";
  private pendingGroup = "";

  // Track already fed lengths per itemId to avoid duplicate feeding on item/completed
  private readonly fedLengthByItem = new Map<string, number>();

  constructor(onChunk: (chunk: string) => void) {
    this.onChunk = onChunk;
  }

  get totalEmittedChunks(): number {
    return this.emittedCount;
  }

  getFedLength(itemId: string): number {
    return this.fedLengthByItem.get(itemId) ?? 0;
  }

  pushDelta(itemId: string, delta: string): void {
    if (!delta) return;

    if (this.activeItemId !== null && this.activeItemId !== itemId) {
      this.flushCurrentItemInternal();
    }
    this.activeItemId = itemId;

    this.fedLengthByItem.set(itemId, (this.fedLengthByItem.get(itemId) ?? 0) + delta.length);
    this.lineBuffer += delta;
    this.consumeLineBuffer(false);
    this.drainSpokenBuffer(false);
  }

  /**
   * Ensures any missing suffix from `item/completed` is fed and flushes the item's trailing text.
   */
  completeItem(itemId: string, fullText: string): void {
    const alreadyFed = this.fedLengthByItem.get(itemId) ?? 0;
    if (fullText.length > alreadyFed) {
      this.pushDelta(itemId, fullText.slice(alreadyFed));
    }
    this.flushItem(itemId);
  }

  flushItem(itemId: string): void {
    if (this.activeItemId !== itemId && this.lineBuffer === "" && this.spokenBuffer === "" && this.pendingGroup === "") {
      return;
    }
    this.flushCurrentItemInternal();
  }

  flushAll(): void {
    this.flushCurrentItemInternal();
  }

  private flushCurrentItemInternal(): void {
    this.consumeLineBuffer(true);
    this.drainSpokenBuffer(true);
    this.inFence = false;
    this.fenceMarker = "";
    this.activeItemId = null;
  }

  private consumeLineBuffer(isFinal: boolean): void {
    while (true) {
      const nlIdx = this.lineBuffer.indexOf("\n");
      if (nlIdx === -1) break;

      const line = this.lineBuffer.slice(0, nlIdx);
      this.lineBuffer = this.lineBuffer.slice(nlIdx + 1);
      this.processCompletedLine(line);
    }

    if (isFinal) {
      if (this.lineBuffer.length > 0) {
        const tail = this.lineBuffer;
        this.lineBuffer = "";
        this.processCompletedLine(tail);
      }
      return;
    }

    // Streaming fast-path: if we are NOT in a fence and the current partial line
    // is clearly normal prose (not starting a fence/table/heading/link) and already contains
    // a sentence boundary, flush up to the last safe sentence boundary right away!
    if (!this.inFence && this.lineBuffer.length >= FIRST_CHUNK_MIN_CHARS) {
      const trimmedStart = this.lineBuffer.trimStart();
      if (
        !trimmedStart.startsWith("`") &&
        !trimmedStart.startsWith("|") &&
        !trimmedStart.startsWith("#") &&
        !this.hasUnclosedMarkdownConstruct(this.lineBuffer)
      ) {
        const lastSafeIdx = this.findStreamingLineSafeSplit(this.lineBuffer);
        if (lastSafeIdx > 0) {
          const readyPart = this.lineBuffer.slice(0, lastSafeIdx);
          this.lineBuffer = this.lineBuffer.slice(lastSafeIdx);
          this.appendCleanText(sanitizeTextForSpeech(readyPart));
        }
      }
    }
  }

  private hasUnclosedMarkdownConstruct(line: string): boolean {
    const backticks = (line.match(/`/g) ?? []).length;
    if (backticks % 2 === 1) return true;
    const openBrackets = (line.match(/\[/g) ?? []).length;
    const closeBrackets = (line.match(/\]/g) ?? []).length;
    if (openBrackets > closeBrackets) return true;
    // Unclosed markdown link ]( without )
    if (/\]\([^)]*$/.test(line)) return true;
    return false;
  }

  private findStreamingLineSafeSplit(line: string): number {
    // Find rightmost sentence punctuation followed by whitespace
    for (let i = line.length - 2; i >= FIRST_CHUNK_MIN_CHARS - 2; i--) {
      const ch = line[i]!;
      const next = line[i + 1]!;
      if (!/\s/.test(next)) continue;
      if (ch === "!" || ch === "?" || ch === "…" || ch === ";") {
        return i + 2;
      }
      if (ch === "." && isRealSentenceDot(line, i)) {
        return i + 2;
      }
    }
    return -1;
  }

  private processCompletedLine(line: string): void {
    const trimmed = line.trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);

    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!;
      if (!this.inFence) {
        this.inFence = true;
        this.fenceMarker = marker;
      } else if (marker === this.fenceMarker && trimmed.length >= 3 && /^[`~]+$/.test(trimmed)) {
        this.inFence = false;
        this.fenceMarker = "";
      }
      return;
    }

    if (this.inFence) {
      return;
    }

    // Skip markdown table lines
    if (/^\|.*\|$/.test(trimmed) || (/^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed) && trimmed.includes("-"))) {
      return;
    }

    const cleaned = sanitizeTextForSpeech(line);
    if (cleaned) {
      this.appendCleanText(cleaned);
    }
  }

  private appendCleanText(cleaned: string): void {
    if (!cleaned) return;
    if (this.spokenBuffer.length > 0) {
      // Ensure sentence separation if previous line ended without punctuation
      const lastChar = this.spokenBuffer[this.spokenBuffer.length - 1]!;
      if (!/[.!?;:,\s]/.test(lastChar)) {
        this.spokenBuffer += ". ";
      } else {
        this.spokenBuffer += " ";
      }
    }
    this.spokenBuffer += cleaned;
  }

  private drainSpokenBuffer(isFinal: boolean): void {
    const buf = this.spokenBuffer.trim();
    if (!buf) {
      if (isFinal && this.pendingGroup) {
        this.emitWithHardLimit(this.pendingGroup);
        this.pendingGroup = "";
      }
      return;
    }

    if (isFinal) {
      this.spokenBuffer = "";
      const sentences = splitSpeechSentences(buf);
      for (const sentence of sentences) {
        this.pushSentenceToGroup(sentence);
      }
      if (this.pendingGroup) {
        this.emitWithHardLimit(this.pendingGroup);
        this.pendingGroup = "";
      }
      return;
    }

    // Non-final: extract all complete sentences, keeping trailing incomplete fragment in spokenBuffer
    const sentences = splitSpeechSentences(buf);
    const endsWithBoundary = /[.!?…;]["'»)\]]*$/.test(buf);

    let completeCount = endsWithBoundary ? sentences.length : Math.max(0, sentences.length - 1);

    // First-chunk latency optimization: if no chunks emitted yet and single long fragment has comma/colon >= 110 chars
    if (
      this.emittedCount === 0 &&
      completeCount === 0 &&
      this.pendingGroup === "" &&
      buf.length >= FIRST_CHUNK_COMMA_FALLBACK_CHARS
    ) {
      const commaIdx = Math.max(buf.lastIndexOf(", "), buf.lastIndexOf(": "));
      if (commaIdx >= FIRST_CHUNK_MIN_CHARS) {
        const piece = buf.slice(0, commaIdx + 1).trim();
        this.spokenBuffer = buf.slice(commaIdx + 1).trimStart();
        this.emitWithHardLimit(piece);
        return;
      }
    }

    if (completeCount === 0) {
      // Protect against huge run-on text without punctuation
      if (buf.length >= CHUNK_HARD_MAX_CHARS) {
        const parts = splitHardLimit(buf, NEXT_CHUNK_SOFT_MAX_CHARS);
        if (parts.length > 1) {
          const rest = parts.pop()!;
          for (const part of parts) {
            this.pushSentenceToGroup(part);
          }
          this.spokenBuffer = rest;
        }
      }
      return;
    }

    const completed = sentences.slice(0, completeCount);
    const remaining = endsWithBoundary ? "" : sentences[sentences.length - 1] ?? "";
    this.spokenBuffer = remaining;

    for (const sentence of completed) {
      this.pushSentenceToGroup(sentence);
    }
  }

  private pushSentenceToGroup(sentence: string): void {
    const clean = sentence.trim();
    if (!clean) return;

    const minChars = this.emittedCount === 0 ? FIRST_CHUNK_MIN_CHARS : NEXT_CHUNK_MIN_CHARS;

    if (!this.pendingGroup) {
      if (clean.length >= minChars) {
        this.emitWithHardLimit(clean);
      } else {
        this.pendingGroup = clean;
      }
      return;
    }

    const combined = `${this.pendingGroup} ${clean}`;
    if (combined.length > NEXT_CHUNK_SOFT_MAX_CHARS) {
      this.emitWithHardLimit(this.pendingGroup);
      this.pendingGroup = "";
      if (clean.length >= minChars) {
        this.emitWithHardLimit(clean);
      } else {
        this.pendingGroup = clean;
      }
      return;
    }

    this.pendingGroup = combined;
    if (this.pendingGroup.length >= minChars) {
      this.emitWithHardLimit(this.pendingGroup);
      this.pendingGroup = "";
    }
  }

  private emitWithHardLimit(text: string): void {
    const pieces = splitHardLimit(text, CHUNK_HARD_MAX_CHARS);
    for (const piece of pieces) {
      if (!piece) continue;
      this.emittedCount += 1;
      this.onChunk(piece);
    }
  }
}
