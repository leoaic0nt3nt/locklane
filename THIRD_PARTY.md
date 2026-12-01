# Third-party software

LOCKLANE's MIT license covers its own orchestration code, interface and scripts. It does not relicense upstream components.

- [Claude Cage v0.1.8](https://github.com/Lee-xeo/Claude-Cage/tree/v0.1.8), source commit `9a35a1452cc893525a7fcf50da172d83bc4c4a81`. Copyright Sylvain Zimmer and Claude Cage contributors. The source snapshot in [third_party/claude-cage](third_party/claude-cage) includes the original [MIT license](third_party/claude-cage/LICENSE), [notice](third_party/claude-cage/NOTICE) and [dependency licenses](third_party/claude-cage/THIRD_PARTY_LICENSES). LOCKLANE changes the desktop localization and launch integration.

- [sing-box 1.14.4](https://github.com/SagerNet/sing-box/tree/v1.14.4): GPL-3.0-or-later; [license](https://github.com/SagerNet/sing-box/blob/v1.14.4/LICENSE).
- [Xray-core 26.11.9](https://github.com/XTLS/Xray-core/tree/v26.11.9): MPL-2.0; [license](https://github.com/XTLS/Xray-core/blob/v26.11.9/LICENSE).
- [Tailscale](https://github.com/tailscale/tailscale): BSD-3-Clause. Installed from its official stable Debian repository.
- [wireguard-go](https://git.zx2c4.com/wireguard-go/) and [wireguard-tools](https://git.zx2c4.com/wireguard-tools/): upstream licenses apply.
- Debian packages, Node.js, Go, Docker Desktop and Docker Engine retain their own licenses and support requirements.
- Claude Code is obtained by the end user's Docker build from Anthropic's npm package, version 2.1.326. No Claude account, token, native host binary or subscription is distributed with LOCKLANE. Anthropic's terms apply.

The release ZIP contains orchestration binaries and source references, not bundled VPN cores or Claude binaries. The user's build pulls upstream images. If you redistribute built runtime images, include the relevant notices and satisfy corresponding source/license obligations; the source links above identify the core versions used here.

Interface icons: [Lucide](https://github.com/lucide-icons/lucide), ISC license. Settings and refresh paths are sourced from the official icon repository.

- [xterm.js](https://github.com/xtermjs/xterm.js) and its fit addon: MIT. Notices are in [docs/licenses](docs/licenses).

The Managed activation screen embeds a Cyrillic/Latin subset of Rubik under the SIL Open Font License (docs/licenses/rubik.txt). The Claude integration mark comes from the existing Claude Cage UI asset credited to Simple Icons. Claude is a trademark of Anthropic.

- The local desktop viewer bundles the unmodified noVNC 1.6.0 core (MPL-2.0) and its upstream dependencies. [Corresponding source](https://github.com/novnc/noVNC/tree/v1.6.0) and [notices](docs/licenses/noVNC.txt).
- Claude Desktop for Linux is installed from Anthropic's signed apt repository during the recipient's image build. Locklane archives include the viewer and installer code. [Official installation](https://code.claude.com/docs/en/desktop-linux).
- The launcher uses [Gorilla WebSocket](https://github.com/gorilla/websocket) (BSD-2-Clause) and [gofrs/flock](https://github.com/gofrs/flock) (BSD-3-Clause). License texts are included in the archive.
- The desktop seccomp policy derives from [Moby's default profile](https://github.com/moby/profiles/blob/a0fa70805f742f7da15b367770d802ea2a86c68b/seccomp/default.json), Apache 2.0. The final rules enable Chromium's nested namespace sandbox in an unprivileged container on amd64 and arm64.
