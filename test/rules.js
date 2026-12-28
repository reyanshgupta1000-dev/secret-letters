// Checks firestore.rules: who can and can't read or write what.
import { readFile } from "node:fs/promises";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { createHash } from "node:crypto";
import { doc, getDoc, getDocs, setDoc, deleteDoc, collection, query, where, writeBatch, serverTimestamp, Bytes, updateDoc } from "firebase/firestore";

export default async function run(log) {
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(":");
  const env = await initializeTestEnvironment({ projectId: process.env.GCLOUD_PROJECT, firestore: { host, port: +port, rules: await readFile("firestore.rules", "utf8") } });
  const as = (uid, email, ok = true) => env.authenticatedContext(uid, { email, email_verified: ok }).firestore();
  const ann = as("ann", "ann@example.com"), bob = as("bob", "bob@example.com"), anon = env.unauthenticatedContext().firestore();
  const own = as("own", "Owner@example.com"), fake = as("fake", "owner@example.com", false);
  const id = "a".repeat(32), id2 = "b".repeat(32), id3 = "c".repeat(32), tok = "t".repeat(26), del = createHash("sha256").update(tok).digest("hex");
  const key = { by: "ann", byName: "Ann", code: "Purple tigers!", key: "k".repeat(44), tok, to: "Bob", photos: 0, at: 1 }, nobody = { ...key, by: null, byName: "" };
  const letter = (size = 10) => ({ v: 2, iv: "i".repeat(16), del, d: Bytes.fromUint8Array(new Uint8Array(size)) });
  const write = (db, id, k = key, size) => { const b = writeBatch(db); b.set(doc(db, "keys", id), k); b.set(doc(db, "letters", id), letter(size)); return b.commit(); };
  const wipe = (db, id, t = tok) => { const b = writeBatch(db); for (const c of ["letters", "keys"]) b.set(doc(db, c, id), { gone: true, tok: t }); return b.commit(); };
  const session = (db, uid, passcode, at = serverTimestamp()) => setDoc(doc(db, "adminSessions", uid), { passcode, at });
  const today = "ann_2026-01-01";
  const checks = [
    ["anyone can save a letter, signed out", () => assertSucceeds(write(anon, id2, nobody))],
    ["a signed-in writer can save one", () => assertSucceeds(write(ann, id))],
    ["nobody can save a letter in someone else's name", () => assertFails(write(bob, id3))],
    ["not even signed out", () => assertFails(write(anon, id3))],
    ["a letter full of photos fits", () => assertSucceeds(write(anon, "d".repeat(32), nobody, 1000000))],
    ["an oversized letter is refused", () => assertFails(write(anon, id3, nobody, 1000001))],
    ["a letter needs its key", () => assertFails(setDoc(doc(anon, "letters", id3), letter()))],
    ["and a key needs its letter", () => assertFails(setDoc(doc(anon, "keys", id3), nobody))],
    ["a secret word can't be too short", () => assertFails(write(anon, id3, { ...nobody, code: "ab" }))],
    ["or too long", () => assertFails(write(anon, id3, { ...nobody, code: "a".repeat(81) }))],
    ["nobody can overwrite a letter", () => assertFails(write(anon, id, nobody))],
    ["even its writer can't change a locked letter", () => assertFails(setDoc(doc(ann, "letters", id), letter()))],
    ["a letter can be fetched by its exact place", () => assertSucceeds(getDoc(doc(anon, "letters", id)))],
    ["nobody can list letters", () => assertFails(getDocs(collection(ann, "letters")))],
    ["a writer sees their own keys", () => assertSucceeds(getDocs(query(collection(ann, "keys"), where("by", "==", "ann"))))],
    ["other people can't read a key", () => assertFails(getDoc(doc(bob, "keys", id)))],
    ["signed-out people can't read a key", () => assertFails(getDoc(doc(anon, "keys", id2)))],
    ["signed-out people can't list signed-out keys", () => assertFails(getDocs(query(collection(anon, "keys"), where("by", "==", null))))],
    ["other people can't query for a writer's keys", () => assertFails(getDocs(query(collection(bob, "keys"), where("by", "==", "ann"))))],
    ["the passcode can't be read, even by the owner", () => assertFails(getDoc(doc(own, "config", "admin")))],
    ["the owner can't change it from the site", () => assertFails(setDoc(doc(own, "config", "admin"), { email: "x", passcode: "1" }))],
    ["the right passcode is refused on another account", () => assertFails(session(bob, "bob", "4455"))],
    ["and on an unverified copy of the owner's email", () => assertFails(session(fake, "fake", "4455"))],
    ["the owner can't list letters before the passcode", () => assertFails(getDocs(collection(own, "keys")))],
    ["the owner is refused with a wrong passcode", () => assertFails(session(own, "own", "1111"))],
    ["admin mode can't be stretched past an hour", () => assertFails(session(own, "own", "4455", new Date(Date.now() + 9e7)))],
    ["the owner gets in with the passcode", () => assertSucceeds(session(own, "own", "4455"))],
    ["then sees every key", () => assertSucceeds(getDocs(collection(own, "keys")))],
    ["other people still don't", () => assertFails(getDocs(collection(bob, "keys")))],
    ["admin mode expires", async () => {
      await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), "adminSessions", "own"), { passcode: "4455", at: new Date(Date.now() - 3660e3) }));
      await assertFails(getDocs(collection(own, "keys")));
    }],
    ["the helper count starts at 1", () => assertFails(setDoc(doc(ann, "usage", today), { n: -5 }))],
    ["and goes up", async () => { for (let n = 1; n <= 20; n++) await assertSucceeds(setDoc(doc(ann, "usage", today), { n })); }],
    ["but not past the limit", () => assertFails(updateDoc(doc(ann, "usage", today), { n: 21 }))],
    ["and can't be reset or deleted", async () => { await assertFails(setDoc(doc(ann, "usage", today), { n: 1 })); await assertFails(deleteDoc(doc(ann, "usage", today))); }],
    ["or touched by others", () => assertFails(setDoc(doc(bob, "usage", "ann_2026-01-02"), { n: 1 }))],
    ["a letter can't be wiped without its delete token", () => assertFails(wipe(bob, id, "x".repeat(26)))],
    ["or removed outright", () => assertFails(deleteDoc(doc(ann, "letters", id)))],
    ["its writer can wipe it", () => assertSucceeds(wipe(anon, id))],
    ["and it can't be brought back", () => assertFails(write(ann, id))],
  ];
  let bad = 0;
  for (const [name, f] of checks) try { await f(); } catch (e) { bad++; log("FAIL rules: " + name + " (" + String(e.message).slice(0, 160) + ")"); }
  log(`rules: ${checks.length - bad} of ${checks.length} passed`);
  await env.cleanup();
  return bad;
}
