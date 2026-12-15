# Native shell drop

`desk-drop.node` is a small N-API addon that gives each box a Windows `IDropTarget`.
It exists because Chromium's HTML5 `drop` only exposes `Files`; desktop shell items
(This PC, Network, Control Panel, Recycle Bin, the user folder) arrive as
`CFSTR_SHELLIDLIST`, which never reaches the renderer.

The addon:

- registers an `IDropTarget` on the box window and its Chromium child windows;
- accepts `CF_HDROP` and `Shell IDList Array`;
- sends base64 events to the main process:
  - `file:<base64 utf8 path>`
  - `shell:<base64 desktop-absolute parsing name>`
  - `enter` / `leave` / `drop`
- uses Node-API 10 and a delay-load hook that redirects `node.exe` imports to the
  loading Electron executable.

The main process turns `file:` into the normal add-box path and `shell:` into
`box.virtuals`, so system icons stay virtual entries rather than filesystem moves.

## Rebuild

The binary is prebuilt in `../assets/desk-drop.node`. Rebuild it when Electron's
Node ABI changes or when editing `desk-drop.cc`.

Requirements:

- Visual Studio 2022 Build Tools with the C++ workload;
- Electron headers for the exact Electron version;
- a matching `node.lib`.

`native/build.ps1` reads headers and `node.lib` from these environment variables:

```powershell
$env:MIMICAT_NATIVE_HEADERS = 'C:\path\to\node_headers\include\node'
$env:MIMICAT_NATIVE_NODELIB = 'C:\path\to\node.lib'
powershell -ExecutionPolicy Bypass -File native/build.ps1
```

For Electron 45.5.0 the headers are available at
`https://electronjs.org/headers/v45.5.0/node-v45.5.0-headers.tar.gz` and the
import library at `https://electronjs.org/headers/v45.5.0/win-x64/node.lib`.
