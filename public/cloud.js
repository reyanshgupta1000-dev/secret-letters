// Accounts and links, kept in Firebase. Only loaded when config.js has Firebase settings.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithPopup, signOut, GoogleAuthProvider, GithubAuthProvider, OAuthProvider, createUserWithEmailAndPassword, signInWithEmailAndPassword, sendPasswordResetEmail, sendEmailVerification, connectAuthEmulator } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import { getFirestore, doc, getDoc, getDocs, setDoc, deleteDoc, collection, query, where, writeBatch, serverTimestamp, Bytes, connectFirestoreEmulator } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore-lite.js";
import { firebaseConfig } from "./config.js";

const app = initializeApp(firebaseConfig), auth = getAuth(app), db = getFirestore(app);
// npm run dev uses the local emulators, never the real database
if (firebaseConfig.emulators) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8085);
}

const PART = 700000; // a Firestore document holds at most 1 MB, so letters are stored in parts
async function retry(f) {
  try { return await f(); } catch (e) {
    if (e?.code !== "unavailable") throw e;
    await new Promise((r) => setTimeout(r, 600 + Math.random() * 600));
    return f();
  }
}
const rowsOf = (q) => q.docs.map((d) => ({ id: d.id, ...d.data() }));

// ---------- letters
export async function save(row, { salt, iv, data }, me) {
  const { id, ...rest } = row, parts = Math.ceil(data.length / PART), all = writeBatch(db);
  // one batch: either the whole letter is saved or none of it
  all.set(doc(db, "keys", id), { ...rest, by: me.uid, byName: (me.displayName || me.email || "").slice(0, 200), parts });
  all.set(doc(db, "letters", id), { v: 1, salt, iv, parts });
  for (let i = 0; i < parts; i++) all.set(doc(db, "letters", id, "parts", "p" + i), { d: Bytes.fromUint8Array(data.subarray(i * PART, (i + 1) * PART)) });
  await retry(() => all.commit());
}
export const list = async (me) => rowsOf(await retry(() => getDocs(query(collection(db, "keys"), where("by", "==", me.uid)))));
export async function get(id) {
  const h = await retry(() => getDoc(doc(db, "letters", id)));
  if (!h.exists()) throw { say: "This letter isn't here. It may have been deleted, or the link is incomplete." };
  const { salt, iv, parts } = h.data();
  const got = await Promise.all(Array.from({ length: parts }, (_, i) => retry(() => getDoc(doc(db, "letters", id, "parts", "p" + i)))));
  if (got.some((g) => !g.exists())) throw { say: "Part of this letter is missing. Ask the sender for a new one." };
  return { salt, iv, data: new Uint8Array(await new Blob(got.map((g) => g.data().d.toUint8Array())).arrayBuffer()) };
}
export async function remove(row) {
  const all = writeBatch(db);
  for (let i = 0; i < row.parts; i++) all.delete(doc(db, "letters", row.id, "parts", "p" + i));
  all.delete(doc(db, "letters", row.id));
  all.delete(doc(db, "keys", row.id));
  await all.commit();
}

// ---------- admin mode: the database rules check the account and the passcode
export const startAdmin = (passcode) => retry(() => setDoc(doc(db, "adminSessions", auth.currentUser.uid), { passcode, at: serverTimestamp() }));
export const endAdmin = async () => { if (auth.currentUser) await deleteDoc(doc(db, "adminSessions", auth.currentUser.uid)); };
export const listAll = async () => rowsOf(await retry(() => getDocs(collection(db, "keys"))));

// ---------- accounts
const providers = { google: () => new GoogleAuthProvider(), github: () => new GithubAuthProvider(), microsoft: () => new OAuthProvider("microsoft.com") };
export const onUser = (f) => onAuthStateChanged(auth, f);
export const token = async () => auth.currentUser?.getIdToken();
export const signInWith = (name) => signInWithPopup(auth, providers[name]());
export const emailSignIn = (email, password) => signInWithEmailAndPassword(auth, email, password);
export async function emailSignUp(email, password) {
  const { user } = await createUserWithEmailAndPassword(auth, email, password);
  sendEmailVerification(user).catch(() => {});
}
export const resetPassword = (email) => sendPasswordResetEmail(auth, email);
export const leave = () => signOut(auth);
