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
| Fills go only to the saved site | Exact origin, also inside a frame, and then only if the page around the frame is the same site. Origin checked before asking, after the answer, and again inside the page. https only, except this computer. |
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

## Updates

- The update list is signed with an Ed25519 key. The public half is in the app, the private half is not in this repository. The signature is checked before anything in the list is read.
- The list names the size, SHA-256 and macOS code hash of the new app. After the download, the app checks all three, the bundle id, the Apple Developer ID team, and that the version is newer. It checks the code hash again right before installing.
- An older or equal version is never installed, even if it is signed. Test feeds and test keys only work in a development copy.
- The swap is one step on disk (`renamex_np`). The old app is kept until the new one has started, and put back if it does not.
- An update needs two signatures from two different keys: the project's own, and Apple Developer ID.
- Whoever holds both keys can ship code to every copy. There is no key rotation yet. Someone who controls the server can hide updates, but not fake them.
- Releases are notarized: Apple scanned them for known malware. That is not a security review.

## Agents and tabs

A tab's owner is what gives an agent access to it, and what the tag in the sidebar shows. Both end together: when the task the tab was opened in finishes, fails or is stopped, or after five minutes without a call outside a task. Not while a call is running or a question is waiting for the person.

## Sync

- Uses the same port, key and pinning as agents on other computers, but its own tokens. A sync token cannot call agent tools, and an agent's token cannot call sync. Pairing needs a live one-time code: 10 characters, five minutes, five guesses.
- The joining Mac checks the other's key before it sends the code or any data, and on every connection after that. The connection is TLS from Mac to Mac, so nobody in between can read it.
- Agents, permissions, tasks, approvals, card sites you remembered, network addresses and lock settings are not part of what sync reads or writes, so another Mac cannot grant an agent anything.
- Every record from another Mac is checked for type, size and address before it is used. Opening a synced tab is up to the person; nothing loads by itself.
- Passwords and cards move only when the switch is on at both ends and both vaults are unlocked. Sync's notes about them are kept inside the vault, not in the plain sync file.
- Removing a Mac cancels its token at once. It keeps what it already had. Sync trusts the paired Mac: someone in control of it can change or delete what is synced here.

## Extensions

- Packages from the store are checked against two signatures, the extension's own key and Google's store key, before they are unpacked. Links, paths that lead out of the folder and oversized packages are refused.
- Nothing runs before the person has seen the list of what it can do. An update that wants more waits for the person.
- Extensions run in the web pages' sessions. The browser's own window, vault, questions and settings live in a separate session that has none. Extensions cannot open `portico-ui:` or `file:` addresses.
- Each message is checked to come from the extension it claims to come from. Cookie access follows the extension's own site list. Extensions cannot start or talk to other apps.
- **An extension that can read a page can read what is filled into it.** The add dialog says so. Questions name these extensions, and a card remembered for a shop asks again after another one was added. With Allow for passwords there is no question, so the only warning is the one when adding.
- Agents have no tool to add, change or remove extensions, and tabs with extension pages are hidden from them.

## Card forms in payment frames

- Only exact https hosts of five payment companies (`src/core/providers.js`). The main process reads the frame's real origin, before asking and again right before sending, and the frame checks its own address too.
- Every frame between the page and the card form must belong to the shop's site or to a payment company. An ad cannot bring its own real Stripe form and collect a card.
- The person sees the shop and the company. "Don't ask again" covers that pair, not the shop with another company, and not the company in another shop.
- The card details reach the isolated code in each approved frame, which writes only the fields that frame shows.
- Portico has no code that submits a form after filling a card. An agent can still click a pay button that is on the shop's own page, as with any button.

## Several tasks at once

The connector tells the browser which task each call is for. The main process checks that the task belongs to that agent and is running, and refuses the call otherwise. A task can only use tabs it opened or that were shared with it, even when the agent may use all tabs, for as long as the other task runs. Approvals are bound to the task that asked. This keeps tasks from getting in each other's way; it is not a wall against a hostile agent, because all its tasks share one token.

## Agents saving passwords

- `save_login` has its own permission, stored in the encrypted vault like the others and checked in the main process. It gives no right to list, fill or read logins. There is no tool to delete one, and none to approve, unlock or change a permission.
- Only `https` addresses. The exact origin is stored and shown.
- Replacing a password always asks, even with Allow and even if the new one equals the old, so an agent cannot use it to test guesses. The last five are kept inside the vault.
- With Allow, an agent can find out that a site and user name already exist, because then it asks.
- The prompt data holds no passwords. Show fetches one from the main process into the browser's own window.
- After saving, the password is removed from stored tasks and hidden from later tool output. The agent, its AI provider and its own logs have already seen it.

## Offering to save a password

- Page code runs in an isolated world in every frame and notes who wrote each field: the person (trusted input events), an agent, or the vault. Only what the person typed is offered.
- The password goes to the main process and stays in its memory until the offer is answered, five minutes pass or the tab closes. The browser's own window gets the site and user name, never the password. Agents have no way to see that an offer exists.
- The site comes from the frame's real origin, not from the page. Frames of another site than the page around them are ignored.
- "Never for this site" is a list of addresses in the normal settings file, not in the vault.

## History

- A plain file in the profile folder, readable only by your Mac account: address, title, number of visits and the time of the latest one. It is not encrypted and never syncs.
- Agents have no tool to list, search, open or delete it, and cannot open the page that shows it. Extensions have no access either.
- Pages an agent opens in its own tabs are recorded like any other, so you can see where it went. Its closed tabs are not listed under Recently closed.
- Deleting takes a page out of the history and the closed tabs, and both files are written again at once. Open tabs, bookmarks, cookies and the web cache stay.

## Import

Only a person can start an import. Source files are copied before reading and never changed. Passwords come only from an export file the person made and picked, and go straight into the vault.

## Not covered

- **Software running as you on this Mac.** An agent with a shell can read cookies in the profile and its own token, or control the screen and click Allow. The vault stays encrypted on disk, but a program that can control the unlocked app is out of scope. The strongest setup is an agent on another computer or without shell access.
- **Agents act as you.** Its tabs use the space's logins. Give agents a space with separate logins to avoid that.
- **A page on the correct site that is itself compromised** can read what is filled into it.
- Security codes (3 or 4 digits) are hidden in their field but too short to remove from other text.
- An agent that can fill a weak password could test guesses by looking for text being hidden.
- Agents cannot read payment frames, and pictures cover them.
- An agent can open addresses on your own network from its tabs.
- No outside security review has been done. That should happen before other people store real cards in it.
