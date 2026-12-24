# Portico

An agent-first browser for the Mac. Your own AI agents can use it, on this Mac or another computer, with limits you set.

Completely free and open source, under the [MIT License](LICENSE).

**"Portico" is a placeholder name.** The name, icon and bundle id (`app.portico.placeholder`) should be chosen before anyone else gets a copy.

## Open it

`dist/Portico.app`. Double-click it, or drag it to Applications first.

It is ad-hoc signed and **not notarized**. It opens normally on the Mac that built it. Any other Mac will block it until it is signed with a Developer ID and notarized.

## Pair an agent

1. Click the sliders icon at the bottom left, then **Pair an Agent**.
2. Name it. Choose **On this Mac** or **On another computer**.
3. Copy the command and run it in a terminal where the agent runs. It needs Node 18 or newer. The code works once and lasts 5 minutes.

The command then prints two lines for that computer:

| To do this | Run |
|---|---|
| Let Claude Code use the browser | `claude mcp add --scope user portico -- node "<path>/portico-agent.mjs" mcp` |
| Have an agent do tasks you send from the browser | `node "<path>/portico-agent.mjs" listen --agent claude` |

The second one must stay running. It starts Claude Code for each task, with the browser tools and nothing else (no shell, no files).

**OpenClaw or another MCP app:** add a stdio server with command `node` and arguments `<path>/portico-agent.mjs`, `mcp`.

**Any other agent:** `listen --exec "<command>"`. The task arrives on standard input. Whatever the command prints becomes the result.

**Another computer:** both need to be on the same Tailscale or local network. The browser opens an encrypted port on that one address, only after you choose it.

## What an agent can use

Set per agent, under Agents:

| | Choices | New agents start with |
|---|---|---|
| Tabs | Its own / All tabs | Its own, plus a tab you share in a task |
| Passwords | Off / Ask every time / Allow | Off |
| Cards | Off / Ask every time / Allow | Off |
| See the actual password or card number | Off / Ask every time / Allow | Off |

- With **Allow** or **Ask**, the browser fills the page. The agent is told which fields were filled, not the values.
- A password only fills on the exact site it was saved for.
- A card on a site it has not been used on always asks, even with Allow. You can tell it to remember the site.
- **Stop** (or ⌘.) cuts an agent off at once. It stays stopped until you resume it or send it a new task.
- **Remove** cancels its access for good.
- Vault Activity lists every use or attempt, without values.

## Shortcuts

⌘T new tab · ⌘L address · ⌘J tasks · ⌘. stop all agents · ⌘D pin · ⌃⇧= split view · ⌘S sidebar · ⌃1–9 spaces · ⌥⌘↑/↓ tabs · ⇧⌘T reopen · ⇧⌘L fill a password · ⇧⌘A agents

## Known limits

- No Chrome extensions, Netflix-style protected video, sync, profiles import, ad blocking or auto-update.
- Card fields inside a payment provider's own frame (Stripe and similar) cannot be read or filled yet. Many shops use these.
- Google may refuse sign-in from browsers that are not Chrome, Safari or Firefox.
- One window. Split view shows two tabs.

## Develop

```sh
npm ci
npm start                 # add -- --profile-dir=/tmp/x for a throwaway profile
npm test                  # vault, permissions, pairing, server
npm run e2e               # the real app with a real MCP client (opens a window)
npm run package           # dist/Portico.app
```

Design: [docs/DECISIONS.md](docs/DECISIONS.md) · [docs/SECURITY.md](docs/SECURITY.md) · [docs/RELAY.md](docs/RELAY.md)
