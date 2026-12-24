# Portico for iPhone and iPad

The same idea as Portico for the Mac: a browser your own agents can use, with limits you set. Native SwiftUI and WKWebView, no dependencies.

**Early version.** It has been tested in the iOS simulator only. Nobody outside the project has reviewed its security, so do not keep important passwords or real cards in it yet.

## What it does

- **Browser:** tabs, pinned tabs, spaces with separate logins, private tabs, find in page, history, downloads, share sheet, session restore, light and dark.
- **Agents:** an agent on another computer pairs with a one-time code and uses the browser through [`portico-agent.mjs`](../connector/portico-agent.mjs), the same connector as the Mac app.
- **Tasks:** send a task to a paired agent, watch it, stop it, read the result. One agent can do several at once.
- **Vault:** passwords and cards, encrypted on the device, unlocked with Face ID or Touch ID. Each agent has its own Off / Ask Every Time / Allow for passwords and for cards. Both start Off.

## Agents only work while Portico is open

iOS suspends apps in the background, and Portico does not try to get around that. When you leave the app or lock the phone, agents lose the connection. A connector that is listening for tasks comes back by itself when you return. A page an agent was in the middle of may need another look.

## Pair an agent

1. Menu, **Agents**, turn on **Let paired agents connect** and choose the address: Tailscale or your local network.
2. **Pair an Agent**, name it, copy the command and run it on the agent's computer. It needs Node 18 or newer.
3. The command prints how to connect Claude Code or to listen for tasks. The rest is as in the [main README](../README.md#pair-an-agent).

If the phone's local address changes, the agent has to pair again. A Tailscale address normally stays the same.

## What is different from the Mac app

| | iPhone and iPad |
|---|---|
| Web engine | WebKit, Apple's own. |
| Extensions, import, sync between devices | Not there. |
| Default browser | Not possible: needs a permission from Apple that this app does not have. |
| An agent's clicks and keys | Sent by script. A few sites ignore clicks that do not come from a finger. |
| Card fields inside a payment provider's frame (Stripe and others) | Not filled. Portico cannot check such a frame well enough. |
| Reading a saved password (`reveal`) and saving one (`save_login`) | No such tools for agents. |
| Vault | Locked with the device, not a passphrase. |

## Security

The rules in [docs/SECURITY.md](../docs/SECURITY.md) apply. On iOS:

- **Connection.** Off at first. TLS on one address the person picks, port 7831, never all addresses. The key is made on the device and pinned by the connector. Requests with a wrong Host, or with an Origin, Referer or Sec-Fetch-Site header, are refused.
- **Access.** Each agent has its own token, stored as a hash. Removing an agent, or Stop, closes its connections at once. A tab's tag and the agent's access to it end together.
- **Vault.** AES-256-GCM. The key is in the keychain, only on this device, and iOS asks for Face ID, Touch ID or the passcode before giving it out. It locks when the app goes to the background. Without a device passcode there is no vault. It is not part of a backup: **losing or erasing the phone, or removing its passcode, loses the vault.**
- **Permissions** are inside the encrypted vault, not in a settings file, and are checked where the fill happens, not on the screen.
- **Filling.** Only on the exact saved origin, https only, and never in an embedded frame. The origin is checked before asking, after the answer and inside the page. Values never go to an agent. They are removed from everything it reads, and covered in screenshots.
- **Page code** runs in a world of its own that the page's scripts cannot see.

Not covered: a page on the right site that is itself compromised can read what is filled into it. An agent uses the logins of the space it works in. Frames of another site are not read, but they do show in screenshots, so a card you typed into one yourself could be seen.

## Build

Xcode (made with 27.1) and [XcodeGen](https://github.com/yonaskolb/XcodeGen).

```sh
ios/scripts/build.sh                    # for the simulator, into ios/.dd
ios/scripts/build.sh build-for-testing  # with the tests
UDID=<booted simulator> node ios/e2e/browser.mjs   # also agents.mjs and parallel.mjs
```

The end-to-end scripts tap the real app and use the real connector with a made-up shop, made-up accounts and the test card 4242.

## TestFlight

For whoever holds the Apple Developer account:

1. In App Store Connect: **Apps**, **+**, **New App**. Platform iOS, a name that is free on the App Store, bundle id `io.github.sanjaydivakar123.portico.ios`, any SKU. Apple does not allow this step through its API.
2. Set `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_KEY_PATH`, then run `ios/scripts/testflight.sh upload`.

It goes to internal testers only and is never submitted for review. `testflight.sh check` makes a release build without an account.
