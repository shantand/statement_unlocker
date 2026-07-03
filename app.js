// app.js — orchestration + PDF decryption via pdf.js.
// pdf.js is loaded from CDN for this local spike. It never receives the PDF or
// the identity data — all decryption happens locally in the browser. (The
// Chrome-extension build will vendor pdf.js to satisfy MV3 + work offline.)

import * as pdfjsLib from "https://cdn.jsdelivr.net/npm/pdfjs-dist@4/build/pdf.min.mjs";
import { buildCandidates, identifyPattern, applyCustomPattern, ISSUERS } from "./candidates.js";
import {
  emptyVault, hasVault, clearVault, saveVault, loadVault, slug, ruleKey,
} from "./store.js";

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@4/build/pdf.worker.min.mjs";

const $ = sel => document.querySelector(sel);

// ---- session state ----------------------------------------------------------

const session = {
  passphrase: null,          // set once the vault is unlocked; enables persistence
  vault: emptyVault(),       // { profiles:[{id,label,identity}], rules:{key:patternId} }
  activeProfileId: null,
  bytes: null,               // current PDF
};

// ---- identity form <-> object ----------------------------------------------

const FIELDS = ["name", "dob", "pan", "mobile", "cardLast4", "customerId", "policyNo"];

function readIdentity() {
  const id = {};
  for (const f of FIELDS) id[f] = $("#" + f).value.trim();
  return id;
}
function writeIdentity(id) {
  for (const f of FIELDS) $("#" + f).value = id?.[f] || "";
}

function setStatus(msg, kind = "") {
  const el = $("#status");
  el.textContent = msg;
  el.className = kind;
}
function setVaultMsg(msg, kind = "") {
  const el = $("#vault-msg");
  el.textContent = msg;
  el.className = "hint " + kind;
}

// ---- profiles ---------------------------------------------------------------

function refreshProfileDropdown() {
  const sel = $("#profile");
  sel.innerHTML = "";
  const none = new Option("— new / unsaved —", "");
  sel.appendChild(none);
  for (const p of session.vault.profiles) {
    sel.appendChild(new Option(p.label, p.id));
  }
  sel.value = session.activeProfileId || "";
}

function selectProfile(id) {
  session.activeProfileId = id || null;
  const p = session.vault.profiles.find(x => x.id === id);
  if (p) {
    writeIdentity(p.identity);
    $("#profile-label").value = p.label;
  } else {
    writeIdentity({});
    $("#profile-label").value = "";
  }
}

async function persistVault() {
  if (!session.passphrase) {
    setVaultMsg("Not saved to disk — set a passphrase & Unlock/Save to persist. (Working in memory for now.)", "warn");
    return false;
  }
  session.vault.lastActive = session.activeProfileId; // remember across refresh
  await saveVault(session.vault, session.passphrase);
  return true;
}

async function saveProfile() {
  const label = $("#profile-label").value.trim();
  if (!label) return setVaultMsg("Give this profile a label (e.g. \"John\").", "warn");
  const id = slug(label);
  const identity = readIdentity();
  const existing = session.vault.profiles.find(p => p.id === id);
  if (existing) existing.identity = identity, existing.label = label;
  else session.vault.profiles.push({ id, label, identity });
  session.activeProfileId = id;
  refreshProfileDropdown();
  const saved = await persistVault();
  if (saved) setVaultMsg(`Profile "${label}" saved & encrypted on this device.`, "ok");
}

async function deleteProfile() {
  const id = session.activeProfileId;
  if (!id) return;
  session.vault.profiles = session.vault.profiles.filter(p => p.id !== id);
  for (const k of Object.keys(session.vault.rules)) {
    if (k.startsWith(id + "|")) delete session.vault.rules[k];
  }
  for (const k of Object.keys(session.vault.customRules || {})) {
    if (k.startsWith(id + "|")) delete session.vault.customRules[k];
  }
  session.activeProfileId = null;
  refreshProfileDropdown();
  writeIdentity({});
  await persistVault();
  setVaultMsg("Profile and its learned rules removed.", "ok");
}

// ---- learned rules ----------------------------------------------------------

// All learned patterns for the active profile, in priority order:
// the exact profile+issuer rule first, then any other rule for this profile
// (so "reopen the same file" works even if the issuer dropdown was reset).
function learnedPatternsFor(issuer) {
  if (!session.activeProfileId) return [];
  const rules = session.vault.rules;
  const ids = [];
  const exact = rules[ruleKey(session.activeProfileId, issuer)];
  if (exact) ids.push(exact);
  for (const [k, v] of Object.entries(rules)) {
    if (k.startsWith(session.activeProfileId + "|") && !ids.includes(v)) ids.push(v);
  }
  return ids;
}

function learnedCustomTemplatesFor(issuer) {
  if (!session.activeProfileId) return [];
  const rules = session.vault.customRules || {};
  const templates = [];
  const exact = rules[ruleKey(session.activeProfileId, issuer)];
  if (exact) templates.push(exact);
  for (const [k, v] of Object.entries(rules)) {
    if (k.startsWith(session.activeProfileId + "|") && !templates.includes(v)) templates.push(v);
  }
  return templates;
}

