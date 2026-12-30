# Releasing Kiste

Kiste follows [Semantic Versioning](https://semver.org/). Before 1.0.0 a minor version (`0.x.0`) may break things; a
patch version (`0.x.y`) only fixes them. All `package.json` files carry the same version; the server reports it at
`GET /api/v1/health`, in the OpenAPI document and to MCP clients, and the CLI compares its own version with it
(`kiste --version`).

The README sends people to `docker-compose.yml` and `docs/agent-setup.md` on `main`, while the image they get is the last
release. A change to these files that needs a newer image must therefore be released right after it is merged.

## Steps

1. Start from an up-to-date `main` with green CI.
2. Draft the changelog section from the Conventional Commits since the last tag:

   ```bash
   pnpm changelog draft 0.2.0          # or: node scripts/changelog.ts draft 0.2.0 --since v0.1.0
   ```

   It lists `feat`, `fix` and `perf` commits (breaking changes first: `feat!:` or a `BREAKING CHANGE:` line) and leaves
   out docs, tests, CI and chores. Edit it into something a user wants to read: merge related entries, drop internal
   ones, explain what a breaking change means for an upgrade. Put it on top of `CHANGELOG.md`, below the introduction.
3. Set the version in every `package.json` (root, `apps/*`, `packages/*`), run `pnpm api:generate` (it writes the version
   into `packages/api/openapi.json`) and give the section its date: `## [0.2.0] - 2027-01-31`. A section still marked
   `unreleased` stops the release.
4. Open a pull request `chore: release 0.2.0`, wait for CI, squash-merge it.
5. Tag the merge commit on `main` and push the tag:

   ```bash
   git switch main && git pull
   git tag -a v0.2.0 -m "Kiste 0.2.0"
   git push origin v0.2.0
   ```

The tag starts [`.github/workflows/release.yml`](../.github/workflows/release.yml), which

- checks that the tag equals the version in `package.json` and that `CHANGELOG.md` has a dated section for it,
- builds the Docker image for `linux/amd64` and `linux/arm64`, each on a native runner, checks that the CLI in it reports
  the version, starts it (`scripts/smoke-image.sh`: migrations, a thumbnail, a sign-in) and pushes it to
  `ghcr.io/quirkfish/kiste` as `0.2.0-amd64` and `0.2.0-arm64`,
- when both are fine, joins them under `0.2.0`, `0.2` and `latest` (a pre-release such as `v0.3.0-rc.1` only under
  `0.3.0-rc.1`),
- creates the GitHub Release with the changelog section as its notes.

Only that workflow publishes, and only for a tag: a push to a branch or a pull request never does. If a job fails,
fix the cause on `main`, delete the tag (`git push origin :v0.2.0`, `git tag -d v0.2.0`) and tag again; an image tag
that was already pushed is overwritten by the next run.

Tag releases in version order: the workflow moves `latest` to whatever it builds, so a patch for an older minor version
(`v0.1.5` after `v0.2.0`) would move `latest` back. Do not tag those until the workflow handles them.

## Package names

The publishable packages are `@quirkfish/kiste` (`packages/cli`, the command `kiste`) and `@quirkfish/kiste-api`
(`packages/api`, MIT). `@kiste/core`, `@kiste/server` and `@kiste/web` are internal and never published; the npm scope
`@kiste` belongs to someone else ([ADR 0032](decisions/0032-npm-package-names.md)). No release publishes to npm yet: both
packages are still `private`, and the CLI is delivered by the server (`/cli/kiste.mjs`, ADR 0010) and in the image.

## Once, before the first release

- After the first push, the package `ghcr.io/quirkfish/kiste` appears under the organization's packages. Make it public
  (package settings, "Change visibility") and check that it is linked to this repository.
