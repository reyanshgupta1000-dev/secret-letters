// Checks firestore.rules: who can and can't read or write what.
import { readFile } from "node:fs/promises";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, getDoc, getDocs, setDoc, deleteDoc, collection, collectionGroup, query, where, writeBatch, serverTimestamp, Bytes, updateDoc } from "firebase/firestore";

export default async function run(log) {
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(":");
  const env = await initializeTestEnvironment({ projectId: process.env.GCLOUD_PROJECT, firestore: { host, port: +port, rules: await readFile("firestore.rules", "utf8") } });
  const as = (uid, email, ok = true) => env.authenticatedContext(uid, { email, email_verified: ok }).firestore();
  const ann = as("ann", "ann@example.com"), bob = as("bob", "bob@example.com"), anon = env.unauthenticatedContext().firestore();
  const own = as("own", "Owner@example.com"), fake = as("fake", "owner@example.com", false);
  const id = "a".repeat(32), key = { by: "ann", byName: "Ann", code: "c".repeat(26), key: "k".repeat(44), parts: 1, to: "Bob", photos: 0, at: 1 };
  const write = (db, id, k = key, size = 10) => {
    const b = writeBatch(db);
    b.set(doc(db, "keys", id), k);
    b.set(doc(db, "letters", id), { v: 1, salt: "s", iv: "i", parts: 1 });
    b.set(doc(db, "letters", id, "parts", "p0"), { d: Bytes.fromUint8Array(new Uint8Array(size)) });
    return b.commit();
  };
  const session = (db, uid, passcode, at = serverTimestamp()) => setDoc(doc(db, "adminSessions", uid), { passcode, at });
  const today = "ann_2026-01-01";
  const checks = [
    ["signed-out people can't save letters", () => assertFails(write(anon, id))],
    ["nobody can save a letter in someone else's name", () => assertFails(write(bob, id))],
    ["a writer can save a letter", () => assertSucceeds(write(ann, id))],
    ["a full-size photo part fits", () => assertSucceeds(write(ann, "d".repeat(32), key, 700000))],
    ["an oversized part is refused", () => assertFails(write(ann, "e".repeat(32), key, 700001))],
    ["nobody can overwrite a letter", () => assertFails(setDoc(doc(bob, "letters", id), { v: 1, salt: "x", iv: "x", parts: 1 }))],
    ["even its writer can't change a sealed letter", () => assertFails(setDoc(doc(ann, "letters", id), { v: 1, salt: "x", iv: "x", parts: 1 }))],
    ["nobody can add parts to someone else's letter", () => assertFails(setDoc(doc(bob, "letters", id, "parts", "p1"), { d: Bytes.fromUint8Array(new Uint8Array(1)) }))],
    ["a link holder can fetch the locked letter signed out", () => assertSucceeds(getDoc(doc(anon, "letters", id)))],
    ["and its parts", () => assertSucceeds(getDoc(doc(anon, "letters", id, "parts", "p0")))],
    ["nobody can list letters", () => assertFails(getDocs(collection(ann, "letters")))],
    ["nobody can list parts", () => assertFails(getDocs(collectionGroup(ann, "parts")))],
    ["a writer sees their own keys", () => assertSucceeds(getDocs(query(collection(ann, "keys"), where("by", "==", "ann"))))],
    ["other people can't read a key", () => assertFails(getDoc(doc(bob, "keys", id)))],
    ["signed-out people can't read a key", () => assertFails(getDoc(doc(anon, "keys", id)))],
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
    ["other people can't delete a letter", () => assertFails(deleteDoc(doc(bob, "letters", id)))],
    ["its writer can", () => { const b = writeBatch(ann); b.delete(doc(ann, "letters", id, "parts", "p0")); b.delete(doc(ann, "letters", id)); b.delete(doc(ann, "keys", id)); return assertSucceeds(b.commit()); }],
  ];
  let bad = 0;
  for (const [name, f] of checks) try { await f(); } catch (e) { bad++; log("FAIL rules: " + name + " (" + String(e.message).slice(0, 160) + ")"); }
  log(`rules: ${checks.length - bad} of ${checks.length} passed`);
  await env.cleanup();
  return bad;
}
