# Releasing

Exact commands for the owner to publish a release. They were prepared for v0.1.0 but **not run by the team** (see the last section). npm website details (menu names, token options) were written from npm's documentation on 2026-12-14 and could not be tried; check them on npmjs.com as you go.

## How publishing works

`.github/workflows/release.yml` runs whenever a `v*.*.*` tag is pushed. It runs the full quality gate without any npm credential, then `npm publish --provenance --access public --ignore-scripts`, in the GitHub environment `npm-publish`.

Decide the publish path **before** pushing a tag:

- **Preferred:** publish v0.1.0 **by hand** with your npm account and 2FA (step 6), then set up **npm Trusted Publishing** for later releases (step 8). Trusted publishing uses a short-lived OIDC token from the workflow, so no npm token is stored in GitHub, and npm adds the provenance attestation itself.
- **Fallback:** an npm access token stored as a secret of the `npm-publish` environment (step 5b), used by `release.yml` for v0.1.0 too.

## 0. Prerequisites

```sh
eval "$(fnm env)" && fnm use        # Node 26 from .nvmrc
gh auth status                      # logged in to GitHub as sefas-labs
npm whoami                          # logged in to npm, 2FA enabled on the account
npm ci
npm run typecheck && npm run lint && npm run format:check && npm run build && npm run test:coverage && npm run test:e2e
npm view mcp-tcg-inventory          # E404 means the name is still free (it was on 2026-12-14)
```

## 1. First commit

```sh
git status --porcelain --untracked-files=all   # must not list dist/, coverage/, *.db, .team/ or *.tgz
git add -A
git commit -m "feat: initial release of mcp-tcg-inventory v0.1.0"
```

## 2. Create the GitHub repository and push

```sh
gh repo create sefas-labs/mcp-tcg-inventory --public --source=. --remote=origin \
  --description "MCP server for a trading card game store inventory (MTG, Pokémon, One Piece) backed by SQLite." --push
```

## 3. Wait for CI

```sh
gh run list --workflow ci.yml --limit 1
gh run watch <run-id> --exit-status
```

The first run is the first time the tests run on Windows and Linux; fix anything it finds before tagging.

## 4. Protect releases (mandatory, before any tag)

GitHub creates the `npm-publish` environment automatically the first time `release.yml` runs, but **without any protection**. Set it up first, in the repository on github.com:

1. **Settings → Environments → New environment** named `npm-publish`:
   - **Required reviewers:** add yourself, so every publish waits for your approval;
   - **Deployment branches and tags:** choose **Selected branches and tags** and add the tag rule `v*`.
2. **Settings → Rules → Rulesets → New tag ruleset**, target tags matching `v*`: restrict creation, update and deletion so that only you (repository admin, in the bypass list) can create release tags.
3. **Settings → Code security:** enable Dependabot alerts and security updates, and private vulnerability reporting (CONTRIBUTING.md points to it).
4. **Settings → Rules:** protect `main` and require the CI checks to pass.

## 5. Choose the publish path

**5a. Preferred, manual first publish.** Disable the workflow so the tag push does not start a publish that has no credential (it would only fail, but a failed release run is confusing):

```sh
gh workflow disable release.yml
```

**5b. Fallback, token in the environment.** Create a **granular access token** on npmjs.com with read and write access to the `mcp-tcg-inventory` package only and the shortest expiry that covers the release. If your account requires 2FA for writes, the token must be allowed to bypass 2FA or npm will refuse the publish (`EOTP` / `E403`), so treat it as a high-value secret and revoke it right after publishing. Store it in the environment only, never as a repository-wide secret:

```sh
gh secret set NPM_TOKEN --env npm-publish
```

## 6. Tag

```sh
git tag -a v0.1.0 -m "v0.1.0"
git push origin v0.1.0
```

- With **5a**: publish by hand now (npm asks for your 2FA code; `prepublishOnly` runs the full gate first):

  ```sh
  npm publish --access public
  ```

- With **5b**: approve the waiting "Release" run in the Actions tab (required reviewer), then watch it:

  ```sh
  gh run list --workflow release.yml --limit 1
  gh run watch <run-id> --exit-status
  ```

  Revoke the token on npmjs.com afterwards.

## 7. GitHub release and verification

```sh
gh release create v0.1.0 --title "v0.1.0" --notes-file docs/release-notes/v0.1.0.md --verify-tag
npm view mcp-tcg-inventory version
npx -y mcp-tcg-inventory@0.1.0 --version
```

## 8. Trusted Publishing for later releases (after the first publish)

On npmjs.com, in the settings of the `mcp-tcg-inventory` package, add a **trusted publisher** for GitHub Actions:

- organization or user: `sefas-labs`
- repository: `mcp-tcg-inventory`
- workflow filename: `release.yml`
- environment name: `npm-publish`

npm does not check this configuration when you save it, and a new trusted publisher must complete a successful publish within a short time (2 days per npm's documentation), so set it up just before the next release. Trusted publishing needs npm CLI 11.5.1 or newer, which Node 26 includes. Then:

```sh
gh workflow enable release.yml
gh secret delete NPM_TOKEN --env npm-publish   # only if you used 5b
```

and, in the package settings, choose **"Require two-factor authentication and disallow tokens"** so that only you (with 2FA) and the trusted workflow can publish. Later releases: bump the version and CHANGELOG, commit, push, wait for CI, tag (step 6), approve the run, create the GitHub release (step 7).

## Not performed by the team (D9)

None of these were run: `git commit`, `gh repo create`, `git push`, the first CI run, the repository settings in step 4, `gh workflow disable`, `gh secret set`, `git tag`, `npm publish`, `gh release create` and the trusted publisher setup. The demo GIF and screenshots (README "Demo") are also still to do.
