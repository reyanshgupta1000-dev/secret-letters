// Opens docs/index.html the way people do: by double-clicking it, and from a plain web host.
import http from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const shots = process.env.SHOTS;

let chromium;
try { ({ chromium } = createRequire(import.meta.url)("playwright")); } catch { console.log("file: skipped, Playwright isn't installed"); process.exit(0); }
const page = fileURLToPath(new URL("../docs/index.html", import.meta.url)), dir = await mkdtemp(tmpdir() + "/letters-");
// letter files are what the page uses until it has Firebase settings
const html = (await readFile(page, "utf8")).replace(/^const CONFIG=.*;$/m, "const CONFIG=null;");
const plain = `${dir}/index.html`; await writeFile(plain, html);
// a host with nothing but the one file
const host = http.createServer((q, r) => (q.url === "/" ? r.writeHead(200, { "content-type": "text/html" }).end(html) : r.writeHead(404).end()));
await new Promise((ok) => host.listen(3200, "127.0.0.1", ok));
const browser = await chromium.launch();
let bad = 0; const errors = [], outside = [];
const ok = (name, v) => { if (!v) bad++; console.log((v ? "ok " : "FAIL ") + name); };
const visit = async (size = { width: 1280, height: 900 }, more = {}) => {
  const c = await browser.newContext({ viewport: size, acceptDownloads: true, ...more }), p = await c.newPage();
  p.setDefaultTimeout(15000); p.on("pageerror", (e) => errors.push(e.message));
  p.on("request", (r) => { if (!/^(file|data|blob):|127\.0\.0\.1|^https:\/\/(text|image)\.pollinations\.ai\//.test(r.url())) outside.push(r.url()); });
  return p;
};
const has = (p, id, re) => p.waitForFunction(([i, s]) => new RegExp(s).test(document.getElementById(i).textContent), [id, re.source]);
const grab = async (p, button, name) => { const [d] = await Promise.all([p.waitForEvent("download"), button.click()]); const to = `${dir}/${name}`; await d.saveAs(to); return [pathToFileURL(to).href, d.suggestedFilename()]; };

async function whole(start, tag) {
  const a = await visit(); await a.goto(start); await a.waitForSelector("#write:not([hidden])");
  ok(tag + ": opens ready to write, no sign-in", await a.isHidden("#signb") && await a.isHidden("#codebox") && await a.isHidden("#wordbox") && await a.isHidden("#waybox"));
  await a.fill("#to", "Maya Fernsby"); await a.fill("#body", "Bring the purple umbrella.\n<b>shh</b> </script><!-- $& "); await a.fill("#from", "Kai");
  await a.evaluate(async () => {
    const c = document.createElement("canvas"); c.width = 1400; c.height = 1400; const g = c.getContext("2d"), d = g.createImageData(1400, 1400);
    for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : Math.random() * 255;
    g.putImageData(d, 0, 0); const b = await new Promise((r) => c.toBlob(r)), t = new DataTransfer(), f = document.getElementById("files");
    t.items.add(new File([b], "a.png", { type: "image/png" })); f.files = t.files; f.dispatchEvent(new Event("change"));
  });
  await a.waitForSelector("#pics img"); await a.fill("#pin", "4821"); await a.fill("#hint", "it is 4821"); await a.click("#seal"); await has(a, "wmsg", /gives away the PIN/); await a.fill("#hint", "</script><b>our door & $&"); await a.click("#seal"); await a.waitForSelector("#done:not([hidden])");
  ok(tag + ": a letter with photos offers the file, not a link", await a.isHidden("#copylink") && await a.isVisible("#getfile"));
  if (shots) await a.screenshot({ path: `${shots}/${tag}1.png` });
  const [letter, name] = await grab(a, a.locator("#getfile"), tag + "-letter.html"), raw = await readFile(fileURLToPath(letter), "utf8");
  ok(tag + ": the letter file hides the words and the PIN", name === "Secret letter.html" && ["purple umbrella", "Maya Fernsby", '"4821"'].every((t) => !raw.includes(t)) && raw.includes('"salt":"'));

  const g = await visit({ width: 390, height: 800 }); await g.goto(letter); await g.waitForSelector("#pinin:not([hidden])");
  ok(tag + ": the file shows the hint before the PIN", (await g.innerText("#rhint span")) === "</script><b>our door & $&"); if (shots) await g.screenshot({ path: `${shots}/${tag}7.png` });
  await g.fill("#rpin", "0000"); await g.click("#openb"); await has(g, "rmsg", /That's not it/); ok(tag + ": a wrong PIN shows nothing", await g.isHidden("#read"));
  await g.fill("#rpin", "4821"); await g.click("#openb"); await g.waitForSelector("#read:not([hidden])");
  ok(tag + ": the right PIN shows the letter and photo", (await g.innerText("#obody")).includes("<b>shh</b> </script><!-- $&") && await g.evaluate(() => document.querySelector("#opics img").decode().then(() => true)));
  await g.click("#back"); await g.waitForSelector("#write:not([hidden])"); ok(tag + ": the reader can write their own, on a phone too", (await g.locator("#list li").count()) === 0 && await g.evaluate(() => document.documentElement.scrollWidth <= 390));
  if (shots) await g.screenshot({ path: `${shots}/${tag}2.png` });

  const k = await visit(); await k.goto(start); await k.click('nav a[data-view="open"]'); ok(tag + ": no secret word box without online storage", await k.isHidden("#codein")); await k.setInputFiles("#lfile", fileURLToPath(letter)); await k.fill("#rpin", "4821"); await k.click("#openb"); await k.waitForSelector("#read:not([hidden])"); ok(tag + ": Open letter takes a letter file", (await k.innerText("#obody")).includes("purple umbrella"));

  await a.reload(); await a.click('nav a[data-view="mine"]'); await a.waitForSelector("#list li"); await a.click("#list li button"); await a.waitForSelector("#read:not([hidden])"); ok(tag + ": saved letters are there after a reload", (await a.innerText("#oto")) === "To Maya Fernsby"); await a.click("#back");
  const [again] = await grab(a, a.locator("#list li button", { hasText: "Get file" }), tag + "-again.html"); ok(tag + ": the file can be saved again later", (await readFile(fileURLToPath(again), "utf8")) === raw);

  await a.click("#gear"); await a.uncheck("#smart"); await a.click("#setx"); // the helper without AI
  await a.click('nav a[data-view="write"]'); await a.fill("#ask", "make me a message with a passcode of 1234 and a image of a heart and says i miss you, with the hint first four numbers"); const began = Date.now(); await a.click("#send");
  await a.waitForFunction(() => !document.querySelector("#keys").hidden && document.querySelector("#keys .down")); ok(tag + ": a keyboard shows it typing", true); if (shots) await a.screenshot({ path: `${shots}/${tag}8.png` });
  await a.waitForFunction(() => /^Drawing/.test(document.querySelector("#mouse span").textContent)); if (shots) { await a.waitForTimeout(700); await a.screenshot({ path: `${shots}/${tag}3.png` }); }
  await a.waitForFunction(() => /^Locked/.test(document.querySelector("#log").lastElementChild.textContent), null, { timeout: 30000 });
  const took = Date.now() - began; console.log("helper took", took);
  const [byHelper] = await grab(a, a.locator("#getfile"), tag + "-helper.html"), h = await visit(); await h.goto(byHelper); ok(tag + ": the helper leaves the hint, at a human pace", (await h.innerText("#rhint span")) === "first four numbers" && took > 12000 && took < 40000); await h.fill("#rpin", "1234"); await h.click("#openb"); await h.waitForSelector("#read:not([hidden])");
  ok(tag + ": the helper's letter has its words and picture", (await h.innerText("#obody")) === "I miss you." && (await h.locator("#opics img").count()) === 1); if (shots) await h.screenshot({ path: `${shots}/${tag}4.png` });

  const SITE = "https://reyanshgupta1000-dev.github.io/secret-letters/", here = (l) => l.replace(SITE, start);
  const L = await visit({ width: 390, height: 900 }); await L.addInitScript(() => { window.shared = []; navigator.share = async (d) => { window.shared.push(d); }; navigator.canShare = () => true; Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => { window.copied = t; } } }); });
  await L.goto(start); await L.fill("#to", "Ana"); await L.fill("#body", "Linked, amber falcon 🎈 más"); await L.fill("#pin", "7531"); await L.fill("#hint", "año 🎂"); await L.click("#seal"); await L.waitForSelector("#done:not([hidden])"); if (shots) await L.screenshot({ path: `${shots}/${tag}6.png` });
  await L.click("#copylink"); const link = await L.evaluate(() => window.copied); await L.click("#share"); const sent = await L.evaluate(() => window.shared[0]);
  ok(tag + ": Copy link and Share give a short locked link to the site", sent.url === link && link.startsWith(tag === "file" ? SITE : start) && link.length < 400 && !JSON.stringify(sent).includes("7531"));
  const p1 = await visit(); await p1.goto(here(link)); ok(tag + ": the link shows the hint", (await p1.innerText("#rhint span")) === "año 🎂"); await p1.fill("#rpin", "0000"); await p1.click("#openb"); await has(p1, "rmsg", /That's not it/); await p1.fill("#rpin", "7531"); await p1.click("#openb"); await p1.waitForSelector("#read:not([hidden])");
  ok(tag + ": the link asks for the PIN on another device, then opens", (await p1.innerText("#obody")) === "Linked, amber falcon 🎈 más" && (await p1.innerText("#oto")) === "To Ana"); await p1.click("#back"); await p1.waitForSelector("#write:not([hidden])");
  await L.check("#openlink"); await L.click("#copylink"); const free = await L.evaluate(() => window.copied); const p2 = await visit(); await p2.goto(here(free)); await p2.waitForSelector("#read:not([hidden])"); ok(tag + ": the no-PIN link opens by itself", (await p2.innerText("#obody")).includes("amber falcon"));
  const p3 = await visit(); await p3.goto(here(free).slice(0, -9)); await p3.waitForSelector("#info:not([hidden])"); const p4 = await visit(); await p4.goto(here(link).replace(/(#l=.{40}).*/, "$1")); await p4.waitForSelector("#info:not([hidden])"); ok(tag + ": cut-off links say so", /missing/.test(await p3.innerText("#ip")) && /missing/.test(await p4.innerText("#ip")));
  await L.click('nav a[data-view="mine"]'); await L.locator("#list button", { hasText: "Copy link" }).click(); await L.waitForFunction((l) => window.copied === l, link); ok(tag + ": My letters copies the link again", true);
  await L.click('nav a[data-view="write"]'); await L.click("#new"); await L.fill("#body", "x".repeat(9000)); await L.fill("#pin", "7531"); await L.click("#seal"); await L.waitForSelector("#done:not([hidden])"); ok(tag + ": a letter too long for a link offers the file", await L.isHidden("#copylink") && await L.isVisible("#getfile"));

  await a.click("#gear"); await a.click("label:has(#mode-dark)"); ok(tag + ": admin and accounts are hidden", await a.isHidden("#adminbox") && await a.isHidden("#accb")); await a.click("#setx"); if (shots) await a.screenshot({ path: `${shots}/${tag}5.png` });
  const [site, siteName] = await grab(a, a.locator("#getsite"), tag + "-site.html"), copy = await readFile(fileURLToPath(site), "utf8");
  const z = await visit(); await z.goto(site); await z.waitForSelector("#write:not([hidden])");
  ok(tag + ": the downloaded website works and holds no letters", siteName === "Secret letters.html" && !copy.includes('"salt":"') && (await z.locator("#list li").count()) === 0);
  const [copy2] = await grab(z, z.locator("#getsite"), tag + "-site2.html"); ok(tag + ": and can download itself", (await readFile(fileURLToPath(copy2), "utf8")) === copy);
  const row = a.locator("#list li", { hasText: "To Maya" }).locator("button", { hasText: "Delete" }); await a.click('nav a[data-view="mine"]'); await row.click(); await row.click(); await has(a, "smsg", /deleted/); ok(tag + ": deleting works", (await a.locator("#list li").count()) === 1);
}
// The free AI, played by this test: the real service has daily limits.
async function smart() {
  const p = await visit(), asked = []; let mode = "ok", waits = 1;
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-expose-headers": "Retry-After" };
  const png = await p.evaluate(() => { const c = document.createElement("canvas"); c.width = 1024; c.height = 768; const g = c.getContext("2d"); g.fillStyle = "#e33"; g.fillRect(0, 0, 1024, 768); return c.toDataURL().split(",")[1]; });
  await p.route(/pollinations\.ai/, async (route) => {
    const q = route.request(); if (q.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    asked.push(q.url() + " " + (q.postData() || ""));
    if (q.url().startsWith("https://text.")) return mode === "ok" ? route.fulfill({ json: { choices: [{ message: { content: '"**Happy birthday!** Dragons love you."' } }] }, headers: cors }) : route.fulfill({ status: 402, json: {}, headers: cors });
    if (mode !== "ok") return route.fulfill({ status: 500, body: "", headers: cors });
    if (waits-- > 0) return route.fulfill({ status: 402, headers: { ...cors, "retry-after": "1" }, json: {} });
    return route.fulfill({ body: Buffer.from(png, "base64"), contentType: "image/png", headers: cors });
  });
  const tell = async (t, end) => { await p.fill("#ask", t); await p.click("#send"); await p.waitForFunction((s) => document.querySelector("#stop").hidden && new RegExp(s).test(document.querySelector("#log").innerText), end.source, { timeout: 60000 }); };
  await p.goto("http://127.0.0.1:3200/"); ok("AI: people are told before they use it", /Pollinations/.test(await p.innerText("#log")) && !asked.length);
  await tell("write a birthday letter to Leo with a picture of a dragon eating cake and the pin 9753 and the hint our lucky number", /Locked/); if (shots) await p.screenshot({ path: `${shots}/ai1.png` });
  ok("AI: it wrote the letter and made the picture", asked.length === 3 && asked.some((x) => /dragon%20eating%20cake/.test(x)) && asked[0].includes("birthday letter to Leo"));
  ok("AI: the PIN and hint were never sent", !/9753|lucky/.test(asked.join(" ")));
  await p.click('nav a[data-view="mine"]'); await p.click("#list li button"); await p.waitForSelector("#read:not([hidden])"); ok("AI: the words are clean", (await p.innerText("#obody")) === "Happy birthday! Dragons love you." && (await p.locator("#opics img").count()) === 1);
  mode = "down"; await p.click('nav a[data-view="write"]'); await tell("write a thank you letter to Mom with a picture of a red heart and the code is 8642", /reached its limit[^]*Locked[^]*Locked|reached its limit[^]*Locked/);
  ok("AI: when it's used up, the built-in letter and drawing step in", !/8642/.test(asked.join(" ")) && await p.isVisible("#done"));
  mode = "ok"; await p.click("#again"); await p.fill("#body", "Old words."); await tell("make it funnier", /make it funnier\s+Watch/); ok("AI: it can change a letter", (await p.inputValue("#body")).startsWith("Happy birthday") && asked.at(-1).includes("Old words."));
  const n = asked.length; await p.click("#gear"); await p.uncheck("#smart"); await p.click("#setx"); await p.reload(); await tell("write a letter to Bo that says hi there", /PIN when/); ok("AI: off means nothing is sent", asked.length === n);
}
try { await Promise.all([smart(), whole(pathToFileURL(plain).href, "file"), whole("http://127.0.0.1:3200/", "web")]); } catch (e) { bad++; console.log("FAIL " + e.message.split("\n").slice(0, 4).join(" | ")); }
ok("no page errors " + errors.join("; "), !errors.length);
ok("nothing loads from the internet " + outside.slice(0, 3).join(" "), !outside.length);
await browser.close(); host.close(); await rm(dir, { recursive: true });
process.exit(bad ? 1 : 0);
