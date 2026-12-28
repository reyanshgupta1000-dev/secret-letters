// The letter helper's server side. It keeps the Claude key secret, only answers people who are
// signed in, and stops at the daily limit set in firestore.rules.
import Anthropic from "@anthropic-ai/sdk";
import firebaseConfig from "../src/config.js";

const MODEL = "claude-opus-5-6";
const DAILY_LIMIT = 20; // keep the same as in firestore.rules
const PLAN = `You are the helper on a web page where someone writes a secret letter that is locked with a PIN. Turn their request into the next changes to the letter. You write the letter for them, in their voice, warm and natural, without inventing facts, names or promises they didn't give. The body has no "To" or "From" line, since those are separate fields.

Fill in this JSON object:
{"reply": string, one or two short plain sentences saying what you'll do or asking for what's missing,
"new": boolean, true to start a separate letter from empty, false to change the current one,
"to": string or null, "body": string or null, "from": string or null,
"word": string or null, exactly the secret word, phrase or sentence they chose for finding the letter, separate from the PIN; if they gave none use null and the page makes one up,
"file": boolean or null, true if they want the letter as an HTML file to send, false if they want a secret word for opening it on the website, null to leave the choice as it is,
"pin": string or null, exactly the PIN, passcode or password they asked for,
"hint": string or null, a hint for the PIN if they asked for one; it is shown to anyone who has the letter, so never put the PIN in it,
"pictures": array of up to 3 short descriptions of pictures to add, only ones they asked for,
"clearPictures": boolean, true to remove the current pictures first,
"seal": boolean, true when the letter is finished and they gave a PIN (now or earlier in this chat)}
null leaves a field as it is. A PIN needs at least 4 characters: if theirs is shorter, or they gave none, use null, set seal to false, still write the letter, and ask for one in reply. Never make up a PIN unless they ask you to; then say it in reply. Set seal to false if they want to check it first. If they only ask a question, answer it in reply and change nothing. After a letter is sealed it can't be edited, so a change makes a new sealed copy: use "new": false, repeat the PIN they gave with a different secret word, and mention the old one can be deleted from the list.`;
const DRAW = `Draw the picture you are asked for as one SVG, for a letter. Reply with only the SVG, from <svg to </svg>. Use viewBox="0 0 800 600" and fill the whole frame with a background. Make it instantly recognisable and charming: a clear main subject, layered shapes, curves, light and shadow, rich flat colours. Use only plain shapes, paths, groups and gradients with inline attributes. No scripts, style tags, links, images, foreignObject or animation. Keep it under 9000 characters.`;

const text = { type: "string" };
const maybe = { anyOf: [{ type: "string" }, { type: "null" }] };
const PLAN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "new", "to", "body", "from", "word", "file", "pin", "hint", "pictures", "clearPictures", "seal"],
  properties: {
    reply: text, new: { type: "boolean" }, to: maybe, body: maybe, from: maybe, word: maybe, file: { anyOf: [{ type: "boolean" }, { type: "null" }] }, pin: maybe, hint: maybe,
    pictures: { type: "array", items: text }, clearPictures: { type: "boolean" }, seal: { type: "boolean" },
  },
};

class Stop extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

// Adds one to today's count using the visitor's own sign-in. Firestore checks that the sign-in is
// real and that the count is under the limit, so a made-up token stops here.
async function countRequest(token) {
  let uid;
  try { uid = JSON.parse(Buffer.from(token.split(".")[1], "base64url")).sub; } catch { /* handled below */ }
  if (typeof uid !== "string" || !/^[\w-]{1,128}$/.test(uid)) throw new Stop(401, "not_signed_in");
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  const project = host ? process.env.GCLOUD_PROJECT : firebaseConfig.projectId;
  const base = `${host ? `http://${host}` : "https://firestore.googleapis.com"}/v1/projects/${project}/databases/(default)/documents`;
  const url = `${base}/usage/${uid}_${new Date().toISOString().slice(0, 10)}`;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  for (let tries = 0; tries < 6; tries++) {
    const was = await fetch(url, { headers });
    if (was.status === 401 || was.status === 403) throw new Stop(401, "not_signed_in");
    if (!was.ok && was.status !== 404) throw new Stop(502, "failed");
    const old = was.status === 404 ? null : await was.json();
    const n = Number(old?.fields.n.integerValue ?? 0) + 1;
    if (n > DAILY_LIMIT) throw new Stop(429, "daily_limit");
    // The rules only accept exactly one more than the stored count, so two requests can't share a number.
    const saved = await fetch(url, { method: "PATCH", headers, body: JSON.stringify({ fields: { n: { integerValue: String(n) } } }) });
    if (saved.ok) return;
    await new Promise((r) => setTimeout(r, 40 + Math.random() * 160)); // another request got in first
  }
  throw new Stop(429, "busy");
}

async function ask(params) {
  const reply = await new Anthropic().beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default", // if the model declines, a second one gets a try
    ...params,
  });
  if (reply.stop_reason === "refusal") throw new Stop(422, "refused");
  if (reply.stop_reason !== "end_turn") throw new Stop(502, "failed");
  return reply.content.filter((b) => b.type === "text").map((b) => b.text).join("");
}

function readTurns(turns) {
  const ok = Array.isArray(turns) && turns.length > 0 && turns.length <= 9 &&
    turns.every((t) => (t?.role === "user" || t?.role === "assistant") && typeof t.content === "string" && t.content && t.content.length <= 40000) &&
    turns.at(-1).role === "user";
  if (!ok) throw new Stop(400, "bad_request");
  const list = turns.map(({ role, content }) => ({ role, content }));
  while (list[0].role !== "user") list.shift();
  return list;
}

export default async function handler(req, res) {
  res.setHeader("cache-control", "no-store");
  if (req.method === "GET") return res.status(200).json({ on: Boolean(process.env.ANTHROPIC_API_KEY) });
  try {
    if (req.method !== "POST") throw new Stop(405, "bad_request");
    if (!process.env.ANTHROPIC_API_KEY) throw new Stop(503, "off");
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization || "")?.[1];
    if (!token) throw new Stop(401, "not_signed_in");
    const body = req.body ?? {};
    if (body.kind === "plan") {
      const messages = readTurns(body.turns);
      await countRequest(token);
      const out = await ask({ system: PLAN, messages, output_config: { effort: "low", format: { type: "json_schema", schema: PLAN_SCHEMA } } });
      return res.status(200).json({ plan: JSON.parse(out) });
    }
    if (body.kind === "draw" && typeof body.what === "string" && body.what.trim() && body.what.length <= 400) {
      await countRequest(token);
      return res.status(200).json({ text: await ask({ system: DRAW, messages: [{ role: "user", content: body.what }], output_config: { effort: "medium" } }) });
    }
    throw new Stop(400, "bad_request");
  } catch (e) {
    if (e instanceof Stop) return res.status(e.status).json({ error: e.code });
    if (e instanceof Anthropic.RateLimitError) return res.status(429).json({ error: "busy" });
    if (e instanceof Anthropic.APIError) console.error("Claude API error", e.status, e.message);
    else console.error("Helper failed", e?.message);
    return res.status(502).json({ error: "failed" });
  }
}
