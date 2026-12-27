import { LINKS } from './links.js'
import { APP_REPO_URL } from './appRepo.js'

/**
 * The GitHub release page for a given app version.
 *
 * The tag format matches what the release workflows actually create:
 * .github/workflows/main.yml tags `v$(package.json version)` and
 * nightly.yml tags `v${base}-nightly.${run_number}`, so a plain `v` prefix in
 * front of the version string is correct for both stable and nightly builds.
 *
 * A leading `v` already on the version is stripped rather than doubled.
 * app.getVersion() returns package.json's version, which carries no prefix, so
 * this cannot fire today -- but `vv1.2.3` is not a tag either workflow creates,
 * and a URL that 404s is worse than one built from a normalized string.
 */
export function releaseUrlFor(version) {
  const tag = String(version ?? '').trim().replace(/^v+/i, '')
  // Build identity, not the currently selected feed, owns the release notes.
  const repo = tag.includes('-fork.') ? APP_REPO_URL : LINKS.github
  return `${repo}/releases/tag/v${tag}`
}
