# Contributing

## Development

```sh
pnpm install
pnpm test
pnpm build
```

```sh
pnpm version patch  # or minor/major
```

`pnpm version` runs lint, format, types, tests and build, regenerates
CHANGELOG.md with git-cliff, then pushes the tag, which triggers the publish
workflow. Edit the generated section before the tag is pushed if a release
needs the prose earlier versions carry.

## Publishing

Releases publish automatically via GitHub Actions using npm trusted publishing (OIDC, no stored token). The publish job needs `id-token: write`; trusted publishing attaches provenance without a `--provenance` flag.

This repo is already configured for trusted publishing. To set up a new package: `npm trust github <pkg> --file publish.yml --repo GMOD/<repo> --allow-publish` (requires npm >=11.15.0 and 2FA).

Once npm publish succeeds, the `release` job creates the GitHub release for the
tag, taking its notes from that version's CHANGELOG.md section.
`scripts/release-notes.sh` extracts the section, so run the script with a
version to preview a release's notes.
