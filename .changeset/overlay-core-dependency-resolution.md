---
"hoversource": patch
---

Declare `@hoversource/overlay-core` as a runtime dependency of `hoversource` and `@hoversource/companion-server` and resolve `overlay.bundle.js` via Node module resolution (`createRequire`) so global npm/pnpm installs locate the overlay bundle reliably.
