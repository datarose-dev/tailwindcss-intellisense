# Datarose Tailwind CSS Language Server

This [Language Server Protocol](https://github.com/Microsoft/language-server-protocol) implementation ships inside [Datarose Tailwind CSS IntelliSense](../../README.md). It is not a separate Datarose npm distribution.

## Build from the repository root

```bash
pnpm install --frozen-lockfile
pnpm -r run build
```

## Run

```bash
node packages/tailwindcss-language-server/bin/tailwindcss-language-server --stdio
```

```
Usage: tailwindcss-language-server [options]

Options:

  --stdio          use stdio
  --node-ipc       use node-ipc
  --socket=<port>  use socket
```

Licensed under [AGPL-3.0-or-later](LICENSE), with the original [MIT notice](UPSTREAM-LICENSE).
