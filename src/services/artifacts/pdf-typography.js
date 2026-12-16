import { fileURLToPath } from "node:url";

const fontPath = name => fileURLToPath(new URL(`../../assets/fonts/${name}`, import.meta.url));
const fonts = {
  regular: "Inter-Regular.ttf",
  semibold: "Inter-SemiBold.ttf",
  bold: "Inter-Bold.ttf",
  noto: "NotoSans-Regular.ttf",
  arabic: "NotoSansArabic-Regular.ttf",
  hebrew: "NotoSansHebrew-Regular.ttf",
  devanagari: "NotoSansDevanagari-Regular.ttf",
  cjk: "NotoSansCJK-Regular.woff",
  emoji: "NotoEmoji-Regular.woff",
  symbols: "NotoSansSymbols2-Regular.woff",
};
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const rtl = /[\p{Script=Arabic}\p{Script=Hebrew}]/u;
const letter = /\p{Letter}/u;
const digit = /\p{Decimal_Number}/u;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const rtlFeatures = { kern: true };

// Wrap before painting so measurements and pagination use the same shaped text.
export function createPdfTypography(doc) {
  for (const [name, file] of Object.entries(fonts)) doc.registerFont(name, fontPath(file));
  const inter = doc.font("regular")._font.font;
  const fallbackCache = new Map();
  const usedFonts = new Set();
  let noto;
  const hasGlyphs = (font, value) => [...value].every(char => font.hasGlyphForCodePoint(char.codePointAt(0)));

  function fontFor(glyph, weight) {
    if (glyph.length === 1 && glyph.charCodeAt(0) < 128) return weight;
    let fallback = fallbackCache.get(glyph);
    if (fallback === undefined) {
      if (/\p{Script=Arabic}/u.test(glyph)) fallback = "arabic";
      else if (/\p{Script=Hebrew}/u.test(glyph)) fallback = "hebrew";
      else if (/\p{Script_Extensions=Devanagari}/u.test(glyph)) fallback = "devanagari";
      else if (cjk.test(glyph) || /[\u3000-\u303f\uff00-\uffef]/u.test(glyph)) fallback = "cjk";
      else if (hasGlyphs(inter, glyph)) fallback = "";
      else if (/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(glyph)) fallback = "emoji";
      else {
        noto ??= doc.font("noto")._font.font;
        fallback = hasGlyphs(noto, glyph) ? "noto" : "symbols";
      }
      fallbackCache.set(glyph, fallback);
    }
    return fallback || weight;
  }

  function shape(value, style) {
    /** @type {{text: string, font: string, direction: string, features?: typeof rtlFeatures, width?: number}[]} */
    const runs = [];
    const rightToLeft = style.direction === "rtl";
    for (const { segment } of graphemes.segment(value)) {
      const font = fontFor(segment, style.weight);
      const direction = digit.test(segment) ? "ltr" : rtl.test(segment) ? "rtl" : letter.test(segment) ? "ltr" : null;
      const prior = runs.at(-1);
      if (prior && (!direction || prior.direction === direction) && (font === prior.font || !direction && font === style.weight)) prior.text += segment;
      else runs.push({ text: segment, font, direction: direction ?? prior?.direction ?? style.direction });
    }
    if (rightToLeft) runs.reverse();
    let width = 0;
    for (const run of runs) {
      run.features = run.direction === "rtl" ? rtlFeatures : undefined;
      run.width = doc.font(run.font).fontSize(style.size).widthOfString(run.text, { features: run.features });
      width += run.width;
    }
    return { value, runs, width, rightToLeft };
  }

  function wrap(value, width, style) {
    return String(value).replace(/\r\n?/g, "\n").split("\n").flatMap(paragraph => {
      const firstLetter = paragraph.match(/\p{Letter}/u)?.[0] || "";
      const lineStyle = { ...style, direction: rtl.test(firstLetter) ? "rtl" : "ltr" };
      const lines = [];
      let line = "", used = 0, space = "";
      const tokens = paragraph.match(/[^\S\n]+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}][\u3001\u3002\uff01\uff1f]?|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu) || [];
      const spaceWidth = doc.font(style.weight).fontSize(style.size).widthOfString(" ");
      const push = () => {
        lines.push(shape(line, lineStyle));
        line = ""; used = 0; space = "";
      };
      for (const token of tokens) {
        if (/^\s+$/u.test(token)) {
          space = line ? token.replace(/\t/g, "    ") : "";
          continue;
        }
        const measured = shape(token, lineStyle).width;
        if (line && used + space.length * spaceWidth + measured > width - 0.5) push();
        if (measured <= width - 0.5) {
          line += space + token;
          used += space.length * spaceWidth + measured;
        } else {
          // Long identifiers and source URLs fit narrow cells without truncation.
          for (const { segment } of graphemes.segment(token)) {
            const size = shape(segment, lineStyle).width;
            if (line && used + size > width - 0.5) push();
            line += segment;
            used += size;
          }
        }
        space = "";
      }
      if (line || !lines.length) push();
      return lines;
    });
  }

  function paint(line, x, top, width, style, { align = undefined, link = undefined } = {}) {
    const alignment = align || (line.rightToLeft ? "right" : "left");
    let pen = x + (alignment === "right" ? width - line.width : alignment === "center" ? (width - line.width) / 2 : 0);
    // A common baseline keeps Latin and fallback scripts aligned within the same line.
    const baseline = top + (style.leading + style.size * 0.62) / 2;
    const shapedText = line.runs.some(run => run.direction === "rtl" || run.font === "devanagari" || run.font === "emoji");
    if (shapedText) doc.markContent("Span", { actual: line.value });
    for (const run of line.runs) {
      doc.font(run.font).fontSize(style.size).fillColor(style.color);
      usedFonts.add(doc._font);
      doc.text(run.text, pen, baseline, { lineBreak: false, baseline: "alphabetic", features: run.features });
      pen += run.width;
    }
    if (shapedText) doc.endMarkedContent();
    if (link && line.width) doc.link(pen - line.width, top, line.width, style.leading, link);
  }

  function finish() {
    // Fontkit can emit spacing/positioning glyphs with no Unicode sequence.
    // Keep their PDF mappings valid while ActualText preserves the logical line.
    for (const font of usedFonts) {
      for (const [index, sequence] of font.unicode.entries()) {
        if (sequence.length === 0) font.unicode[index] = [0x200b];
      }
    }
  }

  return { wrap, paint, finish };
}
