// Emit the same hosted search and message events consumed by Ask and Research.
export async function* responseEvents(params, fragments) {
  const structured = params.text?.format?.name === "ask_answer";
  let answer = "", suggest = false, started = false;
  const sources = [];
  for await (const fragment of fragments) {
    const { text = "", links = [], suggestion = false } = fragment;
    if (links.length && !sources.length) yield { type: "response.web_search_call.in_progress" };
    sources.push(...links);
    suggest ||= suggestion;
    if (!text) continue;
    answer += text;
    const delta = structured ? (started ? "" : '{"answer":"') + JSON.stringify(text).slice(1, -1) : text;
    yield { type: "response.output_text.delta", delta };
    started = true;
  }
  const text = structured ? JSON.stringify({
    answer, searchSuggestion: suggest, searchIntent: suggest ? "optional_update" : "none",
  }) : answer;
  if (structured && started) yield { type: "response.output_text.delta", delta: text.slice(JSON.stringify(answer).length + 9) };
  const annotations = sources.map(({ url, title }) => ({ type: "url_citation", title, url, start_index: 0, end_index: 1 }));
  yield { type: "response.completed", response: {
    status: "completed", usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 },
    output: [
      ...(sources.length ? [{ type: "web_search_call", id: "ws_fixture", status: "completed", action: { type: "search", query: "fixture" } }] : []),
      { type: "message", content: [{ type: "output_text", text, annotations }] },
    ],
  } };
}
