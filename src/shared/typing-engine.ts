/**
 * Flexible Japanese Romaji + Alphanumeric Passthrough Typing Engine
 *
 * Handles:
 * - Multiple romaji variants (si/shi/ci, tu/tsu, hu/fu, ja/jya/zya, etc.)
 * - Digraph decomposition (e.g. しゃ -> sha, sya, silya, shixya, ...)
 * - Sokuon っ via consonant doubling (っち -> tti/tchi/cci) or explicit ltu/xtu/ltsu/xtsu
 * - Hatsuon ん via nn/xn/n' OR single n when next char is not a vowel, y, n, or end-of-word
 * - Direct alphanumeric & symbol passthrough (e.g. "apiれんけい", "git-commit")
 * - Real-time adaptive romaji guide showing typed + remaining characters
 */

const BASE_KANA_MAP: Record<string, string[]> = {
  あ: ["a"],
  い: ["i", "yi"],
  う: ["u", "wu", "whu"],
  え: ["e"],
  お: ["o"],

  か: ["ka", "ca"],
  き: ["ki"],
  く: ["ku", "cu", "qu"],
  け: ["ke"],
  こ: ["ko", "co"],

  さ: ["sa"],
  し: ["shi", "si", "ci"],
  す: ["su"],
  せ: ["se", "ce"],
  そ: ["so"],

  た: ["ta"],
  ち: ["chi", "ti"],
  つ: ["tsu", "tu"],
  て: ["te"],
  と: ["to"],

  な: ["na"],
  に: ["ni"],
  ぬ: ["nu"],
  ね: ["ne"],
  の: ["no"],

  は: ["ha"],
  ひ: ["hi"],
  ふ: ["fu", "hu"],
  へ: ["he"],
  ほ: ["ho"],

  ま: ["ma"],
  み: ["mi"],
  む: ["mu"],
  め: ["me"],
  も: ["mo"],

  や: ["ya"],
  ゆ: ["yu"],
  よ: ["yo"],

  ら: ["ra"],
  り: ["ri"],
  る: ["ru"],
  れ: ["re"],
  ろ: ["ro"],

  わ: ["wa"],
  を: ["wo"],
  ん: ["nn", "xn", "n'"],

  が: ["ga"],
  ぎ: ["gi"],
  ぐ: ["gu"],
  げ: ["ge"],
  ご: ["go"],

  ざ: ["za"],
  じ: ["ji", "zi"],
  ず: ["zu"],
  ぜ: ["ze"],
  ぞ: ["zo"],

  だ: ["da"],
  ぢ: ["di"],
  づ: ["du"],
  で: ["de"],
  ど: ["do"],

  ば: ["ba"],
  び: ["bi"],
  ぶ: ["bu"],
  べ: ["be"],
  ぼ: ["bo"],

  ぱ: ["pa"],
  ぴ: ["pi"],
  ぷ: ["pu"],
  ぺ: ["pe"],
  ぽ: ["po"],

  ぁ: ["la", "xa"],
  ぃ: ["li", "xi", "lyi", "xyi"],
  ぅ: ["lu", "xu"],
  ぇ: ["le", "xe", "lye", "xye"],
  ぉ: ["lo", "xo"],
  ゃ: ["lya", "xya"],
  ゅ: ["lyu", "xyu"],
  ょ: ["lyo", "xyo"],
  っ: ["ltu", "xtu", "ltsu", "xtsu"],
  ゎ: ["lwa", "xwa"],
  ゔ: ["vu"],

  ー: ["-"],
  "、": [","],
  "。": ["."],
  "・": ["/"],
};