async function learnRule(issuer, patternId, patternLabel) {
  if (!patternId) return;
  if (!session.activeProfileId) {
    setVaultMsg("To remember this formula next time: Unlock a vault, fill your details, add a Label and Save profile.", "warn");
    return;
  }
  const key = ruleKey(session.activeProfileId, issuer);
  const profileLabel = session.vault.profiles.find(p => p.id === session.activeProfileId)?.label
    || session.activeProfileId;
  const issuerLabel = ISSUERS.find(i => i.value === issuer)?.label || "generic";
  if (session.vault.rules[key] === patternId) return; // already known
  session.vault.rules[key] = patternId;
  const saved = await persistVault();
  const where = saved ? "saved" : "remembered for this session";
  setVaultMsg(`Rule ${where}: ${profileLabel} + ${issuerLabel} → ${patternLabel}`, "ok");
}

async function learnCustomRule(issuer, template) {
  if (!template) return false;
  if (!session.activeProfileId) return false;
  if (!session.vault.customRules) session.vault.customRules = {};
  const key = ruleKey(session.activeProfileId, issuer);
  if (session.vault.customRules[key] === template) return true;
  session.vault.customRules[key] = template;
  await persistVault();
  return true;
}

// ---- PDF decryption ---------------------------------------------------------

const PWD_NEEDED = 1, PWD_INCORRECT = 2;

async function isEncrypted(bytes) {
  try {
    const pdf = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    await pdf.destroy();
    return false;
  } catch (e) {
    if (e.name === "PasswordException") return true;
    throw e;
  }
}

async function tryPassword(bytes, password) {
  try {
    return await pdfjsLib.getDocument({ data: bytes.slice(), password }).promise;
  } catch (e) {
    if (e.name === "PasswordException" && (e.code === PWD_INCORRECT || e.code === PWD_NEEDED)) return null;
    throw e;
  }
}

async function renderPreview(pdf) {
  const box = $("#preview");
  box.innerHTML = "";
  box.hidden = false;
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const viewport = page.getViewport({ scale: 1.3 });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    box.appendChild(canvas);
    await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
  }
}

function showResult(value, label) {
  $("#result").hidden = false;
  $("#result-pwd").textContent = value;
  $("#result-formula").textContent = label;
}

// ---- main unlock flow -------------------------------------------------------

async function handleFile(file) {
  $("#preview").hidden = true;
  $("#result").hidden = true;
  $("#manual-box").hidden = true;
  $("#manual-pattern-hint").hidden = true;
  session.bytes = new Uint8Array(await file.arrayBuffer());
  setStatus(`Loaded "${file.name}". Checking…`);

  const identity = readIdentity();
  if (!identity.name && !identity.dob && !identity.pan) {
    setStatus("Fill in at least name + date of birth (or PAN) above, then re-open the file.", "warn");
    return;
  }

  let encrypted;
  try { encrypted = await isEncrypted(session.bytes); }
  catch (e) { return setStatus("Couldn't read this PDF: " + e.message, "err"); }

  if (!encrypted) {
    setStatus("This PDF isn't password-protected — it opens as-is.", "ok");
    return renderPreview(await pdfjsLib.getDocument({ data: session.bytes.slice() }).promise);
  }

  const issuer = $("#issuer").value;
  const preferred = learnedPatternsFor(issuer);
  const candidates = buildCandidates(identity, issuer, preferred);
  const customTemplates = learnedCustomTemplatesFor(issuer);
  const customCandidates = [];
  const customSeen = new Set();
  for (const template of customTemplates) {
    const built = applyCustomPattern(identity, template);
    if (built.error || !built.value || customSeen.has(built.value)) continue;
    customSeen.add(built.value);
    customCandidates.push({
      id: "custom-template",
      label: `Custom pattern: ${template}`,
      value: built.value,
      template,
    });
  }
  const merged = [...customCandidates, ...candidates];
  const seen = new Set();
  const rankedCandidates = merged.filter(c => {
    if (seen.has(c.value)) return false;
    seen.add(c.value);
    return true;
  });
  if (!rankedCandidates.length) return setStatus("No candidate passwords could be built from the attributes given.", "warn");

  for (let i = 0; i < rankedCandidates.length; i++) {
    setStatus(`Trying candidate ${i + 1} of ${rankedCandidates.length}…`);
    const pdf = await tryPassword(session.bytes, rankedCandidates[i].value);
    if (pdf) {
      setStatus("Unlocked ✓", "ok");
      showResult(rankedCandidates[i].value, rankedCandidates[i].label);
      await renderPreview(pdf);
      if (rankedCandidates[i].id === "custom-template") {
        await learnCustomRule(issuer, rankedCandidates[i].template);
      } else {
        await learnRule(issuer, rankedCandidates[i].id, rankedCandidates[i].label); // reinforce/save
      }
      return;
    }
  }

  setStatus(`Tried ${rankedCandidates.length} candidates, none worked. Enter the password manually — I'll learn it.`, "warn");
  $("#manual-box").hidden = false;
  $("#manual-pattern-hint").hidden = false;
}

