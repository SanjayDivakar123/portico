# Portico

An agent-first browser for the Mac. Your own AI agents can use it, on this Mac or another computer, with limits you set.

Completely free and open source, under the [MIT License](LICENSE).

**Early version.** Expect rough edges. Nobody outside the project has reviewed its security yet, so think twice before keeping important passwords or real cards in it.

## Install

1. Download the zip from [Releases](https://github.com/SanjayDivakar123/portico/releases) (Apple chip, macOS 13 or newer) and unzip it.
2. Drag Portico to Applications.
3. Open it. Releases are signed with a Developer ID and notarized by Apple.

After that it updates itself: Settings, **Updates**. It checks every few hours, downloads in the background and restarts only when you say so. You can turn that off. Each update is signed with the project's own key and by Apple Developer ID, and the app refuses one that is altered or older. If a new version does not start, the old one is put back.

Upgrading keeps your spaces, tabs, vault, agents and tasks.

## Saving passwords

After you sign in somewhere, Portico offers to save the password in its encrypted vault, or to update it. The first time, it helps you set the vault up. Choose **Never for This Site** to stop it on one site.

## Sync between your Macs

Settings, **Sync**. On one Mac choose **Add Another Mac** and create a code; on the other choose **Join With a Code** and paste it. Both need to be on the same Tailscale or local network. The Mac that made the code has to be on for the others to sync; changes made in the meantime are caught up later.

- Synced: spaces, pinned and open tabs, bookmarks, search engine, tab clean-up time, "never save" sites, and which extensions you have (you add them yourself on each Mac).
- Passwords and cards: only if you switch them on, on both Macs. Each Mac keeps its own vault and passphrase.
- Never: agents, their permissions, tasks, remembered approvals, history, website sign-ins, lock and update settings.
- If something was changed on two Macs, the later change wins. Closing a tab closes it everywhere, except where you are looking at it.

## History

⌘Y lists the pages you visited by day, with search, and the tabs you closed last. Each page is listed once, at its latest visit; the 12,000 most recent are kept, only on this Mac. You can delete one page, a selection, a day, the last hour, today or everything. Agents cannot see or change it. Pages an agent opens in its own tabs are listed like yours.

## Extensions

Open an extension in the Chrome Web Store and press **Add to Portico**, or go to Settings, **Extensions**. You see what it can do before it is added. An extension that can read a page can also read passwords and cards that are filled in there.

## Coming from another browser

Settings, **Import**: Arc, Chrome, Firefox, Safari, Edge, Brave, Vivaldi, Opera and Chromium. Bookmarks, history, open and pinned tabs, and Arc's spaces and folders. Passwords come in through the other browser's own export file. Logins (cookies) are not copied. Nothing in the other browser is changed.

## Pair an agent

1. Click the sliders icon at the bottom left, then **Pair an Agent**.
2. Name it. Choose **On this Mac** or **On another computer**.
3. Copy the command and run it in a terminal where the agent runs. It needs Node 18 or newer. The code works once and lasts 5 minutes.

The command then prints two lines for that computer:

| To do this | Run |
|---|---|
| Let Claude Code use the browser | `claude mcp add --scope user portico -- node "<path>/portico-agent.mjs" mcp` |
| Have an agent do tasks you send from the browser | `node "<path>/portico-agent.mjs" listen --agent claude` |

The second one must stay running. It can do several tasks at once, each in its own process: set how many under Agents. It starts Claude Code for each task, with the browser tools and nothing else (no shell, no files).

**Updating the connector:** after a browser update, run `node portico-agent.mjs update` on the agent's computer and start `listen` again. No new pairing. On this Mac the browser updates the file itself, so only restart `listen`. Connectors from before 0.5.0 have no `update` command; replace the file once, in its folder:

```sh
curl -fsSL https://raw.githubusercontent.com/SanjayDivakar123/portico/main/connector/portico-agent.mjs -o portico-agent.mjs
```

**OpenClaw or another MCP app:** add a stdio server with command `node` and arguments `<path>/portico-agent.mjs`, `mcp`.

**Any other agent:** `listen --exec "<command>"`. The task arrives on standard input. Whatever the command prints becomes the result.

**Another computer:** both need to be on the same Tailscale or local network. The browser opens an encrypted port on that one address, only after you choose it.

## What an agent can use

Set per agent, under Agents:

| | Choices | New agents start with |
|---|---|---|
| Tabs | Its own / All tabs | Its own, plus a tab you share in a task. They become ordinary tabs when the task ends, or after 5 minutes without use |
| Passwords | Off / Ask every time / Allow | Off |
| Cards | Off / Ask every time / Allow | Off |
| See the actual password or card number | Off / Ask every time / Allow | Off |
| Save new passwords | Off / Ask every time / Allow | Off |

- With **Allow** or **Ask**, the browser fills the page. The agent is told which fields were filled, not the values.
- A password only fills on the exact site it was saved for.
- A card on a site it has not been used on always asks, even with Allow. You can tell it to remember the site.
- In a payment frame, the question names the shop and the payment company. Portico never presses the pay button.
- **Stop** (or ⌘.) cuts an agent off at once. It stays stopped until you resume it or send it a new task.
- **Remove** cancels its access for good.
- Vault Activity lists every use or attempt, without values.

## Shortcuts

⌘T new tab · ⌘L address · ⌘J tasks · ⌘. stop all agents · ⌘D pin · ⌃⇧= split view · ⌘S sidebar (hidden: move the pointer to the left edge) · ⌃1–9 spaces · ⌥⌘↑/↓ tabs · ⇧⌘T reopen · ⌘Y history · ⇧⌘L fill a password · ⇧⌘A agents

## Known limits

- Extensions: many work, some only partly, a few not at all. See [docs/EXTENSIONS.md](docs/EXTENSIONS.md).
- No Netflix-style protected video and no built-in ad blocker (uBlock Origin Lite works).
- Card forms inside a frame fill for Stripe, Adyen, Braintree, Square and Checkout.com. Frames of other payment companies do not. PayPal, Apple Pay and Google Pay are not card forms.
- Google may refuse sign-in from browsers that are not Chrome, Safari or Firefox.
- One window. Split view shows two tabs.

## Develop

```sh
npm ci
npm start                 # add -- --profile-dir=/tmp/x for a throwaway profile
npm test                  # vault, permissions, pairing, server
npm run e2e               # the real app with a real MCP client (opens a window); more in test/e2e
npm run package           # dist/Portico.app. Signed and notarized only if the variables in scripts/package.mjs are set
```

Design: [docs/DECISIONS.md](docs/DECISIONS.md) · [docs/SECURITY.md](docs/SECURITY.md) · [docs/RELAY.md](docs/RELAY.md)