const DIGRAPH_KANA_MAP: Record<string, string[]> = {
  きゃ: ["kya"],
  きゅ: ["kyu"],
  きょ: ["kyo"],
  きぃ: ["kyi"],
  きぇ: ["kye"],

  しゃ: ["sha", "sya"],
  しゅ: ["shu", "syu"],
  しょ: ["sho", "syo"],
  しぃ: ["syi"],
  しぇ: ["she", "sye"],

  ちゃ: ["cha", "tya", "cya"],
  ちゅ: ["chu", "tyu", "cyu"],
  ちょ: ["cho", "tyo", "cyo"],
  ちぃ: ["tyi", "cyi"],
  ちぇ: ["che", "tye", "cye"],

  にゃ: ["nya"],
  にゅ: ["nyu"],
  にょ: ["nyo"],
  にぃ: ["nyi"],
  にぇ: ["nye"],

  ひゃ: ["hya"],
  ひゅ: ["hyu"],
  ひょ: ["hyo"],
  ひぃ: ["hyi"],
  ひぇ: ["hye"],

  みゃ: ["mya"],
  みゅ: ["myu"],
  みょ: ["myo"],
  みぃ: ["myi"],
  みぇ: ["mye"],

  りゃ: ["rya"],
  りゅ: ["ryu"],
  りょ: ["ryo"],
  りぃ: ["ryi"],
  りぇ: ["rye"],

  ぎゃ: ["gya"],
  ぎゅ: ["gyu"],
  ぎょ: ["gyo"],
  ぎぃ: ["gyi"],
  ぎぇ: ["gye"],

  じゃ: ["ja", "jya", "zya"],
  じゅ: ["ju", "jyu", "zyu"],
  じょ: ["jo", "jyo", "zyo"],
  じぃ: ["jyi", "zyi"],
  じぇ: ["je", "jye", "zye"],

  ぢゃ: ["dya"],
  ぢゅ: ["dyu"],
  ぢょ: ["dyo"],
  ぢぃ: ["dyi"],
  ぢぇ: ["dye"],

  びゃ: ["bya"],
  びゅ: ["byu"],
  びょ: ["byo"],
  びぃ: ["byi"],
  びぇ: ["bye"],

  ぴゃ: ["pya"],
  ぴゅ: ["pyu"],
  ぴょ: ["pyo"],
  ぴぃ: ["pyi"],
  ぴぇ: ["pye"],

  ふぁ: ["fa", "fwa"],
  ふぃ: ["fi", "fyi", "fwi"],
  ふぇ: ["fe", "fye", "fwe"],
  ふぉ: ["fo", "fwo"],
  ふゃ: ["fya"],
  ふゅ: ["fyu"],
  ふょ: ["fyo"],

  てぃ: ["thi"],
  てぇ: ["the"],
  てゃ: ["tha"],
  てゅ: ["thu"],
  てょ: ["tho"],

  でぃ: ["dhi"],
  でぇ: ["dhe"],
  でゃ: ["dha"],
  でゅ: ["dhu"],
  でょ: ["dho"],

  とぅ: ["twu"],
  どぅ: ["dwu"],

  うぃ: ["wi", "whi"],
  うぇ: ["we", "whe"],
  うぉ: ["who"],

  くぁ: ["qa", "kwa"],
  くぃ: ["qi", "kwi"],
  くぇ: ["qe", "kwe"],
  くぉ: ["qo", "kwo"],

  ぐぁ: ["gwa"],
  ぐぃ: ["gwi"],
  ぐぇ: ["gwe"],
  ぐぉ: ["gwo"],

  つぁ: ["tsa"],
  つぃ: ["tsi"],
  つぇ: ["tse"],
  つぉ: ["tso"],

  ゔぁ: ["va"],
  ゔぃ: ["vi", "vyi"],
  ゔぇ: ["ve", "vye"],
  ゔぉ: ["vo"],
  ゔゃ: ["vya"],
  ゔゅ: ["vyu"],
  ゔょ: ["vyo"],

  いぇ: ["ye"],
};

const DOUBLEABLE_CONSONANTS = new Set([
  "b",
  "c",
  "d",
  "f",
  "g",
  "h",
  "j",
  "k",
  "l",
  "m",
  "p",
  "q",
  "r",
  "s",
  "t",
  "v",
  "w",
  "x",
  "y",
  "z",
]);

const SINGLE_N_BLOCKED_NEXT_FIRST_CHARS = new Set(["a", "i", "u", "e", "o", "y", "n"]);

/**
 * Normalize reading string (katakana -> hiragana, full-width ASCII -> half-width).
 */
export function normalizeReading(input: string): string {
  let out = "";
  for (const ch of input.trim()) {
    const code = ch.charCodeAt(0);
    // Katakana ァ-ヶ (0x30A1 - 0x30F6) -> Hiragana ぁ-ゖ (0x3041 - 0x3096)
    if (code >= 0x30a1 && code <= 0x30f6) {
      out += String.fromCharCode(code - 0x60);
    } else if (code === 0x30f4) {
      // ヴ -> ゔ
      out += "ゔ";
    } else if (code >= 0xff01 && code <= 0xff5e) {
      // Full-width ASCII -> half-width
      out += String.fromCharCode(code - 0xfee0);
    } else if (code === 0x3000) {
      out += " ";
    } else {
      out += ch;
    }
  }
  return out;
}

