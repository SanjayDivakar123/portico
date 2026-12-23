# Security design

## Who is trusted

The person at the browser window. Agents are partly trusted: they get what the person allows. Web pages are not trusted, and an agent may be under a page's influence (prompt injection).

## Rules and where they are enforced

| Rule | Where |
|---|---|
| No access to passwords or cards by default | `core/broker.js`, main process |
| Only the browser's own two views can approve, unlock or change permissions | `main/main.js`: the `ui` handler checks the sender, top frame and address. No agent tool exists for these. |
| Pages and agents cannot open the browser's own pages | They live on a private scheme in a separate session. Agent addresses must be http or https. Page navigation is filtered too. |
| Permissions cannot be granted by editing files | They are inside the encrypted vault, keyed by the hash of the agent's token. `agents.json` holds only a hint that can hide a prompt, not grant access. |
| Fills go only to the saved site | Exact origin, checked before asking, after the answer, and again inside the page. https only, except this computer. |
| Filled values do not come back | Filled fields are never read. The value is removed from all tool output, including URL-encoded, spaced and base64 forms. Screenshots mask the fields and are refused if the value is elsewhere on the page. There is no script tool. |
| One approval, one use | Bound to agent, item, tab and site. Expires in 2 minutes. |
| No accidental approval | The button is inactive for 0.7 seconds and Enter does not trigger it. After a "no", the same request is refused for 20 seconds. |
| Stop and Remove are immediate | Running calls are aborted and connections closed. |

## Vault

A random key encrypts the contents (AES-256-GCM). The passphrase wraps that key (scrypt, N=131072, r=8). The macOS keychain is not used. The vault locks after a period away, when the screen locks, on sleep and on quit. A forgotten passphrase cannot be recovered.

## Connections

- `127.0.0.1` only by default. For other computers, TLS on one address the person picks, never all addresses.
- Every request needs an agent token (256 bits, stored as a hash), except pairing, which needs a live code: 10 characters, one use, 5 minutes, 5 guesses.
- The pairing link carries the fingerprint of the browser's key. The connector checks it before sending anything, so nobody in between can take the code or token.
- Requests with a wrong Host, or with any Origin, Referer or Sec-Fetch-Site header, are refused. This blocks web pages and DNS rebinding.

## Not covered

- **Software running as you on this Mac.** An agent with a shell can read cookies in the profile and its own token, or control the screen and click Allow. The vault stays encrypted on disk, but a program that can control the unlocked app is out of scope. The strongest setup is an agent on another computer or without shell access.
- **Agents act as you.** Its tabs use the space's logins. Give agents a space with separate logins to avoid that.
- **A page on the correct site that is itself compromised** can read what is filled into it.
- Security codes (3 or 4 digits) are hidden in their field but too short to remove from other text.
- An agent that can fill a weak password could test guesses by looking for text being hidden.
- Payment provider frames are not read, and a card you typed there yourself could show in an agent's screenshot.
- An agent can open addresses on your own network from its tabs.
- No outside security review has been done. That should happen before other people store real cards in it.
