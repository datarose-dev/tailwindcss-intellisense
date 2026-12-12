# Contributing

Thanks for your interest in contributing to Tailwind CSS IntelliSense! Please take a moment to review this document **before submitting a pull request**.

## Pull requests

**Please ask first before starting work on any significant new features.**

Open [a feature request](https://github.com/datarose-dev/tailwindcss-intellisense/issues/new) before starting significant work. Target `master` with your pull request.

## Building the Extension

You can build the VSIX package by running these commands in the project root.

```bash
pnpm install --frozen-lockfile
pnpm -r run build
pnpm --filter vscode-tailwindcss run package
```
