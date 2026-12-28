// Drives the real page in a browser: sign up, write, seal, open, delete, helper, admin.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { start, withCodes } from "./server.js";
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
    const a = page = await visit(); await a.goto(URL0); await a.waitForSelector("#write:not([hidden])");
    await a.fill("#to", "Maya Fernsby"); await a.fill("#body", "Bring the purple umbrella.\n<b>shh</b>"); await a.fill("#pin", "4821");
    await a.evaluate(async () => { // three noisy photos, far more than one online letter can hold
      const t = new DataTransfer(), f = document.getElementById("files");
      for (let n = 0; n < 3; n++) {
        const c = document.createElement("canvas"); c.width = c.height = 1400; const g = c.getContext("2d"), d = g.createImageData(1400, 1400);
        for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : Math.random() * 255;
        g.putImageData(d, 0, 0); t.items.add(new File([await new Promise((r) => c.toBlob(r))], n + ".png", { type: "image/png" }));
      }
      f.files = t.files; f.dispatchEvent(new Event("change"));
    });
    await a.waitForFunction(() => document.querySelectorAll("#pics img").length === 3); if (shots) await a.screenshot({ path: shots + "/s0.png" });
    await a.click("#seal"); await has(a, "wmsg", /secret word/); await a.fill("#word", "Purple tigers eat pancakes!");
    await a.click("#seal"); await a.waitForSelector("#done:not([hidden])"); await a.waitForSelector("#list li", { state: "attached" });
    const code = await a.innerText("#code"); if (shots) { await a.waitForTimeout(400); await a.screenshot({ path: shots + "/s1.png" }); }
    ok("locking shows the secret sentence, no account and no file", code === "Purple tigers eat pancakes!" && await a.isHidden("#getfile"));
    const base = `http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/${process.env.GCLOUD_PROJECT}/databases/(default)/documents/`, asAdmin = { headers: { authorization: "Bearer owner" } };
    const kept = JSON.stringify([await (await fetch(base + "keys", asAdmin)).json(), await (await fetch(base + "letters", asAdmin)).json()]);
    ok("neither the PIN nor the text is stored", !/"4821"|purple umbrella/.test(kept) && kept.includes("Maya Fernsby"));

    const read = async (p, c, pin) => { await p.fill("#rcode", c); await p.fill("#rpin", pin); await p.click("#openb"); };
    const g = await visit({ width: 390, height: 800 }); await g.goto(URL0); await g.click('nav a[data-view="open"]');
    await g.click("#openb"); await has(g, "rmsg", /secret word or sentence/); await g.fill("#rcode", code); if (shots) await g.screenshot({ path: shots + "/s2.png" });
    await read(g, code, "0000"); await has(g, "rmsg", /No letter matches/); await read(g, "purple tigers", "4821"); await g.waitForTimeout(200); await has(g, "rmsg", /No letter matches/); ok("a wrong PIN or word shows nothing", await g.isHidden("#read"));
    await read(g, " purple TIGERS eat  pancakes", "4821"); await g.waitForSelector("#read:not([hidden])");
    ok("another device opens it, whatever the capitals and spaces", (await g.innerText("#obody")).includes("<b>shh</b>") && await g.evaluate(async () => { const i = [...document.querySelectorAll("#opics img")]; await Promise.all(i.map((x) => x.decode())); return i.length === 3 && i.every((x) => x.naturalWidth >= 300); }));
    if (shots) await g.screenshot({ path: shots + "/s3.png" });
    for (const v of ["write", "open", "mine"]) { await g.evaluate((v) => { location.hash = v; }, v); await g.waitForSelector(`#${v}:not([hidden])`); ok(v + " fits a phone", await g.evaluate(() => document.documentElement.scrollWidth <= 390)); }

    await g.evaluate(() => { location.hash = "write"; }); await g.waitForSelector("#write:not([hidden])"); await g.fill("#body", "someone else"); await g.fill("#word", "purple tigers eat pancakes"); await g.fill("#pin", "4821"); await g.click("#seal");
    await has(g, "wmsg", /already been used/); await g.fill("#pin", "9999"); await g.click("#seal"); await g.waitForSelector("#done:not([hidden])"); ok("a word and PIN can't be used twice, but another PIN is fine", true);
    const L = await visit({ width: 390, height: 900 }); await L.addInitScript(() => { window.shared = []; navigator.share = async (d) => { window.shared.push(d.files ? { file: await d.files[0].text() } : d); }; navigator.canShare = () => true; Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => { window.copied = t; } } }); });
    await L.goto(URL0); await L.fill("#body", "Linked, amber falcon"); await L.fill("#word", "50% off & más?"); await L.fill("#hint", "50% & más"); await L.fill("#pin", "7531"); await L.click("#seal"); await L.waitForSelector("#done:not([hidden])");
    if (shots) { await L.waitForTimeout(400); await L.screenshot({ path: shots + "/s7.png", fullPage: true }); }
    await L.click("#copylink"); const link = await L.evaluate(() => window.copied); await L.click("#share"); const sent = await L.evaluate(() => window.shared[0]);
    ok("Share sends the same link as Copy link, without the PIN", sent.url === link && link.startsWith(URL0) && !JSON.stringify(sent).includes("7531"));
    const p1 = await visit(); await p1.goto(link); await p1.waitForSelector("#open:not([hidden])"); if (shots) await p1.screenshot({ path: shots + "/s8.png" });
    ok("the link fills in the secret word and waits for the PIN", (await p1.inputValue("#rcode")) === "50% off & más?" && (await p1.innerText("#rhint span")) === "50% & más" && await p1.isHidden("#read")); await p1.fill("#rpin", "7531"); await p1.click("#openb"); await p1.waitForSelector("#read:not([hidden])"); ok("then opens with the PIN", (await p1.innerText("#obody")).includes("amber falcon"));
    await L.check("#openlink"); await has(L, "donenote", /anyone who gets the link/); await L.click("#copylink"); const free = await L.evaluate(() => window.copied);
    const p2 = await visit(); await p2.goto(free); await p2.waitForSelector("#read:not([hidden])"); await p2.waitForSelector("#signb:not([hidden])"); await p2.waitForTimeout(300); ok("the no-PIN link opens the letter by itself", (await p2.innerText("#obody")).includes("amber falcon") && !free.includes("7531"));
    await p2.goto("about:blank"); await p2.goto(free.slice(0, -4)); await p2.waitForSelector("#info:not([hidden])"); ok("a cut-off link says so", /missing/.test(await p2.innerText("#ip")));
    await L.click('nav a[data-view="mine"]'); await L.click("#list li button:nth-of-type(2)"); ok("My letters copies the link that needs the PIN", (await L.evaluate(() => window.copied)) === link);
    await L.locator("#list button", { hasText: "Delete" }).click(); await L.locator("#list button", { hasText: "Delete for good" }).click(); await has(L, "smsg", /deleted/); await p2.goto("about:blank"); await p2.goto(free); await p2.waitForSelector("#info:not([hidden])"); ok("deleting the letter stops its links", true);
    await L.click('nav a[data-view="write"]'); await L.click("#new"); await L.fill("#body", "file share, teal otter".padEnd(9000, ".")); await L.check("#way-file", { force: true }); await L.fill("#pin", "7531"); await L.click("#seal"); await L.waitForSelector("#getfile:not([hidden])"); await L.click("#share"); await L.waitForFunction(() => window.shared.at(-1).file);
    ok("a letter file can be shared, still locked", await L.evaluate(() => { const f = window.shared.at(-1).file; return f.includes('id="sealed">{') && !f.includes("teal otter"); }));
    const w = await visit(); await w.goto(URL0); await w.fill("#body", "By file, silver heron"); await w.check("#way-file", { force: true }); await w.fill("#pin", "8642"); if (shots) { await w.locator("#seal").scrollIntoViewIfNeeded(); await w.screenshot({ path: shots + "/s6.png" }); }
    const before = JSON.stringify(await (await fetch(base + "letters", asAdmin)).json()); await w.click("#seal"); await w.waitForSelector("#getfile:not([hidden])");
    ok("choosing HTML file needs no secret word and stores nothing online", await w.isHidden("#codebox") && before === JSON.stringify(await (await fetch(base + "letters", asAdmin)).json()));
    const [dl] = await Promise.all([w.waitForEvent("download"), w.click("#getfile")]); await dl.saveAs(tmpdir() + "/heron.html");
    const wf = await visit(); await wf.goto(pathToFileURL(tmpdir() + "/heron.html").href); await wf.fill("#rpin", "8642"); await wf.click("#openb"); await wf.waitForSelector("#read:not([hidden])"); ok("that file opens with its PIN", (await wf.innerText("#obody")).includes("silver heron")); await rm(tmpdir() + "/heron.html");
    await w.click("#again"); ok("the next letter starts on secret word", await w.isVisible("#word") && await w.isChecked("#way-word"));
    const dir = await mkdtemp(tmpdir() + "/letters-"), file = dir + "/Secret letters.html"; await writeFile(file, await withCodes());
    const f = await visit(); await f.goto(pathToFileURL(file).href + "#open"); await read(f, code, "4821"); await f.waitForSelector("#read:not([hidden])"); ok("the downloaded HTML file opens it too", (await f.innerText("#obody")).includes("purple umbrella")); await rm(dir, { recursive: true });

    await a.reload(); await a.click('nav a[data-view="mine"]'); await a.waitForSelector("#list li"); if (shots) await a.screenshot({ path: shots + "/s4.png" });
    ok("My letters shows the secret word", (await a.innerText("#list")).includes(code)); await a.click("#list li button"); await a.waitForSelector("#read:not([hidden])"); ok("the writer opens it without the PIN", true); await a.click("#back");

    await a.click('nav a[data-view="write"]'); await a.fill("#body", "a draft"); await signUp(a, "maya@example.com"); ok("a draft survives signing up", (await a.inputValue("#body")) === "a draft"); await has(a, "helpnote", /go to Claude/);
    await a.fill("#ask", "birthday letter"); await a.click("#send"); await a.waitForFunction(() => /^Drawing/.test(document.querySelector("#mouse span").textContent), null, { timeout: 40000 }); if (shots) { await a.waitForTimeout(700); await a.screenshot({ path: shots + "/s5.png" }); }
    await a.waitForFunction(() => /^Locked/.test(document.querySelector("#log").lastElementChild.textContent), null, { timeout: 40000 });
    const plan = asked.find((q) => q.output_config.format), draw = asked.find((q) => !q.output_config.format), code2 = await a.innerText("#code");
    ok("the helper writes, draws, locks and says the secret word", code2.split(" ").length === 3 && (await a.innerText("#log p:last-child")).includes(code2) && draw.messages[0].content === "a red balloon" && plan.messages[0].content.includes("birthday letter"));
    const m = await visit(); await m.goto(URL0); await m.click("#signb"); await m.fill("#email", "maya@example.com"); await m.fill("#epass", "hunter22"); await m.click("#ein"); await m.waitForSelector("#signin", { state: "hidden" }); await m.click('nav a[data-view="mine"]'); await m.waitForSelector("#list li"); await m.click("#list li button"); await m.waitForSelector("#read:not([hidden])");
    ok("signed-in letters show up on another device", (await m.innerText("#oto")) === "To Leo");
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
    await o.fill("#acode", "4455"); await o.click("#ago"); await o.waitForSelector("#aoff:not([hidden])"); if (shots) await o.screenshot({ path: shots + "/s3.png" }); await o.click("#setx"); await o.click('nav a[data-view="mine"]');
    await o.locator("#alist li", { hasText: "To Maya" }).locator("button").click(); await o.waitForSelector("#read:not([hidden])");
    ok("the owner opens someone else's letter", (await o.innerText("#obody")).includes("purple umbrella")); await o.click("#back");

    await a.click('nav a[data-view="mine"]'); const row = a.locator("#list li", { hasText: "To Maya" }).locator("button", { hasText: "Delete" }); await row.click(); await a.locator("#list button", { hasText: "Delete for good" }).click(); await has(a, "smsg", /deleted/);
    await g.click('nav a[data-view="open"]'); await read(g, code, "4821"); await has(g, "rmsg", /No letter matches/); ok("a deleted letter's secret word stops working", true);
    ok("and its contents are gone", !JSON.stringify(await (await fetch(base + "keys", asAdmin)).json()).includes("Maya Fernsby"));
    await a.click("#gear"); await a.click("#accb"); await has(a, "accb", /Sign in/); ok("signing out keeps this browser's own list", (await a.locator("#list li").count()) === 1);
    ok("no page errors " + errors.join("; "), !errors.length);
  } catch (e) { bad++; log("FAIL browser: " + e.message.split("\n").slice(0, 4).join(" | ") + " " + errors.join("; ") + " | helper said: " + (await page?.innerText("#log").catch(() => "")) + " | page said: " + (await page?.innerText("#wmsg").catch(() => ""))); }
  await browser.close(); site.close(); claude.close();
  return bad;
}
