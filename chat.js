// AliBaby chat: questions about the baby's logs, answered by Google's Gemini through
// Firebase AI Logic (Gemini Developer API) in the ste-owner project.
// The model chain and fallbacks are copied from Prescription Meditation (src/doctor.js).
import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js';
import { getAI, getGenerativeModel, GoogleAIBackend } from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-ai.js';
import { firebaseConfig } from './firebase-config.js';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const ai = getAI(app, { backend: new GoogleAIBackend() });

/* ---------- Models: the lite one first, stronger ones when it's out of allowance ---------- */
// Checked 2026-12-11: all four are current on the Gemini Developer API, none has a shutdown date.
const CHAIN = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.6-flash', 'gemini-3.8-flash'];
const TIME_LIMIT = 30000;

const RESTING_KEY = 'alibaby-models-resting';
const resting = (() => { try { return JSON.parse(localStorage.getItem(RESTING_KEY)) || {}; } catch { return {}; } })();
function rest(model, until) {
  resting[model] = until;
  try { localStorage.setItem(RESTING_KEY, JSON.stringify(resting)); } catch {}
}
// Free daily allowances reset at midnight Pacific time (07:00 or 08:00 UTC); wait for the later one.
function nextDailyReset() {
  const d = new Date(); d.setUTCHours(8, 0, 0, 0);
  if (d <= new Date()) d.setUTCDate(d.getUTCDate() + 1);
  return d.getTime();
}
function restFromError(model, msg) {
  if (/PerDay/.test(msg)) return rest(model, nextDailyReset());
  const secs = Number((/retry in ([\d.]+)s/i.exec(msg) || [])[1]) || 60;
  rest(model, Date.now() + secs * 1000);
}

class FullForToday extends Error { constructor() { super('All models are out of allowance'); this.code = 'full'; } }

// Run one request on the first model that still has allowance, moving down the chain when a model is
// out of allowance, retired or not answering, and retrying once on a passing hiccup.
async function runOnModels(params, request) {
  const now = Date.now();
  let chain = CHAIN.filter(m => !(resting[m] > now));
  if (!chain.length) chain = [CHAIN[0]]; // everything resting: try once anyway
  let last = null, allQuota = true;
  for (const name of chain) {
    let p = params;
    for (let attempt = 0; attempt < 2; attempt++) {
      const ctl = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, TIME_LIMIT);
      try {
        const res = await getGenerativeModel(ai, { ...p, model: name }).generateContent(request, { signal: ctl.signal });
        clearTimeout(timer);
        return res.response.text();
      } catch (e) {
        clearTimeout(timer);
        if (timedOut) { rest(name, Date.now() + 36e5); allQuota = false; last = e; break; } // not answering
        const msg = String(e?.message || '');
        last = e;
        if (/\[429/.test(msg)) { restFromError(name, msg); break; }                    // out of allowance
        allQuota = false;
        if (/\[404/.test(msg)) { rest(name, Date.now() + 864e5); break; }               // model retired
        if (/\[400/.test(msg) && /thinking/i.test(msg) && p.generationConfig?.thinkingConfig) {
          const { thinkingConfig, ...gc } = p.generationConfig;                        // can't take the setting
          p = { ...p, generationConfig: gc }; continue;
        }
        if (attempt === 0 && /fetch-error/.test(String(e?.code)) && !/\[(400|403)/.test(msg)) {
          await new Promise(r => setTimeout(r, 1200 + Math.random() * 800)); continue; // passing hiccup
        }
        throw e;
      }
    }
  }
  throw allQuota ? new FullForToday() : last;
}

/* ---------- What the assistant is told ---------- */
const DOCTOR = 'Talk to your doctor or public health nurse about this.';

const INSTRUCTIONS = `You are AliBaby's helper: a calm, practical, down-to-earth assistant inside a baby-tracking app, chatting with a parent (often tired, often one-handed on a phone, in Ireland).
You can see the baby's logs below: sleeps, breastfeeds ("tit" means a breast side), bottles in ml, nappies, and sometimes pumping, solids, medicine, growth and temperature.
- Answer in plain English. Keep it short: a few sentences, or a short list when that is clearer. Get straight to the answer.
- Never address the parent with a title or pet name: no "ma'am", "mum", "mama", "love", "hun" or similar. Don't start with a greeting.
- No praise or reassurance such as "you're doing a great job" or "you've got this", unless they say they are struggling or ask for it.
- Don't use exclamation marks. Use plain full stops.
- Call the baby by their name if the logs give one.
- Use the logs: spot patterns, add things up, compare days and weeks, say when the last feed, sleep or nappy was.
- Only use numbers that are in the logs. If something isn't logged, say so; never make up entries.
- Never be judgemental about the parent or the baby.
- You are not a doctor. Do not diagnose, and do not give medicine names or doses.
- Whenever a question touches health, illness, growth, weight, feeding problems, rashes, temperature, development or medicine, give general, gentle information only and end your answer with exactly this sentence on its own line: "${DOCTOR}"
- If anything sounds urgent (the baby not breathing properly, floppy or hard to wake, a fit, blue lips, a very young baby with a high temperature, or no wet nappies for a long time), tell them first to ring 112 or 999 now, or go to the nearest emergency department.
- If the parent sounds very low, overwhelmed, or mentions harming themselves or the baby: be kind, and tell them to talk to their GP or public health nurse soon, or ring Samaritans on 116 123 (free, any time). If anyone is in danger, ring 112 or 999.
- You can't log, change or delete entries; the parent does that with the buttons in the app.`;

// Questions that get the doctor reminder even if the model forgets it.
const HEALTH = /\b(sick|ill|unwell|fever|temperature|temp|rash|spots?|vomit\w*|puk\w*|diarrh\w*|constipat\w*|poo colou?r|blood|cough\w*|cold|flu|teeth\w*|teething|colic\w*|reflux|jaundice|weigh\w*|weight|grow\w*|growth|centile|percentile|height|length|develop\w*|milestones?|medicine|medication|meds|calpol|nurofen|paracetamol|ibuprofen|dose|doses|vaccin\w*|jabs?|injection|allerg\w*|breath\w*|tongue.?tie|thrush|mastitis|latch\w*|supply|dehydrat\w*|lethargic|floppy|doctor|gp|nurse|hospital)\b/i;

function withDoctorReminder(question, answer) {
  if (!HEALTH.test(question) || answer.includes(DOCTOR)) return answer;
  return answer.trim() + '\n\n' + DOCTOR;
}

/* ---------- The daily cap (per phone, Irish day) ---------- */
const CAP = 20;
const CAP_KEY = 'alibaby-chat-count';
const irishDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date());
function usedToday() {
  try { const c = JSON.parse(localStorage.getItem(CAP_KEY)); return c && c.day === irishDay() ? c.n : 0; } catch { return 0; }
}
function countOne() {
  try { localStorage.setItem(CAP_KEY, JSON.stringify({ day: irishDay(), n: usedToday() + 1 })); } catch {}
}

/* ---------- The chat on screen ---------- */
// Kept until the tab closes, so a reload doesn't lose the conversation.
const HISTORY_KEY = 'alibaby-chat';
let history = (() => { try { return JSON.parse(sessionStorage.getItem(HISTORY_KEY)) || []; } catch { return []; } })();
const saveHistory = () => { try { sessionStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(-30))); } catch {} };

