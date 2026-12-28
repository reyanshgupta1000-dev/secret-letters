// Drives the real page in a browser: sign up, write, seal, open, delete, helper, admin.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { start } from "./server.js";
const shots = process.env.SHOTS;

export default async function run(log) {
  let chromium;
  try { ({ chromium } = createRequire(import.meta.url)("playwright")); } catch { log("browser: skipped, Playwright isn't installed"); return 0; }
  const asked = [];
  const claude = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c; const b = JSON.parse(raw); asked.push(b);
    const last = JSON.stringify(b.messages.at(-1));
    const refused = last.includes("REFUSE");
    const text = b.output_config.format
      ? JSON.stringify({ reply: "Writing it now.", new: true, to: "Leo", body: "Happy birthday! ".repeat(8), from: "Kai", pin: "2468", pictures: ["a red balloon"], clearPictures: false, seal: true })
      : '<svg viewBox="0 0 800 600"><rect width="800" height="600" fill="#8cf"/><circle cx="400" cy="300" r="180" fill="#e33"/></svg>';
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: b.model, content: refused ? [] : [{ type: "text", text }], stop_reason: refused ? "refusal" : "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
  });
  await new Promise((ok) => claude.listen(8199, "127.0.0.1", ok));
  Object.assign(process.env, { ANTHROPIC_API_KEY: "test", ANTHROPIC_BASE_URL: "http://127.0.0.1:8199" });
  const site = await start(3100), URL0 = "http://127.0.0.1:3100/";
  const browser = await chromium.launch();
  let bad = 0, page; const errors = [];
  const ok = (name, v) => { if (!v) { bad++; log("FAIL browser: " + name); } else log("ok " + name); };
  const visit = async (size = { width: 1280, height: 900 }) => {
    const c = await browser.newContext({ viewport: size });
    await c.route("https://www.gstatic.com/firebasejs/**", async (r) => r.fulfill({ contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: await readFile("node_modules/firebase/" + r.request().url().split("/").pop()) }));
    const p = await c.newPage(); p.setDefaultTimeout(15000);
    p.on("pageerror", (e) => errors.push(e.message));
    return p;
  };
  const has = (p, id, re) => p.waitForFunction(([i, s]) => new RegExp(s).test(document.getElementById(i).textContent), [id, re.source]);
  const signUp = async (p, email) => { await p.click("#signb"); await p.fill("#email", email); await p.fill("#epass", "hunter22"); await p.click("#enew"); await p.waitForSelector("#signin", { state: "hidden" }); };
  try {
    const a = page = await visit(); await a.goto(URL0); await a.waitForSelector("#helper:not([hidden])");
    await a.fill("#to", "Maya"); await a.fill("#body", "Meet me by the old oak.\n<b>shh</b>"); await a.fill("#pin", "4821");
    await a.click("#seal"); await a.waitForSelector("#signin[open]");
    if (shots) await a.screenshot({ path: shots + "/s1.png" });
    await a.click("#six"); await signUp(a, "maya@example.com");
    ok("a draft survives signing up", (await a.inputValue("#body")).includes("old oak"));
    await a.evaluate(async () => { // a noisy picture, so the letter needs several parts
      const c = document.createElement("canvas"); c.width = 1400; c.height = 1400; const g = c.getContext("2d"), d = g.createImageData(1400, 1400);
      for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : Math.random() * 255;
      g.putImageData(d, 0, 0); const b = await new Promise((r) => c.toBlob(r)), t = new DataTransfer(), f = document.getElementById("files");
      t.items.add(new File([b], "a.png", { type: "image/png" })); f.files = t.files; f.dispatchEvent(new Event("change"));
    });
    await a.waitForSelector("#pics img"); await a.click("#seal"); await a.waitForSelector("#done:not([hidden])");
    const link = await a.inputValue("#link"); await a.waitForSelector("#list li");
    const stored = await (await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/${process.env.GCLOUD_PROJECT}/databases/(default)/documents/keys`, { headers: { authorization: "Bearer owner" } })).json();
    const mine = stored.documents.find((d) => d.fields.to.stringValue === "Maya");
    ok("the photo was split into parts", +mine.fields.parts.integerValue > 1);
    ok("neither the PIN nor the text is stored", !JSON.stringify(stored).includes("4821") && !JSON.stringify(stored).includes("old oak"));

    const g = await visit({ width: 390, height: 800 }); await g.goto(link); await g.fill("#rpin", "0000"); await g.click("#openb"); await has(g, "rmsg", /doesn't match/);
    ok("a wrong PIN shows nothing", await g.isHidden("#opened"));
    await g.fill("#rpin", "4821"); await g.click("#openb"); await g.waitForSelector("#opened:not([hidden])");
    ok("a guest opens it with the PIN, no account", (await g.innerText("#obody")).includes("<b>shh</b>") && await g.evaluate(() => document.querySelector("#opics img").decode().then(() => true)));
    ok("nothing is wider than a phone", await g.evaluate(() => document.documentElement.scrollWidth <= 390));

    await a.click("#list li button"); await a.waitForSelector("#opened:not([hidden])"); ok("the writer opens it without the PIN", true); await a.click("#back");
    await a.fill("#ask", "birthday letter"); await a.click("#send"); await a.waitForFunction(() => /^Sealed/.test(document.querySelector("#log").lastElementChild.textContent), null, { timeout: 20000 });
    const plan = asked.find((q) => q.output_config.format), draw = asked.find((q) => !q.output_config.format);
    ok("the helper writes, draws and seals", (await a.locator("#list li").count()) === 2 && draw.messages[0].content === "a red balloon" && plan.messages[0].content.includes("birthday letter"));
    if (shots) await a.screenshot({ path: shots + "/s2.png", fullPage: true });
    await a.fill("#ask", "REFUSE"); await a.click("#send"); await has(a, "log", /can't help with that one/); ok("a refusal is explained", true);
    const forged = await fetch(URL0 + "api/helper", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer a.b.c" }, body: '{"kind":"draw","what":"x"}' });
    ok("the helper refuses a made-up sign-in", forged.status === 401);

    const token = (await (await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=x`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "busy@example.com", password: "hunter22", returnSecureToken: true }) })).json()).idToken;
    const press = async () => (await fetch(URL0 + "api/helper", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token }, body: '{"kind":"draw","what":"x"}' })).status;
    const together = await Promise.all([press(), press(), press()]); ok("three requests at once all count", together.every((n) => n === 200));
    for (let i = 3; i < 20; i++) if (await press() !== 200) ok("request " + (i + 1) + " is allowed", false);
    ok("the 21st request of the day is refused", (await press()) === 429);

    const o = await visit(); await o.goto(URL0); await signUp(o, "owner@example.com");
    await o.click("#gear"); await o.fill("#acode", "4455"); await o.click("#ago"); await has(o, "amsg", /isn't right/); ok("admin mode needs a verified email", true);
    const { oobCodes } = await (await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${process.env.GCLOUD_PROJECT}/oobCodes`)).json();
    await fetch(oobCodes.find((c) => c.email === "owner@example.com").oobLink); await o.click("#accb"); await has(o, "accb", /Sign in/);
    await o.click("#accb"); await o.fill("#email", "owner@example.com"); await o.fill("#epass", "hunter22"); await o.click("#ein"); await o.waitForSelector("#signin", { state: "hidden" });
    await o.click("#gear"); await o.fill("#acode", "1111"); await o.click("#ago"); await has(o, "amsg", /isn't right/); ok("a wrong passcode is refused", await o.isHidden("#all"));
    await o.fill("#acode", "4455"); await o.click("#ago"); await o.waitForSelector("#aoff:not([hidden])"); if (shots) await o.screenshot({ path: shots + "/s3.png" }); await o.click("#setx");
    await o.locator("#alist li", { hasText: "To Maya" }).locator("button").click(); await o.waitForSelector("#opened:not([hidden])");
    ok("the owner opens someone else's letter", (await o.innerText("#obody")).includes("old oak")); await o.click("#back");

    const row = a.locator("#list li", { hasText: "To Maya" }).locator(".line"); await row.click(); await row.click(); await has(a, "smsg", /deleted/);
    await g.reload(); await g.fill("#rpin", "4821"); await g.click("#openb"); await has(g, "rmsg", /isn't here/); ok("a deleted letter's link stops working", true);
    await a.click("#gear"); await a.click("#accb"); await has(a, "none", /Sign in to save/); ok("signing out clears the list", (await a.locator("#list li").count()) === 0);
    ok("no page errors " + errors.join("; "), !errors.length);
  } catch (e) { bad++; log("FAIL browser: " + e.message.split("\n").slice(0, 4).join(" | ") + " " + errors.join("; ") + " | helper said: " + (await page?.innerText("#log").catch(() => "")) + " | page said: " + (await page?.innerText("#wmsg").catch(() => ""))); }
  await browser.close(); site.close(); claude.close();
  return bad;
}
