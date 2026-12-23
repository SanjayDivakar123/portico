# Relay for people without Tailscale (design only, nothing deployed)

**Need:** the agent's computer and the browser are on different networks, and neither accepts incoming connections.

**Idea:** a small server passes bytes between two outgoing connections. It cannot read them, because the same pinned TLS session used today runs *through* it, from connector to browser.

```
connector ── WebSocket ──> relay <── WebSocket ── browser
    └──────────── TLS, browser key pinned ───────────┘
```

1. When turned on, the browser connects to the relay and proves ownership of its key by signing a challenge. Its address there is the hash of that key, so nobody else can claim it.
2. The pairing link becomes `portico://relay.example/<key hash>?code=…&pin=…`.
3. The connector asks the relay for that address. The relay tells the browser, which opens a second connection. The relay joins the two.
4. The connector starts TLS over the joined connection and checks the pin. Pairing, tokens and MCP then work exactly as they do now.

**The relay sees** IP addresses, key hashes, timing and sizes. It never sees codes, tokens, pages, tasks or saved items.

**Limits it needs:** connection and bandwidth caps per address, a random per-pairing ticket so strangers cannot ring the browser, idle timeouts, and no content logs.

**Changes in this code:** `server.js` accepts a stream in place of a socket (`tls.TLSSocket` over the WebSocket), and the connector dials the relay. Host checking uses the key hash. The rest stays the same.

**Before building:** who runs it, who pays for it, abuse handling, and whether people may run their own.
