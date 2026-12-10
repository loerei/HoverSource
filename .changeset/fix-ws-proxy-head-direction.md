---
"hoversource": patch
---

Fix WebSocket proxy upgrade forwarding writing `proxyHead` back to the upstream server socket instead of the client socket, which caused `WS_ERR_EXPECTED_MASK` crashes on Vite and other dev servers.
