import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { JSDOM } from "jsdom";



test("script.js: '+' popover opens downwards ONLY on desktop on main page", async () => {
  const js = await fs.readFile(path.join(process.cwd(), "public/script.js"), "utf8");

  // Build mode intake checks desktop breakpoint
  assert.ok(
    js.includes("window.innerWidth >= 768") && js.includes("renderIntake"),
    "Build intake context popover must check window.innerWidth >= 768"
  );
  assert.ok(
    js.includes('`ask-context-popover${isDesktop ? " is-downwards" : ""}`'),
    "Build intake must set is-downwards conditionally based on desktop"
  );

  // Ask mode checks desktop breakpoint and !isChatActive
  assert.ok(
    js.includes('`ask-context-popover${!isChatActive && isDesktop ? " is-downwards" : ""}`'),
    "Ask context popover must set is-downwards only on desktop when !isChatActive"
  );
  assert.ok(
    js.includes("!isChatActive && typeof window !== \"undefined\" && window.innerWidth >= 768"),
    "drawContextMenu must check both !isChatActive and desktop width"
  );
});
