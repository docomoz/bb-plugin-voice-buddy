import { describe, expect, it } from "vitest";
import {
  SpeechStreamChunker,
  resolveSpokenLanguage,
  sanitizeTextForSpeech,
  splitSpeechSentences,
} from "../../src/server/speech-text.js";

describe("server/speech-text", () => {
  it("sanitizes markdown links, tables, deep paths, and emojis", () => {
    const input = [
      "### Итоги проверки 🚀",
      "",
      "Я посмотрел [документацию](https://example.com/docs/api) и файл `/home/node/repo/src/server/voice.ts`.",
      "",
      "| Поле | Значение |",
      "| --- | --- |",
      "| CPU | 4 |",
      "",
      "**Готово** — можно запускать.",
    ].join("\n");

    const clean = sanitizeTextForSpeech(input);
    expect(clean).toContain("Итоги проверки.");
    expect(clean).toContain("документацию");
    expect(clean).not.toContain("https://example.com");
    expect(clean).toContain("voice.ts");
    expect(clean).not.toContain("/home/node/repo");
    expect(clean).not.toContain("| CPU |");
    expect(clean).not.toContain("**");
    expect(clean).not.toContain("🚀");
  });

  it("preserves dots inside versions, domains, filenames, and Russian/English abbreviations", () => {
    const text =
      "Обновили пакет до v1.2.3 в server.ts, т.е. на docomoz.getbb.app всё работает. Проверь т.д. и e.g. логи!";
    const sentences = splitSpeechSentences(text);
    expect(sentences).toEqual([
      "Обновили пакет до v1.2.3 в server.ts, т.е. на docomoz.getbb.app всё работает.",
      "Проверь т.д. и e.g. логи!",
    ]);
  });

  it("streams chunks smoothly while skipping fenced code and ui blocks", () => {
    const chunks: string[] = [];
    const chunker = new SpeechStreamChunker((c) => chunks.push(c));

    const streamedText = [
      "Я проверил конфигурацию плагина, всё выглядит отлично и готово к запуску!\n",
      "```ts\n",
      "const secret = 'should never be spoken';\n",
      "console.log(secret);\n",
      "```\n",
      "```ui\n",
      "Card('Hidden', [Metric('A', 1)])\n",
      "```\n",
      "Теперь можно протестировать голос в настройках и проверить задержку ответа.",
    ].join("");

    // Feed in small streaming deltas (5 chars at a time)
    for (let i = 0; i < streamedText.length; i += 5) {
      chunker.pushDelta("msg-1", streamedText.slice(i, i + 5));
    }
    chunker.flushItem("msg-1");

    expect(chunks.length).toBeGreaterThanOrEqual(2);
    const joined = chunks.join(" ");
    expect(joined).toContain("проверил конфигурацию плагина");
    expect(joined).toContain("протестировать голос");
    expect(joined).not.toContain("should never be spoken");
    expect(joined).not.toContain("Card(");
  });

  it("groups very short follow-up sentences and avoids duplicating already-fed text on completeItem", () => {
    const chunks: string[] = [];
    const chunker = new SpeechStreamChunker((c) => chunks.push(c));
    const full =
      "Первый чанк достаточно длинный, чтобы стартовать сразу. Ок. Да. Вот ещё одно короткое предложение для склейки.";

    chunker.pushDelta("m1", full.slice(0, 60));
    chunker.completeItem("m1", full);

    expect(chunks[0]).toContain("Первый чанк достаточно длинный");
    const joined = chunks.join(" ");
    expect(joined.match(/Первый чанк/g)?.length).toBe(1);
    expect(joined).toContain("Ок. Да.");
  });

  it("auto-detects en-US and ru-RU accurately from text script and clientLocale", () => {
    expect(resolveSpokenLanguage("Hello! Your build is green.", "auto")).toBe("en-US");
    expect(resolveSpokenLanguage("Привет! Сборка зелёная.", "auto")).toBe("ru-RU");
    expect(resolveSpokenLanguage("Запусти npm run typecheck и vitest", "auto")).toBe("ru-RU");
    expect(resolveSpokenLanguage("12345", "auto", "ru-RU")).toBe("ru-RU");
    expect(resolveSpokenLanguage("12345", "auto", "en-GB")).toBe("en-US");
    expect(resolveSpokenLanguage("Привет", "en-US")).toBe("en-US");
    expect(resolveSpokenLanguage("Hello", "ru-RU")).toBe("ru-RU");
  });
});
