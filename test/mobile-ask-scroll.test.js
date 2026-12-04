import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

const source = await readFile(new URL("../public/script.js", import.meta.url), "utf8");
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));

function setup(t) {
  const dom = new JSDOM(`
    <header class="mobile-header"></header>
    <main id="workspace" class="workspace-ask"><section class="ask-shell has-messages">
      <div class="ask-thread">
        <article class="ask-message ask-message-user"></article>
        <article class="ask-message ask-message-user"></article>
        <article class="ask-message ask-message-assistant is-streaming" data-ask-message-index="2">
          <div class="ask-message-content"><div class="ask-stream-wrap"><div class="ask-rich-text">Partial</div></div></div>
        </article>
      </div>
      <div class="ask-composer-area"></div>
    </section></main>`, { runScripts: "outside-only" });
  t.after(() => dom.window.close());

  const w = dom.window;
  const state = { view: "home", mode: "ask", identityEpoch: 1, currentUser: { id: "reader" }, askMessages: [{}, {}, { content: "" }] };
  const message = state.askMessages[2];
  const calls = [];
  const frames = new Map();
  let frameId = 0, scrollY = 300, composerTop = 420, textEnd = 700;
  w.state = state;
  w.workspaceRoot = w.document.querySelector("#workspace");
  w.innerWidth = 390;
  w.innerHeight = 760;
  w.visualViewport = { offsetTop: 40, height: 460 };
  w.document.querySelector(".mobile-header").getBoundingClientRect = () => ({ bottom: 90 });
  w.document.querySelector(".ask-composer-area").getBoundingClientRect = () => ({ top: composerTop });
  w.document.querySelector(".ask-composer-area").scrollIntoView = () => calls.push("composer");
  const userMessages = w.document.querySelectorAll(".ask-message-user");
  userMessages[0].getBoundingClientRect = () => ({ top: 110 });
  userMessages[1].getBoundingClientRect = () => ({ top: 220 });
  const measureContent = () => {
    const content = w.document.querySelector(".ask-message-content");
    content.getBoundingClientRect = () => ({ bottom: textEnd - scrollY });
  };
  measureContent();
  Object.defineProperty(w, "scrollY", { get: () => scrollY });
  w.scrollBy = ({ top, behavior }) => {
    calls.push(["relative", top, behavior]);
    scrollY += top;
  };
  w.scrollTo = ({ top, behavior }) => {
    calls.push(["absolute", top, behavior]);
    scrollY = top;
  };
  w.requestAnimationFrame = callback => {
    frames.set(++frameId, callback);
    return frameId;
  };
  w.cancelAnimationFrame = id => frames.delete(id);
  w.patchAskRichTextElement = (node, text) => {
    node.textContent = text;
    textEnd = Number(text);
  };
  w.getLanguage = () => "en";
  w.freshAskResponses = new WeakSet();
  w.shouldShowAskSearchVerifyButton = () => false;
  w.appendArtifactCards = content => {
    const card = w.document.createElement("div");
    card.className = "ask-artifact-card";
    content.appendChild(card);
    textEnd += 50;
  };
  w.createAskMessageActions = () => {
    textEnd += 20;
    return Object.assign(w.document.createElement("div"), { className: "ask-message-actions" });
  };
  w.eval(`
    ${section("function isIdentityStale(", "function connectToResearchJobStream(")}
    ${section("function scrollToLatestAskTurn(", "function createStrategyAskMessageActions(")}
    ${section("function finalizeStreamingAskMessageDom(", "function rememberActiveAskChat(")}
    ${section("class LiveTypewriter {", "function extractGroundingWebChunks(")}
    window.createWriter = message => new LiveTypewriter((content, complete) => {
      message.content = content;
      updateActiveAskMessageContent(message, !complete);
    });
  `);
  return {
    w, state, message, calls,
    setScroll: value => { scrollY = value; },
    setComposer: value => { composerTop = value; },
    setTextEnd: value => { textEnd = value; },
    replaceShell() {
      w.workspaceRoot.replaceChildren(w.workspaceRoot.firstElementChild.cloneNode(true));
      measureContent();
    },
    flushFrames() {
      for (const [id, callback] of [...frames]) {
        if (frames.delete(id)) callback();
      }
    },
  };
}

test("mobile Ask finishes once after rendering final text, artifact cards and actions", t => {
  const { w, message, calls, flushFrames } = setup(t);
  const writer = w.createWriter(message);
  writer.append("770");
  writer.finish("820");
  writer.finish("820");
  flushFrames();
  assert.deepEqual(calls, []);
  message.artifacts = [{}];
  w.finishAskResponse(message, 2);
  flushFrames();
  assert.deepEqual(calls, [["relative", 170, "instant"]]);
  assert.equal(w.document.querySelector(".ask-rich-text").textContent, "820");
  assert.equal(w.document.querySelectorAll(".ask-artifact-card").length, 1);
  assert.equal(w.document.querySelectorAll(".ask-message-actions").length, 1);
  assert.equal(w.document.querySelector(".is-streaming"), null);
});

test("mobile Ask preserves an earlier reading position even with a queued streaming scroll", t => {
  const { w, message, calls, setScroll, flushFrames } = setup(t);
  const writer = w.createWriter(message);
  writer.append("770");
  setScroll(230);
  writer.finish("920");
  w.finishAskResponse(message, 2);
  flushFrames();
  assert.deepEqual(calls, []);
  assert.equal(w.scrollY, 230);
});

test("mobile Ask uses the visible viewport and ignores an empty tail below short content", t => {
  const { w, message, calls, setComposer, setTextEnd, flushFrames } = setup(t);
  setComposer(710);
  w.visualViewport.height = 350;
  setTextEnd(725);
  w.createWriter(message).append("780");
  flushFrames();
  assert.deepEqual(calls, [], "the previous end was below the keyboard-adjusted viewport");

  setTextEnd(620);
  w.createWriter(message).finish("620");
  w.document.querySelector(".ask-message-assistant").getBoundingClientRect = () => ({ bottom: 1100 });
  w.finishAskResponse(message, 2);
  assert.deepEqual(calls, [], "the tall message row must not be used as the scroll target");
});

test("mobile Ask fallback render restores the reader once and stale work cannot scroll", t => {
  const { w, state, message, calls, setScroll, replaceShell, flushFrames } = setup(t);
  w.createWriter(message).append("770");
  state.identityEpoch += 1;
  flushFrames();
  assert.deepEqual(calls, []);

  w.render = () => {
    replaceShell();
    setScroll(0);
  };
  w.createWriter(message).finish("920");
  w.finishAskResponse(message, 2, false);
  flushFrames();
  assert.deepEqual(calls, [["absolute", 300, "instant"]]);
});

test("mobile Ask positions the latest sent message below the measured sticky header", t => {
  const { w, calls, flushFrames } = setup(t);
  w.scrollToLatestAskTurn();
  flushFrames();
  assert.deepEqual(calls, [["relative", 130, "instant"]]);
});
