// Puts the page, styles, fonts and code from src/ into one file: public/index.html.
// "node build.js --check" only says whether that file is up to date.
import { readFile, writeFile } from "node:fs/promises";

const read = (p) => readFile(new URL(p, import.meta.url), "utf8");
const font = async (family, weight, file) => {
  const data = (await readFile(new URL(`node_modules/@fontsource/${file}.woff2`, import.meta.url))).toString("base64");
  return `@font-face{font-family:"${family}";font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${data}) format("woff2")}`;
};
const app = (await read("src/app.js")).trim();
if (/<\/script|<!--/i.test(app)) throw new Error("src/app.js can't contain a closing script tag or an HTML comment");
const fonts = await Promise.all([
  font("Kalam", 400, "kalam/files/kalam-latin-400-normal"),
  font("Nunito Sans", 400, "nunito-sans/files/nunito-sans-latin-400-normal"),
  font("Nunito Sans", 700, "nunito-sans/files/nunito-sans-latin-700-normal"),
  font("Yeseva One", 400, "yeseva-one/files/yeseva-one-latin-400-normal"),
]);
const style = (await read("src/style.css")).trim();
const page = (await read("src/index.html"))
  .replace("/*FONTS*/", () => "/* Kalam, Nunito Sans and Yeseva One, under the SIL Open Font License 1.1 */\n" + fonts.join("\n"))
  .replace("/*STYLE*/", () => style)
  .replace("/*APP*/", () => app);

if (process.argv.includes("--check")) {
  if ((await read("public/index.html").catch(() => "")) !== page) { console.error("public/index.html is out of date. Run: npm run build"); process.exit(1); }
  console.log("build: up to date");
} else {
  await writeFile(new URL("public/index.html", import.meta.url), page);
  console.log(`public/index.html written, ${Math.round(page.length / 1024)} KB`);
}
