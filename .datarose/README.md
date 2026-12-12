# Datarose automation

Leave root `scripts/` byte-for-byte identical to the upstream merge base. It is
upstream source, not the release entry point for this distribution. Keep fork
helpers here, outside the VSIX package root.
CI compares `scripts/` with the merge base of `HEAD` and `origin/upstream`.

- `scripts/upstream/` tracks stable releases and prepares reviewed sync PRs.
- `scripts/release/` selects the version, prepares manifests, checks the VSIX and
  manages GitHub releases. Build jobs do not need release write permissions.
- `tests/` exercises version selection and release behavior without publishing.

Run the checks from the repository root. Set `INTELLISENSE_VSIX_FIXTURE` to an
absolute path to a built VSIX to include archive validation.

```sh
node --test .datarose/tests/*.checks.cjs
```

Use the manual workflows described in the [release guide](../README.md) for
preparation, preview and publication. Do not run upstream publishing commands.
