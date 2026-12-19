import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { t as translate } from "../public/i18n.js";

const source = await readFile(new URL("../public/script.js", import.meta.url), "utf8");
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));

function harness(t, { guest = false, lang = "en" } = {}) {
  const { window } = new JSDOM('<main></main><button id="mobileChatModelButton"></button><div id="mobileModelSheetOverlay" hidden></div>', {
    url: "https://helmer.local", runScripts: "outside-only", pretendToBeVisual: true,
  });
  t.after(() => window.close());
  window.t = (key, params, targetLang = lang) => translate(key, params, targetLang);
  window.eval(`
    ${section("function element(", "function setStatus(")}
    ${section("let currentAskThinking", "let activeProfileMenu")}
    ${section("function isIdentityStale(", "function connectToResearchJobStream(")}
    ${section("function createAskRequestOperation(", "// Shared by Ask send")}
    const mobileChatModelButton = document.querySelector("#mobileChatModelButton");
    const GUEST_RESTRICTION_NOTICES = { thinking: "Thinking requires registration" };
    const requests = [];
    const notices = [];
    function openGuestRestrictionModal(notice) { notices.push(notice); }
    function closeMobileBottomSheet() {}
    function closeMobileModelSheet() {}
    function attachSwipeDownToClose() {}
    function render() { draw(); }
    function cancelBuildEstimate() {}
    function getLanguage() { return "${lang}"; }
    function isModelImprovementActive() { return false; }
    function fetch(url, { body }) { requests.push({ url, ...JSON.parse(body) }); }
    let state;
    function mount() {
      state = {
        ${section("  askThinkingLevel: (() =>", '  buildModel: "auto",')}
        currentUser: ${guest ? "null" : '{ id: "member" }'},
        askModel: "auto",
        buildModel: "auto",
        buildFasterThinkingLevel: "medium",
      };
      ${section("currentAskThinking = state.askThinkingEnabled", "\n")}
      return draw();
    }
    function draw() {
      const picker = createAskModelSelector(true);
      const buildPicker = createBuildModelSelector(true);
      document.querySelector("main").replaceChildren(
        picker, buildPicker, createMobileEffortTrigger("ask", true), createMobileEffortTrigger("build", true),
      );
      return { picker, buildPicker };
    }
    function submit() {
      const retryOperation = null;
      const splitRef = undefined;
      ${section("  const chosenModel = retryOperation?.model", "\n")}
      const pluginIds = [];
      const artifactId = null;
      const sanitizeAskMessageForApi = (message) => message;
      state.askMessages = [{ role: "user", content: "Hello" }, { role: "assistant", content: "" }];
      ${section("  const apiThinkingLevel =", "  stopAskRunPolling();\n  activeAskRunMeta")}
      askOperation.send();
    }
    window.sliderTest = { mount, draw, openMobileModelSheet, submit, requests, notices, createAskRequestOperation, switchChat(chatId) {
      adoptDraftAskSearchOverride(chatId);
      state.askChatId = chatId;
      const picker = createAskModelSelector(true);
      document.querySelector("main").replaceChildren(picker);
      return picker;
    } };
  `);
  return window;
}

