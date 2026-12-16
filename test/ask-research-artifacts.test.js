import test from "node:test";
import { t } from "../public/i18n.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

test("1. Markdown Fixes: Clean asterisk syntax and correct numbered list (<ol>) sequential parsing", async () => {
  const scriptContent = await fs.readFile(path.join(rootDir, "public/script.js"), "utf8");
  const styleContent = await fs.readFile(path.join(rootDir, "public/style.css"), "utf8");

  // Extract cleanMarkdownFormatting from script.js and run in isolation
  const fnMatch = scriptContent.match(/function cleanMarkdownFormatting\([\s\S]*?\n\}/);
  assert.ok(fnMatch, "cleanMarkdownFormatting must be defined in script.js");
  const cleanMarkdownFormatting = new Function(`${fnMatch[0]}; return cleanMarkdownFormatting;`)();

  // Test case A: "matters**:" broken punctuation collision
  const fixed1 = cleanMarkdownFormatting("1. Why it matters**: This is critical.");
  assert.equal(fixed1, "1. **Why it matters**: This is critical.");

  const fixed2 = cleanMarkdownFormatting("Here is what matters**: important finding.");
  assert.equal(fixed2, "**Here is what matters**: important finding.");

  // Test case B: "**matters:" missing closing asterisk before colon
  const fixed3 = cleanMarkdownFormatting("1. **Why it matters: Detailed note.");
  assert.equal(fixed3, "1. **Why it matters**: Detailed note.");

  // Test case C: Azerbaijani unicode characters in phrases
  const fixedAz = cleanMarkdownFormatting("Əsas nəticələr**: Bazar payı artır.");
  assert.equal(fixedAz, "**Əsas nəticələr**: Bazar payı artır.");

  // Test case D: Valid markdown **text**: must not be corrupted
  const validBold = cleanMarkdownFormatting("This is **already valid**: no changes needed.");
  assert.equal(validBold, "This is **already valid**: no changes needed.");

  // Test case E: CSS list styling ensures continuous 1, 2, 3 numbering
  assert.match(
    styleContent,
    /\.ask-rich-text ol,\s*\.ask-research-markdown ol,\s*\.prose ol\s*\{[\s\S]*?list-style-type:\s*decimal !important;/,
    "CSS must enforce list-style-type: decimal !important on ordered lists"
  );
  assert.match(
    styleContent,
    /\.ask-rich-text ol,\s*\.ask-research-markdown ol,\s*\.prose ol\s*\{[\s\S]*?counter-reset:\s*none !important;/,
    "CSS must prevent counter-reset on ordered lists"
  );
  assert.match(
    styleContent,
    /\.ask-rich-text ol > li,\s*\.ask-research-markdown ol > li,\s*\.prose ol > li\s*\{[\s\S]*?display:\s*list-item !important;/,
    "CSS must enforce display: list-item !important on ordered list items"
  );
});
