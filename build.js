// Puts the page, styles, fonts and code from src/ into one file: docs/index.html.
// "node build.js --check" only says whether that file is up to date.
import { readFile, writeFile } from "node:fs/promises";
import config from "./src/config.js";

const read = (p) => readFile(new URL(p, import.meta.url), "utf8");
const font = async (family, weight, file) => {
  const data = (await readFile(new URL(`node_modules/@fontsource/${file}.woff2`, import.meta.url))).toString("base64");
  return `@font-face{font-family:"${family}";font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${data}) format("woff2")}`;
};
const settings = config.projectId.startsWith("PASTE_") ? null : config; // no Firebase yet: letter files
const app = (await read("src/app.js")).trim().replace("/*CONFIG*/null", () => JSON.stringify(settings)).replace("/*SITE*/null", () => JSON.stringify(config.site));
if (/<\/script|<!--/i.test(app)) throw new Error("src/app.js can't contain a closing script tag or an HTML comment");
const fonts = await Promise.all([
  font("Geist", 400, "geist-sans/files/geist-sans-latin-400-normal"),
  font("Geist", 600, "geist-sans/files/geist-sans-latin-600-normal"),
  font("Geist", 800, "geist-sans/files/geist-sans-latin-800-normal"),
]);
const style = (await read("src/style.css")).trim();
const page = (await read("src/index.html"))
  .replace("/*FONTS*/", () => "/* Geist, under the SIL Open Font License 1.1 */\n" + fonts.join("\n"))
  .replace("/*STYLE*/", () => style)
  .replace("/*APP*/", () => app);

if (process.argv.includes("--check")) {
  if ((await read("docs/index.html").catch(() => "")) !== page) { console.error("docs/index.html is out of date. Run: npm run build"); process.exit(1); }
  console.log("build: up to date");
} else {
  await writeFile(new URL("docs/index.html", import.meta.url), page);
  console.log(`docs/index.html written, ${Math.round(page.length / 1024)} KB`);
}
