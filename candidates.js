// candidates.js
// Turns a user's identity attributes into a *ranked list of candidate passwords*.
//
// Design principle (see README): we do NOT try to understand the issuer's
// instructions. We generate a broad candidate space from the user's own
// attributes using the transformation patterns that Indian issuers actually
// use, and let the PDF itself tell us which one is correct (local verify).
// The issuer hint only *reorders* candidates so the likely one is tried first.

// ---- token derivation -------------------------------------------------------

function lettersOnly(s) {
  return (s || "").replace(/[^a-zA-Z]/g, "");
}

function deriveTokens(id) {
  const t = {};

  const fullLetters = lettersOnly(id.name);
  const firstLetters = lettersOnly((id.name || "").trim().split(/\s+/)[0]);

  if (fullLetters) {
    t.name4U = fullLetters.slice(0, 4).toUpperCase();
    t.name4L = fullLetters.slice(0, 4).toLowerCase();
    t.name5U = fullLetters.slice(0, 5).toUpperCase();
    t.nameFullU = fullLetters.toUpperCase();
    t.nameFullL = fullLetters.toLowerCase();
  }
  if (firstLetters) {
    t.first4U = firstLetters.slice(0, 4).toUpperCase();
    t.first4L = firstLetters.slice(0, 4).toLowerCase();
  }

  if (id.dob) {
    // id.dob is an ISO date string yyyy-mm-dd (from <input type=date>)
    const [yyyy, mm, dd] = id.dob.split("-");
    if (yyyy && mm && dd) {
      const yy = yyyy.slice(2);
      Object.assign(t, {
        dd, mm, yyyy, yy,
        ddmm: dd + mm,
        mmdd: mm + dd,
        ddmmyy: dd + mm + yy,
        ddmmyyyy: dd + mm + yyyy,
        yyyymmdd: yyyy + mm + dd,
      });
    }
  }

  if (id.pan) {
    t.panU = id.pan.trim().toUpperCase();
    t.panL = id.pan.trim().toLowerCase();
  }
  if (id.mobile) {
    const m = id.mobile.replace(/\D/g, "");
    t.mobile = m;
    t.mobile4 = m.slice(-4);
  }
  if (id.cardLast4) t.card4 = id.cardLast4.replace(/\D/g, "").slice(-4);
  if (id.customerId) t.custId = id.customerId.trim();
  if (id.policyNo) t.policy = id.policyNo.trim();

  return t;
}

// ---- patterns ---------------------------------------------------------------
// Each pattern has an id, a human label (shown when we find the match so the
// user learns their formula), and a builder that returns a string or null.
// `issuers` lists issuer hints for which this pattern should be hoisted first.

const PATTERNS = [
  { id: "name4U+ddmm",     label: "First 4 letters of name (CAPS) + DDMM of DOB",
    issuers: ["hdfc", "axis", "idfc", "yes", "generic-cc"],
    build: t => t.name4U && t.ddmm ? t.name4U + t.ddmm : null },

  { id: "first4U+ddmm",    label: "First 4 letters of first name (CAPS) + DDMM of DOB",
    issuers: ["hdfc", "axis"],
    build: t => t.first4U && t.ddmm ? t.first4U + t.ddmm : null },

  { id: "name4L+ddmm",     label: "First 4 letters of name (lowercase) + DDMM of DOB",
    issuers: ["icici"],
    build: t => t.name4L && t.ddmm ? t.name4L + t.ddmm : null },

  { id: "name4U+ddmmyyyy", label: "First 4 letters of name (CAPS) + DDMMYYYY of DOB",
    issuers: ["kotak"],
    build: t => t.name4U && t.ddmmyyyy ? t.name4U + t.ddmmyyyy : null },

  { id: "name4U+ddmmyy",   label: "First 4 letters of name (CAPS) + DDMMYY of DOB",
    issuers: [],
    build: t => t.name4U && t.ddmmyy ? t.name4U + t.ddmmyy : null },

  { id: "panU",            label: "PAN (uppercase)",
    issuers: ["cams", "kfintech", "cas", "mf", "nsdl", "cdsl"],
    build: t => t.panU || null },

  { id: "panL",            label: "PAN (lowercase)",
    issuers: ["cams", "mf"],
    build: t => t.panL || null },

  { id: "ddmmyyyy",        label: "Date of birth DDMMYYYY",
    issuers: ["sbicard", "lic"],
    build: t => t.ddmmyyyy || null },

  { id: "ddmmyy",          label: "Date of birth DDMMYY",
    issuers: ["sbicard"],
    build: t => t.ddmmyy || null },

  { id: "card4+ddmm",      label: "Last 4 digits of card + DDMM of DOB",
    issuers: ["generic-cc"],
    build: t => t.card4 && t.ddmm ? t.card4 + t.ddmm : null },

  { id: "panU+ddmm",       label: "PAN + DDMM of DOB",
    issuers: [],
    build: t => t.panU && t.ddmm ? t.panU + t.ddmm : null },

  { id: "mobile",          label: "10-digit mobile number",
    issuers: [],
    build: t => t.mobile && t.mobile.length === 10 ? t.mobile : null },

  { id: "custId",          label: "Customer / CRN id",
    issuers: ["kotak"],
    build: t => t.custId || null },

  { id: "name4U+mobile4",  label: "First 4 letters of name (CAPS) + last 4 of mobile",
    issuers: [],
    build: t => t.name4U && t.mobile4 ? t.name4U + t.mobile4 : null },

  { id: "nameFullU+ddmm",  label: "Full name (CAPS, no spaces) + DDMM of DOB",
    issuers: [],
    build: t => t.nameFullU && t.ddmm ? t.nameFullU + t.ddmm : null },

  { id: "policy",          label: "Policy number",
    issuers: ["lic"],
    build: t => t.policy || null },

  { id: "name5U+ddmm",     label: "First 5 letters of name (CAPS) + DDMM of DOB",
    issuers: [],
    build: t => t.name5U && t.ddmm ? t.name5U + t.ddmm : null },

  { id: "yyyymmdd",        label: "Date of birth YYYYMMDD",
    issuers: [],
    build: t => t.yyyymmdd || null },
];