interface Candidate {
  /** Number of characters in `reading` consumed by this unit */
  consumeLen: number;
  /** Full romaji string for this unit */
  romaji: string;
}

function getBaseOptionsForChar(ch: string): string[] {
  const mapped = BASE_KANA_MAP[ch];
  if (mapped) return mapped;
  // Direct alphanumeric / ASCII passthrough
  return [ch.toLowerCase()];
}

function getCandidatesAt(reading: string, pos: number): Candidate[] {
  if (pos >= reading.length) return [];

  const results: Candidate[] = [];
  const seen = new Set<string>();
  const add = (consumeLen: number, romaji: string) => {
    const key = `${consumeLen}:${romaji}`;
    if (!seen.has(key)) {
      seen.add(key);
      results.push({ consumeLen, romaji });
    }
  };

  const ch = reading[pos];
  const pair = reading.slice(pos, pos + 2);

  // 1. Sokuon っ: can double the leading consonant of the following token
  if (ch === "っ" && pos + 1 < reading.length) {
    const nextCandidates = getCandidatesAt(reading, pos + 1);
    for (const nc of nextCandidates) {
      const first = nc.romaji[0];
      if (first && DOUBLEABLE_CONSONANTS.has(first)) {
        add(1 + nc.consumeLen, first + nc.romaji);
      }
    }
    // Also allow explicit ltu / xtu / ltsu / xtsu
    for (const r of BASE_KANA_MAP["っ"]) {
      add(1, r);
    }
    return results;
  }

  // 2. Hatsuon ん: single "n" is allowed before next candidate whose first char is not a/i/u/e/o/y/n
  if (ch === "ん") {
    if (pos + 1 < reading.length) {
      const nextCandidates = getCandidatesAt(reading, pos + 1);
      // Preferred guide order: single "n" + next (if valid), then "nn"
      let canSingleN = false;
      for (const nc of nextCandidates) {
        const first = nc.romaji[0];
        if (first && !SINGLE_N_BLOCKED_NEXT_FIRST_CHARS.has(first)) {
          canSingleN = true;
          add(1 + nc.consumeLen, "n" + nc.romaji);
        }
      }
      if (!canSingleN) {
        for (const r of BASE_KANA_MAP["ん"]) {
          add(1, r);
        }
      } else {
        for (const r of BASE_KANA_MAP["ん"]) {
          add(1, r);
        }
      }
    } else {
      // End of word: must type nn, xn, or n'
      for (const r of BASE_KANA_MAP["ん"]) {
        add(1, r);
      }
    }
    return results;
  }

  // 3. Digraphs (e.g. しゃ -> sha, sya) + decomposed fallback (し + ゃ)
  if (pair.length === 2 && DIGRAPH_KANA_MAP[pair]) {
    for (const r of DIGRAPH_KANA_MAP[pair]) {
      add(2, r);
    }
    // Also allow typing the first kana alone so the small kana follows (e.g. si + lya)
    for (const r of getBaseOptionsForChar(ch)) {
      add(1, r);
    }
    return results;
  }

  // 4. Single kana or ASCII character
  for (const r of getBaseOptionsForChar(ch)) {
    add(1, r);
  }
  return results;
}

/**
 * Compute default remaining romaji guide starting from `pos` in `reading`.
 */
function buildDefaultGuide(reading: string, startPos: number): string {
  let pos = startPos;
  let guide = "";
  while (pos < reading.length) {
    const cands = getCandidatesAt(reading, pos);
    if (cands.length === 0) break;
    const best = cands[0];
    guide += best.romaji;
    pos += best.consumeLen;
  }
  return guide;
}

export interface KeyInputResult {
  accepted: boolean;
  wordCompleted: boolean;
  expectedKey: string;
}

export interface TypingDisplayState {
  reading: string;
  kanaIndex: number;
  typedRomaji: string;
  remainingRomaji: string;
  isCompleted: boolean;
}

export interface DigitAlternative {
  digits: string;
  consumeLen: number;
}

export class JapaneseTypingEngine {
  private readonly reading: string;
  private pos = 0;
  private buffer = "";
  private typedRomaji = "";
  private activeCandidates: Candidate[] = [];

  private readonly numbers?: ReadonlyMap<number, DigitAlternative>;

  constructor(rawReading: string, numbers?: ReadonlyMap<number, DigitAlternative>) {
    this.numbers = numbers;
    this.reading = normalizeReading(rawReading);
    this.activeCandidates = this.candidatesAt(0);
  }