async function tryManual() {
  const pwd = $("#manual-pwd").value;
  if (!pwd || !session.bytes) return;
  const pdf = await tryPassword(session.bytes, pwd);
  if (!pdf) return setStatus("That password didn't open the file either.", "err");

  setStatus("Unlocked ✓ (manual)", "ok");
  $("#manual-box").hidden = true;
  await renderPreview(pdf);

  // Learn from it: does this password match a known derivation pattern?
  const issuer = $("#issuer").value;
  const match = identifyPattern(readIdentity(), pwd);
  if (match) {
    showResult(pwd, match.label);
    await learnRule(issuer, match.id, match.label);
  } else {
    showResult(pwd, "Entered manually (couldn't derive a reusable rule — looks like a literal that may change each statement)");
  }
}

async function tryManualPattern() {
  const template = $("#manual-pattern").value;
  if (!session.bytes) return;

  const { value, error } = applyCustomPattern(readIdentity(), template);
  if (error) return setStatus(error, "warn");

  $("#manual-pwd").value = value;
  setStatus(`Trying custom pattern → ${value}`, "");
  const pdf = await tryPassword(session.bytes, value);
  if (!pdf) return setStatus("Custom pattern did not open the file.", "err");

  setStatus("Unlocked ✓ (custom pattern)", "ok");
  $("#manual-box").hidden = true;
  $("#manual-pattern-hint").hidden = true;
  showResult(value, `Custom pattern: ${template}`);
  await renderPreview(pdf);
  await learnCustomRule($("#issuer").value, template);
}

async function saveManualPattern() {
  const template = $("#manual-pattern").value.trim();
  if (!template) return setStatus("Enter a custom pattern to save.", "warn");
  if (!session.activeProfileId) {
    return setStatus("Save a profile first (unlock vault, set label, Save profile) to remember custom patterns.", "warn");
  }

  const ok = await learnCustomRule($("#issuer").value, template);
  if (!ok) return setStatus("Couldn't save this pattern.", "err");
  setStatus("Custom pattern saved for this profile + issuer.", "ok");
}

// ---- vault unlock/save UI ---------------------------------------------------

async function unlockVault() {
  const pass = $("#passphrase").value;
  if (!pass) return setVaultMsg("Enter a passphrase.", "warn");
  if (hasVault()) {
    const v = await loadVault(pass);
    if (!v) return setVaultMsg("Wrong passphrase (or vault is corrupt).", "err");
    session.vault = v;
    session.passphrase = pass;
    // restore the previously active profile (or fall back to the first one)
    const restore = (v.lastActive && v.profiles.some(p => p.id === v.lastActive))
      ? v.lastActive : (v.profiles[0]?.id || null);
    session.activeProfileId = restore;
    refreshProfileDropdown();
    if (restore) selectProfile(restore);
    const active = v.profiles.find(p => p.id === restore);
    setVaultMsg(`Vault unlocked — ${v.profiles.length} profile(s), ${Object.keys(v.rules).length} learned rule(s).`
      + (active ? ` Active: ${active.label}.` : ""), "ok");
  } else {
    session.passphrase = pass;                 // new vault; will be created on first save
    session.vault = emptyVault();
    setVaultMsg("New vault ready — fill details, add a label, Save profile.", "ok");
  }
  $("#profile-tools").hidden = false;
  $("#forget-vault").hidden = !hasVault();
}

// ---- wiring -----------------------------------------------------------------

function initIssuers() {
  const sel = $("#issuer");
  for (const o of ISSUERS) sel.appendChild(new Option(o.label, o.value));
}

function initDropzone() {
  const dz = $("#dropzone"), input = $("#file");
  dz.addEventListener("click", () => input.click());
  input.addEventListener("change", () => input.files[0] && handleFile(input.files[0]));
  ["dragover", "dragenter"].forEach(ev =>
    dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add("hot"); }));
  ["dragleave", "drop"].forEach(ev =>
    dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove("hot"); }));
  dz.addEventListener("drop", e => { const f = e.dataTransfer.files[0]; if (f) handleFile(f); });
}

initIssuers();
initDropzone();
refreshProfileDropdown();
if (hasVault()) setVaultMsg("A saved vault exists on this device — enter your passphrase and Unlock.", "");

$("#unlock-vault").addEventListener("click", unlockVault);
$("#profile").addEventListener("change", e => selectProfile(e.target.value));
$("#save-profile").addEventListener("click", saveProfile);
$("#delete-profile").addEventListener("click", deleteProfile);
$("#forget-vault").addEventListener("click", async () => {
  clearVault(); session.vault = emptyVault(); session.passphrase = null;
  session.activeProfileId = null; refreshProfileDropdown(); writeIdentity({});
  setVaultMsg("Vault deleted from this device.", "ok");
});
$("#manual-btn").addEventListener("click", tryManual);
$("#manual-pattern-btn").addEventListener("click", tryManualPattern);
$("#manual-pattern-save-btn").addEventListener("click", saveManualPattern);