// Known issuer hints for the optional dropdown. Labels are advisory — the
// local verify step is ground truth, so a wrong hint only costs ordering.
export const ISSUERS = [
  { value: "",          label: "I'm not sure (try everything)" },
  { value: "hdfc",      label: "HDFC Bank / HDFC Credit Card" },
  { value: "icici",     label: "ICICI Bank / ICICI Credit Card" },
  { value: "axis",      label: "Axis Bank" },
  { value: "sbicard",   label: "SBI Card" },
  { value: "kotak",     label: "Kotak Mahindra" },
  { value: "idfc",      label: "IDFC First" },
  { value: "cams",      label: "CAMS / KFintech (mutual fund CAS)" },
  { value: "nsdl",      label: "NSDL / CDSL (demat CAS)" },
  { value: "lic",       label: "LIC (policy document)" },
  { value: "generic-cc",label: "Other credit card" },
];

/**
 * Build a deduped, ranked list of candidate passwords.
 * @param identity          the user's attributes
 * @param issuerHint        optional issuer key -> hoists that issuer's patterns
 * @param preferredPatternIds *learned* pattern ids, in priority order -> hoisted first
 * @returns {{id:string, label:string, value:string}[]}
 */
export function buildCandidates(identity, issuerHint = "", preferredPatternIds = []) {
  const t = deriveTokens(identity);
  const prefIndex = id => {
    const i = preferredPatternIds.indexOf(id);
    return i === -1 ? Infinity : i;
  };

  const ranked = [...PATTERNS].sort((a, b) => {
    // 1. rules we previously learned win outright, in the order given
    const ai = prefIndex(a.id), bi = prefIndex(b.id);
    if (ai !== bi) return ai - bi;
    // 2. otherwise patterns known for the selected issuer come first
    const aHit = issuerHint && a.issuers.includes(issuerHint) ? 0 : 1;
    const bHit = issuerHint && b.issuers.includes(issuerHint) ? 0 : 1;
    return aHit - bHit;
  });

  const out = [];
  const seen = new Set();
  for (const p of ranked) {
    const value = p.build(t);
    if (!value) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    out.push({ id: p.id, label: p.label, value });
  }
  return out;
}

/**
 * Given a password the user typed manually, figure out which known pattern it
 * corresponds to (so we can save it as a reusable rule). Returns the matching
 * {id, label} or null if it doesn't match any derivable pattern — in which case
 * it's a literal we can't generalise (e.g. changes every statement).
 */
export function identifyPattern(identity, password) {
  const all = buildCandidates(identity, "");
  const hit = all.find(c => c.value === password);
  return hit ? { id: hit.id, label: hit.label } : null;
}

/**
 * Build a password from a custom template.
 * Template format: literals + token placeholders in braces, e.g. {custId}{ddmm}
 */
export function applyCustomPattern(identity, template) {
  const src = (template || "").trim();
  if (!src) return { value: null, error: "Enter a pattern first." };

  const tokens = deriveTokens(identity);
  let missing = null;
  const value = src.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, key) => {
    const token = tokens[key];
    if (!token && !missing) missing = key;
    return token || "";
  });

  if (missing) {
    return {
      value: null,
      error: `Token {${missing}} is empty or unavailable from current details.`,
    };
  }
  if (!value) return { value: null, error: "Pattern resolved to an empty password." };

  return { value, error: null };
}
