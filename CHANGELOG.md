# Changelog

## 0.9.0

- Added: History page (⌘Y, the History menu, the command bar, Settings). Pages by day, newest first, with search by title or address. Click opens a page, ⌘-click opens it in the background.
- Added: delete one page, a selection, a day, the last hour, today or everything. More than 50 pages, or everything, asks first. Deleted pages also leave the suggestions, the closed tabs and the file on disk.
- Added: recently closed tabs at the top of that page.
- Agents have no tool for history and cannot open the page.
- Fix: the title of a page that finished loading behind another one was missing from the history.

## 0.8.1

- Fix: paired agents and Macs could not find the browser after another app had taken its port. The port is now remembered, waited for at start, and taken back when it is free. Settings says so meanwhile.

## 0.8.0

- Added: sync between your own Macs over Tailscale or the local network. Paired with a one-time code, encrypted, no server. Spaces, pinned and open tabs, bookmarks, search engine, tab clean-up time, "never save" sites and the list of extensions.
- Added: passwords and cards can sync too, each with its own switch, off by default and needed on both Macs.
- The later change wins, also for deletes. Changes made while apart are caught up later. A password that loses is kept with the login.

## 0.7.0

- Added: Chrome extensions from the Chrome Web Store or an unpacked folder, with toolbar buttons, popups, options, on/off, remove and updates. What works is listed in docs/EXTENSIONS.md; it is not everything.
- Added: questions about filling a password or card name the extensions that can read the page. A remembered card asks again after a new one is added.
- Agents have no tool for extensions and cannot see extension pages.

## 0.6.0

- Added: saved cards fill into payment frames from Stripe, Adyen, Braintree, Square and Checkout.com, including forms with one frame per field. The question names the shop and the payment company, and each pair is remembered on its own.
- Added: billing postcode on saved cards.
- Agent screenshots cover payment frames completely.
- The packaged app refuses switches that could redirect addresses or skip certificate checks.

## 0.5.0

- Added: an agent can work on several tasks at once, 1 to 10, 3 by default. Each task runs in its own process with its own tabs, approvals, progress and Stop.
- Added: `portico-agent.mjs update` fetches the browser's own copy of the connector over the paired connection.
- Two tasks cannot type into the same tab at once; the second one is told to wait or open its own.
- A task whose connector was restarted is marked as failed instead of staying "Working" forever.
- Connectors from before 0.5.0 still work, one task at a time.

## 0.4.0

- Fix: one failed write to the profile folder could freeze the whole browser behind an error dialog. It now tries again, tells you in the sidebar if tabs cannot be saved, and keeps running.
- Added: agents can save logins (`save_login`), with their own permission per agent: Off, Ask every time or Allow. Off by default and independent of filling and reading. Changing an existing login always asks.
- Added: Undo Change for a replaced password.
- Saved passwords are removed from stored task text, progress and results.
- Errors about missing permissions name the switch and where to find it.

## 0.3.0

- Fix: the offer to save a password never appeared after pressing Next, on pages without a form, or before a vault existed. It now covers two-step sign-ins, script-driven buttons, Enter, single-page sites, shadow DOM and same-site sign-in frames, and stays through the redirects after signing in.
- Added: the offer can set up or unlock the vault and then saves without retyping.
- Added: Update when a password changed. The old one is kept with the login.
- Added: Never for This Site.
- Saved logins can be filled inside a sign-in frame of the same site. Agent screenshots now mask secret fields inside frames too.

## 0.2.1

- Portico is signed with a Developer ID and notarized by Apple.
- Added: Portico updates itself. Signed updates, progress, Check Now, an off switch, and the old version comes back if a new one does not start.
- Added: import from Arc, Chrome, Firefox, Safari, Edge, Brave, Vivaldi, Opera and Chromium.
- Added: with the sidebar hidden, moving the pointer to the window's left edge slides it in.
- Added: bookmarks, and folders for pinned tabs.
- Fix: an agent's tag stayed on a tab after the agent was done with it. Its access to the tab now ends too.

## 0.2.0

- Withdrawn within minutes, before anyone downloaded it: it was not notarized. 0.2.1 replaces it.

## 0.1.0

- First version: spaces, tabs, split view, paired agents, tasks, encrypted vault with per-agent permissions.
