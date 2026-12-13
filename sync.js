// AliBaby sync: Google sign-in and the "alibaby" Firestore database (inside ste-owner).
// One shared "baby log" per baby: babies/{babyId} lists its members (you, and a partner
// if you invite one), and each entry is stored at babies/{babyId}/events/{entry ID}.
// users/{your user ID} remembers which baby log is yours.
// Firestore keeps its own copy on the device, so logging still works without signal
// and catches up when the phone is back online.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, collection, doc, getDoc, getDocs, setDoc,
  updateDoc, deleteDoc, onSnapshot, arrayUnion, writeBatch
} from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js';
import { firebaseConfig, DATABASE_ID } from './firebase-config.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = initializeFirestore(app, { localCache: persistentLocalCache() }, DATABASE_ID);

const userRef = uid => doc(db, 'users', uid);
const babyRef = babyId => doc(db, 'babies', babyId);
const eventsOf = babyId => collection(db, 'babies', babyId, 'events');
const inviteRef = code => doc(db, 'invites', code);
const cacheKey = uid => 'alibaby-baby-' + uid;
const INVITE_HOURS = 24;

function makeId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
}

/** Calls back with the signed-in user, or null when signed out. */
export function watchUser(cb) {
  return onAuthStateChanged(auth, cb);
}

export function signIn() {
  return signInWithPopup(auth, new GoogleAuthProvider());
}

export function signOutUser() {
  return signOut(auth);
}

/** Finds this person's baby log, or makes a new one the first time they sign in. */
export async function findOrMakeBaby(uid) {
  const cached = localStorage.getItem(cacheKey(uid));
  if (cached) return cached;
  const me = await getDoc(userRef(uid));
  let babyId = me.exists() ? me.data().babyId : null;
  if (!babyId) {
    babyId = makeId();
    await setDoc(babyRef(babyId), { members: [uid], createdBy: uid, created: Date.now() });
    await setDoc(userRef(uid), { babyId }, { merge: true });
    // Stage 1 kept entries at users/{uid}/events: copy any into the new baby log.
    try {
      const old = await getDocs(collection(db, 'users', uid, 'events'));
      await Promise.all(old.docs.map(d => setDoc(doc(eventsOf(babyId), d.id), d.data())));
    } catch (e) { /* nothing to copy */ }
  }
  localStorage.setItem(cacheKey(uid), babyId);
  return babyId;
}

/** Calls back with the baby log's details (who shares it) whenever they change. */
export function watchBaby(babyId, cb, onError) {
  return onSnapshot(babyRef(babyId), snap => cb(snap.exists() ? snap.data() : null), onError);
}

/** Calls back with the full list of entries whenever it changes; onError on failure. */
export function watchEvents(babyId, cb, onError) {
  return onSnapshot(eventsOf(babyId), snap => cb(snap.docs.map(d => d.data())), onError);
}

export function saveEventRemote(babyId, ev) {
  return setDoc(doc(eventsOf(babyId), ev.id), ev);
}

/** Saves many entries at once (used by the Huckleberry import), in batches of 400. */
export async function saveManyRemote(babyId, list) {
  for (let i = 0; i < list.length; i += 400) {
    const batch = writeBatch(db);
    list.slice(i, i + 400).forEach(ev => batch.set(doc(eventsOf(babyId), ev.id), ev));
    await batch.commit();
  }
}

export function deleteEventRemote(babyId, id) {
  return deleteDoc(doc(eventsOf(babyId), id));
}

/** Makes a 6-letter code a partner can type to join this baby log. Works for 24 hours. */
export async function makeInvite(babyId, uid) {
  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I/L, to avoid mix-ups
  let code = '';
  for (let i = 0; i < 6; i++) code += letters[Math.floor(Math.random() * letters.length)];
  await setDoc(inviteRef(code), { babyId, createdBy: uid, expires: Date.now() + INVITE_HOURS * 3600000 });
  return code;
}

/** Joins the baby log a code points to. Throws Error('bad-code') if the code is wrong or old. */
export async function joinWithCode(uid, code) {
  const inv = await getDoc(inviteRef(code));
  if (!inv.exists() || inv.data().expires < Date.now()) throw new Error('bad-code');
  const { babyId } = inv.data();
  await updateDoc(babyRef(babyId), { members: arrayUnion(uid), joinCode: code });
  await setDoc(userRef(uid), { babyId }, { merge: true });
  localStorage.setItem(cacheKey(uid), babyId);
  deleteDoc(inviteRef(code)).catch(() => {}); // codes work once
  return babyId;
}

/** Saves the baby's details and settings (name, photo, birth date, times) on the shared log. */
export function saveProfile(babyId, profile) {
  return updateDoc(babyRef(babyId), { profile });
}

/** Saves this parent's own name. */
export function saveMyName(uid, name) {
  return setDoc(userRef(uid), { name }, { merge: true });
}

/** Forgets the saved baby log on this device (used on sign-out). */
export function forgetBaby(uid) {
  localStorage.removeItem(cacheKey(uid));
}

/** Saves (or with null, clears) a nap, feed or wake-up time set by hand, on the shared log. */
export function saveHandTime(babyId, which, value) {
  return updateDoc(babyRef(babyId), { ['times.' + which]: value });
}

// ---- Who may use AliBaby (access/{user ID}: waiting, allowed or blocked) ----

const accessRef = uid => doc(db, 'access', uid);
const aboutMe = u => ({ name: String(u.displayName || '').slice(0, 100), email: u.email || '', at: Date.now() });

/** Calls back with this person's access entry (or null if they haven't asked yet) whenever it changes,
 *  and whether that answer is confirmed by the database (not just this phone's copy). */
export function watchAccess(uid, cb, onError) {
  return onSnapshot(accessRef(uid), { includeMetadataChanges: true },
    snap => cb(snap.exists() ? snap.data() : null, !snap.metadata.fromCache && !snap.metadata.hasPendingWrites), onError);
}

/** Asks the owner to let this person use AliBaby. */
export function askForAccess(u) {
  return setDoc(accessRef(u.uid), Object.assign(aboutMe(u), { status: 'waiting', how: 'asked' }));
}

/** Uses a partner's invite code while waiting: lets this person in and joins the partner's log.
 *  Throws Error('bad-code') if the code is wrong or old. */
export async function joinByInvite(u, code) {
  let inv;
  try { inv = await getDoc(inviteRef(code)); } catch (e) { throw new Error('bad-code'); }
  if (!inv.exists() || inv.data().expires < Date.now()) throw new Error('bad-code');
  try {
    await setDoc(accessRef(u.uid), Object.assign(aboutMe(u), {
      status: 'allowed', how: 'invite', joinCode: code, invitedBy: inv.data().createdBy
    }));
  } catch (e) { throw new Error('bad-code'); } // e.g. the parent who made the code isn't allowed any more
  return joinWithCode(u.uid, code);
}

/** Owner only: everyone who asked, with their user ID. */
export async function listAccess() {
  const snap = await getDocs(collection(db, 'access'));
  return snap.docs.map(d => Object.assign({ uid: d.id }, d.data()));
}

/** Owner only: allow or block someone. */
export function setAccess(uid, status) {
  return updateDoc(accessRef(uid), { status, decided: Date.now() });
}