function press(window, slider, key) {
  slider.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

test("Ask effort uses a minimalist submenu with checkmark, short descriptions, and localized EN/AZ labels", (t) => {
  const window = harness(t);
  const { mount, submit, requests } = window.sliderTest;
  const { picker } = mount();
  const trigger = picker.querySelector(".ask-effort-trigger");
  const submenu = picker.querySelector('.ask-effort-submenu[role="radiogroup"]');
  assert.ok(trigger);
  assert.ok(submenu);
  assert.equal(picker.querySelector('[role="slider"]'), null);
  assert.equal(picker.querySelector(".ask-performance-hints"), null);
  assert.equal(picker.querySelector(".ask-performance-thumb"), null);
  assert.equal(picker.querySelector(".ask-performance-tick"), null);
  assert.equal(submenu.hidden, true);
  assert.equal(submenu.inert, true);
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.ok(trigger.querySelector(".ask-effort-chevron svg"));
  trigger.click();
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.equal(submenu.hidden, false);
  assert.equal(submenu.inert, false);
  assert.deepEqual(Array.from(submenu.querySelectorAll(".ask-effort-option-label"), (el) => el.textContent), ["Instant", "Fast", "Balanced", "Deep"]);
  assert.equal(submenu.querySelectorAll(".ask-effort-option-desc").length, 4);
  assert.equal(submenu.querySelector('[aria-checked="true"]').dataset.effortValue, "low");
  assert.ok(submenu.querySelector('[data-effort-value="low"] .ask-effort-option-check svg'));
  assert.equal(submenu.querySelector('[data-effort-value="high"] .ask-effort-option-check svg'), null);
  submit();
  assert.equal(requests.pop().thinkingLevel, undefined);

  for (const [effort, label] of [
    ["high", "Deep"], ["medium", "Balanced"], ["low", "Fast"], ["none", "Instant"],
  ]) {
    trigger.click();
    submenu.querySelector(`[data-effort-value="${effort}"]`).click();
    assert.equal(submenu.hidden, true);
    assert.equal(submenu.querySelector('[aria-checked="true"]').dataset.effortValue, effort);
    assert.equal(picker.querySelector(".ask-performance-value").textContent, label);
    assert.equal(picker.querySelector(".ask-model-name-primary").textContent, "Ask");
    assert.equal(picker.querySelector(".ask-model-name-effort").textContent.trim(), label);
    assert.equal(window.localStorage.getItem("helmer_ask_thinking_level"), effort);
    assert.equal(requests.length, 0);
    submit();
    const payload = requests.pop();
    assert.equal(payload.url, "/api/ask");
    assert.equal(payload.model, "gpt-6.1-terra");
    assert.equal(payload.thinkingLevel, effort);
  }

  const restored = mount().picker.querySelector('.ask-effort-submenu [aria-checked="true"]');
  assert.equal(restored.dataset.effortValue, "none");
  assert.equal(restored.querySelector(".ask-effort-option-label").textContent, "Instant");
  submit();
  assert.equal(requests.pop().thinkingLevel, "none");

  const azWindow = harness(t, { lang: "az" });
  const azSubmenu = azWindow.sliderTest.mount().picker.querySelector(".ask-effort-submenu");
  assert.deepEqual(
    Array.from(azSubmenu.querySelectorAll(".ask-effort-option-label"), (el) => el.textContent),
    ["Ani", "Sürətli", "Balanslı", "Dərin düşüncə"]
  );
  assert.deepEqual(
    Array.from(azSubmenu.querySelectorAll(".ask-effort-option-desc"), (el) => el.textContent),
    ["Ən sürətli cavab", "Sürətli və qənaətcil", "Balanslı dərinlik", "Daha ətraflı təhlil"]
  );
  assert.equal(azWindow.document.querySelector(".ask-performance-hints"), null);
});

test("mobile Ask keeps effort in sync and both explicit models are selectable on desktop and mobile", (t) => {
  const window = harness(t);
  const { mount, draw, openMobileModelSheet, submit, requests } = window.sliderTest;
  const { picker, buildPicker } = mount();
  const effortLabel = (mode) => window.document.querySelector(`.mobile-effort-trigger[data-effort-mode="${mode}"]`);
  assert.equal(effortLabel("ask").textContent, "Fast");
  assert.equal(effortLabel("build").textContent, "Auto");
  effortLabel("ask").click();
  const overlay = window.document.querySelector("#mobileModelSheetOverlay");
  const mobileSubmenu = overlay.querySelector('.ask-effort-submenu[role="radiogroup"]');
  mobileSubmenu.querySelector('[data-effort-value="medium"]').click();
  assert.equal(effortLabel("ask").textContent, "Balanced");
  assert.equal(picker.querySelector('.ask-effort-submenu [aria-checked="true"]').dataset.effortValue, "medium");
  assert.equal(picker.querySelector(".ask-model-name-primary").textContent, "Ask");
  assert.equal(picker.querySelector(".ask-model-name-effort").textContent.trim(), "Balanced");
  assert.ok(overlay.querySelector(".ask-search-toggle-card"));
  openMobileModelSheet();
  assert.equal(overlay.querySelector('.ask-effort-submenu [aria-checked="true"]').dataset.effortValue, "medium");

  for (const askPicker of [picker, overlay]) {
    const sol = askPicker.querySelector('[data-model="gpt-6.2-sol"]');
    const helium = askPicker.querySelector('[data-model="gemini-helium"]');
    const effort = askPicker.querySelector(".ask-performance-slider");
    const trigger = effort.querySelector(".ask-effort-trigger");
    const submenu = effort.querySelector(".ask-effort-submenu");
    const advanced = askPicker.querySelector(".ask-advanced-settings");
    assert.equal(sol.nextElementSibling, helium);
    assert.equal(helium.nextElementSibling, effort);
    assert.equal(helium.disabled, false);
    assert.match(helium.textContent, /Gemini Helium/);
    assert.equal(effort.nextElementSibling, advanced);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(submenu.inert, true);
    trigger.click();
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    assert.equal(advanced.open, false);
    advanced.open = true;
    trigger.click();
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(advanced.open, true);
    assert.equal(sol.disabled, false);
    assert.match(sol.textContent, /GPT-6\.2 Sol/);
  }
  overlay.querySelector('[data-model="gpt-6.2-sol"]').click();
  const solPicker = draw().picker;
  assert.equal(solPicker.querySelector(".ask-model-name-primary").textContent, "GPT-6.2 Sol");
  assert.equal(solPicker.querySelector(".ask-model-name-effort").textContent.trim(), "Balanced");
  assert.equal(solPicker.querySelectorAll(".ask-effort-option").length, 3);
  assert.equal(solPicker.querySelector('[data-effort-value="none"]'), null);
  solPicker.querySelector('[data-effort-value="low"]').click();
  assert.equal(solPicker.querySelector('.ask-effort-submenu [aria-checked="true"]').dataset.effortValue, "low");
  submit();
  assert.equal(requests.pop().model, "gpt-6.2-sol");

  effortLabel("build").click();
  assert.equal(overlay.querySelector('[role="slider"]'), null);
  assert.equal(overlay.querySelectorAll(".ask-thinking-pill-btn").length, 0);
  for (const buildMenu of [buildPicker, overlay]) {
    const neon = buildMenu.querySelector('[data-model="gemini-4-neon"]');
    assert.equal(neon.disabled, true);
    assert.match(neon.textContent, /Gemini 4 Neon/);
    neon.click();
    neon.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    assert.equal(window.localStorage.getItem("helmer_build_model"), null);
    assert.equal(neon.getAttribute("aria-pressed"), "false");
    const astra = buildMenu.querySelector('[data-model="gpt-6.3-astra"]');
    assert.equal(astra.disabled, false);
    assert.match(astra.textContent, /GPT-6\.3 Astra/);
  }
  overlay.querySelector('[data-model="gpt-6.3-astra"]').click();
  const selectedBuild = draw().buildPicker;
  assert.equal(selectedBuild.querySelector(".ask-model-name").textContent, "GPT-6.3 Astra");
  assert.equal(selectedBuild.querySelector('.build-effort-control [aria-checked="true"]').dataset.effortValue, "medium");
  assert.equal(effortLabel("build").textContent, "Medium");
  effortLabel("build").click();
  overlay.querySelector('[data-effort-value="high"]').click();
  assert.equal(effortLabel("build").textContent, "High");
  overlay.querySelector('[data-effort-value="xhigh"]').click();
  assert.equal(effortLabel("build").textContent, "High");
  assert.equal(window.localStorage.getItem("helmer_build_faster_thinking"), "xhigh");
  assert.equal(window.localStorage.getItem("helmer_ask_thinking_level"), "low");
  assert.equal(buildPicker.querySelector('[role="slider"]'), null);
});

test("Advanced Settings opens on desktop and mobile and retains the chat's Web Search setting", (t) => {
  const window = harness(t);
  const { mount, submit, requests, switchChat, openMobileModelSheet } = window.sliderTest;
  const advanced = node => node.querySelector(".ask-advanced-settings");
  const toggle = node => advanced(node).querySelector('input[type="checkbox"]');
  const { picker } = mount();
  const offer = window.document.createElement("div");
  offer.className = "ask-search-verify-wrap";
  picker.append(offer);
  picker.open = true;
  assert.equal(advanced(picker).open, false);
  advanced(picker).querySelector("summary").click();
  assert.equal(advanced(picker).open, true);
  assert.equal(toggle(picker).checked, true);
  toggle(picker).click();
  assert.equal(offer.hidden, true);
  submit();
  assert.equal(requests.pop().googleSearchEnabled, false);

  const saved = switchChat("saved-chat");
  assert.equal(toggle(saved).checked, false);
  assert.equal(advanced(saved).open, false);
  assert.equal(toggle(switchChat("other-chat")).checked, true);
  const reopened = switchChat("saved-chat");
  openMobileModelSheet();
  const overlay = window.document.querySelector("#mobileModelSheetOverlay");
  assert.equal(advanced(overlay).open, false);
  assert.equal(toggle(overlay).checked, false);
  advanced(overlay).querySelector("summary").click();
  toggle(overlay).click();
  assert.equal(toggle(reopened).checked, true);
  submit();
  assert.equal(requests.pop().googleSearchEnabled, undefined);
});

test("retry retains the request key only while the Web Search setting stays the same", (t) => {
  const window = harness(t);
  const { createAskRequestOperation, requests } = window.sliderTest;
  const initial = createAskRequestOperation({ thinkingLevel: "low" });
  assert.equal(initial.withSearchEnabled(true), initial);
  const changed = initial.withSearchEnabled(false);
  assert.notEqual(changed.idempotencyKey, initial.idempotencyKey);
  assert.equal(changed.thinkingLevel, "low");
  changed.send();
  assert.equal(requests.pop().googleSearchEnabled, false);
});

test("the effort submenu restores the allowed selection when a guest attempts Thinking", (t) => {
  const window = harness(t, { guest: true });
  const { mount, notices, requests } = window.sliderTest;
  const { picker } = mount();
  const submenu = picker.querySelector('.ask-effort-submenu[role="radiogroup"]');
  for (const effort of ["medium", "high"]) {
    submenu.querySelector(`[data-effort-value="${effort}"]`).click();
    assert.equal(submenu.querySelector('[aria-checked="true"]').dataset.effortValue, "low");
    assert.equal(picker.querySelector(".ask-performance-value").textContent, "Fast");
    assert.equal(window.localStorage.getItem("helmer_ask_thinking_level"), null);
  }
  assert.deepEqual(Array.from(notices), ["Thinking requires registration", "Thinking requires registration"]);
  submenu.querySelector('[data-effort-value="none"]').click();
  assert.equal(window.localStorage.getItem("helmer_ask_thinking_level"), "none");
  assert.equal(requests.length, 0);
});

test("keyboard navigation opens, moves inside, and closes the effort submenu without any slider", (t) => {
  const window = harness(t);
  const { mount, requests } = window.sliderTest;
  const { picker } = mount();
  const trigger = picker.querySelector(".ask-effort-trigger");
  const submenu = picker.querySelector('.ask-effort-submenu[role="radiogroup"]');
  assert.equal(picker.querySelector(".ask-performance-track"), null);
  press(window, trigger, "ArrowRight");
  assert.equal(submenu.hidden, false);
  const lowBtn = submenu.querySelector('[data-effort-value="low"]');
  assert.equal(window.document.activeElement, lowBtn);
  press(window, lowBtn, "ArrowDown");
  assert.equal(window.document.activeElement, submenu.querySelector('[data-effort-value="medium"]'));
  press(window, window.document.activeElement, "Escape");
  assert.equal(submenu.hidden, true);
  assert.equal(window.document.activeElement, trigger);
  assert.equal(requests.length, 0);
});

test("guest model pickers lock Sol and Astra on desktop and mobile and keep default model requests", t => {
  const window = harness(t, { guest: true });
  const { mount, openMobileModelSheet, notices, requests, submit } = window.sliderTest;
  const { picker, buildPicker } = mount();
  const overlay = window.document.querySelector("#mobileModelSheetOverlay");

  for (const [control, mode, model] of [
    [picker, "ask", "gpt-6.2-sol"],
    [buildPicker, "build", "gpt-6.3-astra"],
  ]) {
    const selector = `[data-model="${model}"]`;
    openMobileModelSheet(mode);
    for (const surface of [control, overlay]) {
      const option = surface.querySelector(selector);
      assert.match(option.textContent, /Sign-in required/);
      option.click();
      assert.equal(notices.pop(), "model");
      assert.equal(option.getAttribute("aria-pressed"), "false");
    }
  }
  assert.equal(requests.length, 0);
  submit();
  assert.equal(requests.pop().model, "gpt-6.1-terra");
  assert.equal(buildPicker.querySelector('[data-model="auto"]').getAttribute("aria-pressed"), "true");
});