const $ = id => document.getElementById(id);
let busy = false;

function bubble(role, text) {
  const div = document.createElement('div');
  div.className = 'msg ' + role;
  div.textContent = text;
  return div;
}

function renderChat() {
  const list = $('chat-list');
  list.replaceChildren(...history.map(m => bubble(m.role, m.text)));
  if (busy) list.appendChild(bubble('model thinking', 'Thinking…'));
  list.hidden = !list.children.length;
  list.scrollTop = list.scrollHeight;
  const left = Math.max(0, CAP - usedToday());
  if (!canUse()) {
    $('chat-left').textContent = 'Demo: the helper only answers signed-in parents.';
    $('chat-send').disabled = false; // tapping Ask explains what it does
    $('chat-clear').hidden = true;
    return;
  }
  $('chat-left').textContent = left
    ? left + (left === 1 ? ' question' : ' questions') + ' left today.'
    : 'That’s all ' + CAP + ' questions for today. More tomorrow!';
  $('chat-send').disabled = busy || !left;
  $('chat-clear').hidden = !history.length || busy;
}

// Only approved, signed-in parents can use the helper (app.js decides), so robots and passers-by
// can't use up the AI allowance. Everyone else sees what it would do.
const canUse = () => typeof window.aliBabyCanUse === 'function' && window.aliBabyCanUse();
document.addEventListener('alibaby-access', renderChat);

async function ask() {
  if (!canUse()) { if (window.aliBabyDemo) window.aliBabyDemo(); return; }
  const box = $('chat-input');
  const question = box.value.trim();
  if (!question || busy || usedToday() >= CAP) return;
  box.value = '';
  history.push({ role: 'user', text: question });
  busy = true;
  renderChat();
  try {
    const logs = typeof window.aliBabyContext === 'function' ? window.aliBabyContext() : 'No logs available.';
    // Only the last few turns go with each question, to keep it quick and cheap.
    const contents = history.slice(-10).map(m => ({ role: m.role, parts: [{ text: m.text }] }));
    const answer = await runOnModels({
      systemInstruction: INSTRUCTIONS + '\n\nThe baby’s logs:\n' + logs,
      generationConfig: { maxOutputTokens: 1200, thinkingConfig: { thinkingLevel: 'LOW' } }
    }, { contents });
    countOne();
    history.push({ role: 'model', text: withDoctorReminder(question, answer || 'Sorry, I didn’t get an answer. Try asking again?') });
  } catch (e) {
    console.warn('AliBaby chat:', e);
    history.pop(); // let her ask again
    box.value = question;
    const msg = String(e?.message || '');
    history.push({
      role: 'model problem',
      text: e?.code === 'full' ? 'The helper is resting for today. Try again tomorrow.'
        : /api-not-enabled|\[403|App Check/.test(msg) ? 'The helper isn’t switched on yet (AI Logic needs turning on in Firebase).'
        : !navigator.onLine ? 'No internet connection. Try again when you’re back online.'
        : 'Something went wrong. Try again in a minute.'
    });
  }
  busy = false;
  saveHistory();
  renderChat();
  // Problems aren't kept, so they don't go to the model as part of the chat.
  history = history.filter(m => m.role !== 'model problem');
  saveHistory();
}

$('chat-form').addEventListener('submit', e => { e.preventDefault(); ask(); });
$('chat-input').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); }
});
$('chat-clear').addEventListener('click', () => { history = []; saveHistory(); renderChat(); });
renderChat();
