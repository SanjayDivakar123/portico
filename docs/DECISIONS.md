# Why this is a new Electron app

Checked on 2026-12-23. For YARC only the README, package file and file list were read. No code was copied from any of these.

| Project | License | Base | Verdict |
|---|---|---|---|
| yenebeb/yarc | GPL-3.0 | Electron | Closest match, active, no Chromium build. It already has local MCP control. But any product built on it must ship its source under the GPL, and it has no password and card vault, remote agents or task panel. |
| Compass-Browser/Compass | BSD-3 | Chromium fork | Good license. Building it means compiling Chromium. |
| lucianodiisouza/flecha-browser | MIT | Chromium fork | Good license, has local MCP. Building it means compiling Chromium. |
| browseros-ai/BrowserOS | AGPL-3.0 | Chromium fork | License and Chromium build both rule it out. |
| Halo (`~/code/arc-clone`) | own work | CEF + Swift | No agent layer, and its standard CEF build cannot play H.264 video. |

If shipping under the GPL is acceptable, a YARC fork would bring extensions, ad blocking, sync and importers that this app lacks.

The main cost of Electron is Google sign-in, which Google can block, and no protected video. Flecha left Electron for that reason. The vault, pairing, permissions, tasks and MCP server in `src/core` do not depend on Electron, so they can move to a Chromium fork later.

Libraries: the official MCP SDK, zod, selfsigned (certificate), htm with Preact (UI). `electron-chrome-extensions` for extension support; it was GPL or paid until October 2026 and is MIT from version 4.10.0, which is the one used. All MIT or Apache-2.0.
