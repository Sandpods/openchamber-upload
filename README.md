# OpenChamber Upload

OpenChamber Upload adds file and folder uploads to the compose bar and rail.
The host service writes uploads into the open project and unpacks ZIP files
after checking their central-directory metadata.

The service runs with the sandbox user's filesystem access. Its extension
permission scopes are not an operating-system sandbox. Review and approve the
service only when you trust the extension.

## Development

Install dependencies and run the service tests with Bun:

```sh
bun install
bun test
```

Rebuild the files OpenChamber loads directly from the extension:

```sh
bunx openchamber-guest-bundle panel/panel.ts panel/panel.js
bunx openchamber-guest-bundle panel/attach.ts panel/attach.js
bunx openchamber-guest-bundle --node service/main.ts service/main.js
bunx openchamber-guest-check
```
