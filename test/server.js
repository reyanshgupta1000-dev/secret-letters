// Serves the site locally against the Firebase emulators.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import helper from "../api/helper.js";

const root = fileURLToPath(new URL("../public/", import.meta.url));
const types = { html: "text/html", js: "text/javascript", css: "text/css" };
const PROJECT = process.env.GCLOUD_PROJECT;

export function start(port) {
  const server = http.createServer(async (req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    if (path === "/api/helper") {
      let raw = "";
      for await (const c of req) raw += c;
      try { req.body = raw ? JSON.parse(raw) : {}; } catch { req.body = {}; }
      res.status = (n) => { res.statusCode = n; return res; };
      res.json = (o) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); return res; };
      return helper(req, res);
    }
    if (path === "/config.js") {
      res.setHeader("content-type", types.js);
      return res.end(`export const firebaseConfig={apiKey:"demo",authDomain:"localhost",projectId:"${PROJECT}",appId:"demo",emulators:true};export const signInWith=["google","email"];`);
    }
    const name = path === "/" ? "index.html" : path.slice(1);
    if (!/^[\w-]+\.(html|js|css)$/.test(name)) return res.writeHead(404).end();
    try {
      const file = await readFile(root + name);
      res.setHeader("content-type", types[name.split(".").pop()]);
      res.end(file);
    } catch { res.writeHead(404).end(); }
  });
  return new Promise((ok) => server.listen(port, "127.0.0.1", () => ok(server)));
}

export async function setOwner(email, passcode) {
  const r = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/${PROJECT}/databases/(default)/documents/config/admin`, {
    method: "PATCH",
    headers: { authorization: "Bearer owner", "content-type": "application/json" },
    body: JSON.stringify({ fields: { email: { stringValue: email }, passcode: { stringValue: passcode } } }),
  });
  if (!r.ok) throw new Error(await r.text());
}
