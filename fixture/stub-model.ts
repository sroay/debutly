// A stand-in for an AI provider: the OpenAI-compatible reply shape with canned answers, so CI can
// run the GitHub Action end to end without a model key or any spend. It answers what Debutly asks
// for: the people, each agent's next step, and how far an agent got.
import { createServer } from "node:http";

const PORT = 4311;
const PEOPLE = [{ name: "Robin", background: "A freelance designer.", goal: "Sell templates.", patience: "medium", techSavvy: "medium" }];

function answer(system: string, message: string): unknown {
  if (/Output only a JSON array/.test(system)) return PEOPLE;
  if (/Reply with exactly one JSON object/.test(system)) {
    // One real click, so the browser, the page reader and the report all have something to do.
    const link = message.match(/^\[(\d+)\] (?:link|button) /m);
    const first = message.includes("(none yet)");
    return first && link
      ? { reasoning: "The first link looks like the way in.", action: { type: "click", id: Number(link[1]) } }
      : { reasoning: "That is all this stand-in does.", action: { type: "done", success: false, note: "The stand-in model stops here." } };
  }
  return { parts: [{ part: "open the app", done: true, step: 1 }] };
}

createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const { messages = [] } = JSON.parse(body || "{}") as { messages?: { role: string; content: string }[] };
    const text = (role: string) => messages.find((m) => m.role === role)?.content ?? "";
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer(text("system"), text("user"))) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  });
}).listen(PORT, () => console.log(`Stand-in model at http://localhost:${PORT}`));
