---
"hoversource": patch
---

Allow scoped npm package paths (`@hoversource/...`), common filesystem characters (`+`, `()`, `[]`, `~`), and Unicode path segments in `validateSafePath` while continuing to reject path traversal, control characters, and shell metacharacters.