  private candidatesAt(pos: number) {
    const candidates = getCandidatesAt(this.reading, pos);
    // Append shortcuts after the ordinary spellings to preserve the default guide.
    const number = this.numbers?.get(pos);
    if (number) candidates.push({ romaji: number.digits, consumeLen: number.consumeLen });
    const afterN = this.reading[pos] === "ん" && this.numbers?.get(pos + 1);
    if (afterN) candidates.push({ romaji: "n" + afterN.digits, consumeLen: 1 + afterN.consumeLen });
    return candidates;
  }

  public isCompleted(): boolean {
    return this.pos >= this.reading.length;
  }

  /**
   * Process a single printable key character.
   */
  public inputKey(rawKey: string): KeyInputResult {
    if (this.isCompleted()) {
      return { accepted: false, wordCompleted: true, expectedKey: "" };
    }

    const key = /^[０-９]$/.test(rawKey) ? rawKey.normalize("NFKC") : rawKey.toLowerCase();
    const nextBuf = this.buffer + key;
    const matching = this.activeCandidates.filter((c) => c.romaji.startsWith(nextBuf));

    if (matching.length === 0) {
      const expected = this.getDisplayState().remainingRomaji[0] ?? "";
      return { accepted: false, wordCompleted: false, expectedKey: expected };
    }

    this.typedRomaji += key;
    this.buffer = nextBuf;

    // Check if any matching candidate is completely finished
    const exactMatch = matching.find((c) => c.romaji === nextBuf);
    if (exactMatch) {
      // Wait: what if `nextBuf` is an exact match for a shorter candidate AND a prefix of a longer candidate?
      // Example: on "んか", `nn` is exact (consume 1) and never a prefix of `nka`.
      // On "んか", `n` is a prefix of BOTH `nka` (consume 2) and `nn` (consume 1), neither is exact at length 1.
      // On "しゃ", `si` is exact (consume 1) while `sha` does not start with `si`.
      // Therefore an exact match always unambiguously commits `exactMatch.consumeLen`!
      this.pos += exactMatch.consumeLen;
      this.buffer = "";
      this.activeCandidates = this.candidatesAt(this.pos);
    } else {
      this.activeCandidates = matching;
    }

    return {
      accepted: true,
      wordCompleted: this.isCompleted(),
      expectedKey: this.getDisplayState().remainingRomaji[0] ?? "",
    };
  }

  public getDisplayState(): TypingDisplayState {
    if (this.isCompleted()) {
      return {
        reading: this.reading,
        kanaIndex: this.reading.length,
        typedRomaji: this.typedRomaji,
        remainingRomaji: "",
        isCompleted: true,
      };
    }

    const primary = this.activeCandidates[0];
    const currentRemaining = primary ? primary.romaji.slice(this.buffer.length) : "";
    const afterPos = primary ? this.pos + primary.consumeLen : this.pos;
    const tailGuide = buildDefaultGuide(this.reading, afterPos);

    return {
      reading: this.reading,
      kanaIndex: this.pos,
      typedRomaji: this.typedRomaji,
      remainingRomaji: currentRemaining + tailGuide,
      isCompleted: false,
    };
  }
}

/**
 * Exact minimum and maximum keystrokes achievable by `JapaneseTypingEngine` for a reading.
 */
export function estimateKeystrokeBounds(rawReading: string): { min: number; max: number } {
  const reading = normalizeReading(rawReading);
  const len = reading.length;
  if (len === 0) return { min: 0, max: 0 };

  const minDp = new Array<number>(len + 1).fill(Infinity);
  const maxDp = new Array<number>(len + 1).fill(0);
  minDp[len] = 0;

  for (let pos = len - 1; pos >= 0; pos--) {
    const cands = getCandidatesAt(reading, pos);
    for (const cand of cands) {
      const next = Math.min(len, pos + cand.consumeLen);
      const nextMin = minDp[next];
      if (Number.isFinite(nextMin)) {
        minDp[pos] = Math.min(minDp[pos], cand.romaji.length + nextMin);
      }
      maxDp[pos] = Math.max(maxDp[pos], cand.romaji.length + maxDp[next]);
    }
  }

  return {
    min: Number.isFinite(minDp[0]) ? minDp[0] : 0,
    max: maxDp[0],
  };
}

/**
 * Count the minimum keystrokes needed to type a reading (used by server sanity validation).
 */
export function estimateMinKeystrokes(rawReading: string): number {
  return estimateKeystrokeBounds(rawReading).min;
}
