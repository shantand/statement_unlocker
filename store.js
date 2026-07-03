// store.js
// A single passphrase-protected "vault" kept in this browser only. It holds:
//   - profiles: [{ id, label, identity:{...} }]   (e.g. "john", "amma")
//   - rules:    { "profileId|issuer": patternId }  (learned formulas)
// Encrypted at rest with PBKDF2 -> AES-GCM (WebCrypto). No server, no upload.

const LS_KEY = "statement-unlocker.vault.v1";
const enc = new TextEncoder();
const dec = new TextDecoder();

const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = str => Uint8Array.from(atob(str), c => c.charCodeAt(0));

async function deriveKey(passphrase, salt) {
  const base = await crypto.subtle.importKey(
    "raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 250_000, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export const emptyVault = () => ({ profiles: [], rules: {}, customRules: {} });

export function hasVault() {
  return localStorage.getItem(LS_KEY) != null;
}
export function clearVault() {
  localStorage.removeItem(LS_KEY);
}

export async function saveVault(vault, passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(vault))
  );
  localStorage.setItem(LS_KEY, JSON.stringify({
    salt: b64(salt), iv: b64(iv), ct: b64(ct),
  }));
}

/** Returns the decrypted vault, or null on wrong passphrase / no vault. */
export async function loadVault(passphrase) {
  const raw = localStorage.getItem(LS_KEY);
  if (!raw) return null;
  const { salt, iv, ct } = JSON.parse(raw);
  const key = await deriveKey(passphrase, unb64(salt));
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(iv) }, key, unb64(ct)
    );
    const v = JSON.parse(dec.decode(pt));
    return {
      profiles: v.profiles || [],
      rules: v.rules || {},
      customRules: v.customRules || {},
      lastActive: v.lastActive || null,
    };
  } catch {
    return null;
  }
}

// helpers ---------------------------------------------------------------------

export const slug = label =>
  (label || "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export const ruleKey = (profileId, issuer) => `${profileId}|${issuer || "generic"}`;
