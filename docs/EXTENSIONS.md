# Chrome extensions in Portico

Electron supports part of what Chrome offers extensions. `electron-chrome-extensions` (MIT) adds toolbar buttons, tabs, windows, menus, cookies and notifications. Portico adds verified installs from the Chrome Web Store, popup sizing, packaged block lists, and harmless stand-ins for the rest.

## Tried on 2026-12-23

Installed from the real store into a new profile. "Works" means its main job was seen working, not that every feature was tested. Nothing was signed in to.

| Extension | Version | Result | Seen |
|---|---|---|---|
| Dark Reader | 4.9.138 | Works | Page turns dark, popup with all controls |
| uBlock Origin Lite | 2026.1223.54 | Works | 19,207 rules loaded, an ad script and a tracker blocked, an ordinary script not |
| Vimium | 2.4.2 | Works | `f` shows link hints. Its bookmark and history search stay empty |
| Bitwarden | 2026.11.2 | Partly | Starts and shows its sign-in. Not signed in, so filling is untested. No unlock through the desktop app |
| Grammarly | 14.1356.0 | Partly | Loads into text fields, popup works. Not signed in. No side panel |
| Google Translate | 2.0.18 | Partly | The popup's text box works. It leaves page translation to Chrome, which Portico does not have |
| React Developer Tools | 8.0.1 | Partly | Its hook is on the page. The popup does not recognise pages, and the panels in Developer Tools were not tested |
| Tampermonkey | 5.5.1 | Does not work | Needs Chrome's user scripts feature |

## Not available

User scripts, side panels, talking to other apps (native messaging), bookmarks, history, downloads, tab groups, debugger, capture, Google sign-in for extensions, keyboard shortcuts set by extensions, themes. An extension that needs one of these may start but miss that part.

## Safety

See [SECURITY.md](SECURITY.md#extensions).
