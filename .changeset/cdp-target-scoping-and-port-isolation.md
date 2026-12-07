---
"hoversource": patch
---

Scope CDP overlay injection and config broadcasts with `allowedOrigins`/`targetFilter`, probe `/json/version` to avoid hijacking non-Electron browsers on port `9222`, and disable unused CDP broadcasts in non-Electron CLI modes unless `--debug-port` is explicitly passed.
