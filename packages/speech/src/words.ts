import { polyphonic } from "pinyin-pro";

function sounds(text: string) {
  return polyphonic(text, { type: "array", toneType: "num" }).map((options) =>
    options.length === 1 ? options[0] : undefined,
  );
}

function index(map: Map<string, string>, key: string, word: string) {
  // Ambiguous entries must never turn one saved name into another.
  if (!map.has(key)) map.set(key, word);
  else if (map.get(key) !== word) map.set(key, "");
}

export function vocabulary(words: string[], dropFillers: boolean) {
  const chinese = new Map<string, string>();
  const english = new Map<string, string>();
  const sizes = new Set<number>();
  for (const original of words) {
    const word = original.trim();
    if (/^[\u3400-\u9fff]{3,40}$/.test(word)) {
      const reading = sounds(word);
      if (reading.every(Boolean)) {
        sizes.add(reading.length);
        index(chinese, reading.join("/"), word);
      }
    } else if (/^[a-z][a-z0-9 ]{1,39}$/i.test(word)) {
      index(english, word.replaceAll(" ", "").toLowerCase(), word);
    }
  }
  const lengths = [...sizes].sort((a, b) => b - a);
  function han(run: string) {
    const reading = sounds(run);
    let result = "";
    for (let i = 0; i < run.length; ) {
      let match = "";
      for (const size of lengths) {
        if (i + size > run.length) continue;
        const word = chinese.get(reading.slice(i, i + size).join("/"));
        if (word && [...word].filter((letter, j) => letter !== run[i + j]).length <= 1) {
          match = word;
          break;
        }
      }
      result += match || run[i];
      i += match.length || 1;
    }
    return result;
  }
  function latin(run: string) {
    const terms = run.split(/ +/);
    const result: string[] = [];
    for (let i = 0; i < terms.length; ) {
      let key = "",
        match = "",
        next = i + 1;
      for (let j = i; j < terms.length && key.length < 40; j++) {
        key += terms[j]?.toLowerCase();
        const word = english.get(key);
        if (word) {
          match = word;
          next = j + 1;
        }
      }
      result.push(match || terms[i] || "");
      i = next;
    }
    return result.join(" ");
  }
  return (input: string) => {
    let text = input.trim();
    if (dropFillers)
      text = text.replace(/(^|[，,。！？])\s*(?:[嗯呃]\s*[,，、]\s*)+(?=[\p{L}\p{N}])/gu, "$1");
    if (chinese.size) text = text.replace(/[\u3400-\u9fff]{3,}/g, han);
    if (english.size) text = text.replace(/[a-z0-9]+(?: +[a-z0-9]+)*/gi, latin);
    return text;
  };
}
