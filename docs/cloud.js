// Optional accounts and admin mode. Only loaded when config.js lists ways to sign in.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithPopup, signOut, GoogleAuthProvider, GithubAuthProvider, OAuthProvider, createUserWithEmailAndPassword, signInWithEmailAndPassword, sendPasswordResetEmail, sendEmailVerification, connectAuthEmulator } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import { getFirestore, doc, getDocs, setDoc, deleteDoc, collection, query, where, serverTimestamp, connectFirestoreEmulator } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore-lite.js";

let auth, db;
export function start(config) {
  const app = initializeApp(config);
  auth = getAuth(app); db = getFirestore(app);
  if (config.emulators) { // tests only
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    connectFirestoreEmulator(db, "127.0.0.1", 8085);
  }
}

async function retry(f) {
  try { return await f(); } catch (e) {
    if (e?.code !== "unavailable") throw e;
    await new Promise((r) => setTimeout(r, 600 + Math.random() * 600));
    return f();
  }
}
const rowsOf = (q) => q.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => r.key);

export const list = async (me) => rowsOf(await retry(() => getDocs(query(collection(db, "keys"), where("by", "==", me.uid)))));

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
