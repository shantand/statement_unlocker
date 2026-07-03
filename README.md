# Statement Unlocker — v1

Open a password-protected Indian bank / card / mutual-fund-CAS statement PDF
without reading the issuer's password instructions.

**How it works:** you enter your identity attributes once (name, DOB, PAN,
mobile…). When you open a protected PDF, the app generates the candidate
passwords that Indian issuers actually use and *tries each one locally against
the PDF* — whichever opens it is, by definition, correct. No instruction
parsing, no guessing.

**Privacy:** everything runs in your browser. There is no server. Your
attributes and the PDF are never uploaded. Saved details are encrypted at rest
with a passphrase (AES-GCM via WebCrypto).

> v1 is the "download & open" model: you download the PDF from Gmail, then drag
> it in here. This deliberately avoids touching Gmail's internals (see the
> plan). The in-Gmail one-click version is a later layer.

## Run it

```bash
cd statement-unlocker
python3 -m http.server 8000
# open http://localhost:8000
```

(Serve over http rather than opening the file directly — module + worker
loading is more reliable that way.)

## Try it with the test fixture

`sample-encrypted.pdf` is a throwaway encrypted PDF. To unlock it, enter:

- **Name:** `John Smith`
- **Date of birth:** `1990-08-17`
- Issuer: `HDFC` (optional)

…then drag in `sample-encrypted.pdf`. It should unlock with `JOHN1708`
(first 4 letters of name in CAPS + DDMM of DOB).

## When auto-detection misses

If none of the built-in candidates work, use **Build & try** with a custom
pattern in the manual section. Use tokens like:

- `{custId}`, `{policy}`
- `{name4U}`, `{first4U}`
- `{ddmm}`, `{ddmmyyyy}`, `{yy}`
- `{panU}`, `{mobile4}`, `{card4}`

Examples:

- `{custId}{ddmm}`
- `POL-{policy}-{yy}`

If a custom pattern opens the file, it is remembered for the active
profile+issuer and tried first next time.
You can also use **Save pattern** to store it without running an unlock attempt.

## Files

| File | Role |
|---|---|
| `index.html` | UI |
| `app.js` | orchestration + pdf.js decryption loop |
| `candidates.js` | identity → ranked candidate passwords (the issuer formulas live here) |
| `store.js` | optional encrypted "remember on this device" |

## Known limitations / next steps

- **Formula library needs real-world verification.** The patterns in
  `candidates.js` are the commonly-documented ones; because the PDF is the
  oracle, a wrong/missing formula only costs ordering — but confirm against
  real statements from each issuer and reorder by hit rate.
- **pdf.js is loaded from a CDN** for this spike. The Chrome-extension build
  must vendor it locally (MV3 forbids remote code) — that also makes it fully
  offline.
- **No decrypted-copy export yet.** v1 finds the password and previews the
  file. Producing a permanently-unlocked copy needs a wasm re-encoder
  (e.g. qpdf-wasm) — next step.
- **Packaging:** wrap as a Chrome extension / PWA to get real OS "Open with"
  integration, then add the in-Gmail authenticated-fetch one-click path.
