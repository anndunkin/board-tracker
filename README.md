# Board Tracker

A Windows desktop app for tracking current, past, and potential board and
advisory positions — companies, position status and type, cash and
non-cash compensation (with configurable equity instruments and vesting
schedules), linked agreement/document files, and missing-document tracking.

Built with Electron + React + TypeScript + SQLite (`better-sqlite3`),
following the same conventions as [Address Book](https://github.com/anndunkin/address-book),
[Inkwell](https://github.com/anndunkin/inkwell), and
[IDP Manager](https://github.com/anndunkin/idp-manager).

See [RELEASE_PLAN.md](./RELEASE_PLAN.md) for the phased delivery plan across
releases.

## Status

Current development version: v0.8.3. See [CHANGELOG.md](./CHANGELOG.md) for this version's dependency and security updates; the staged feature roadmap remains in [RELEASE_PLAN.md](./RELEASE_PLAN.md).

## Documents

Documents (board agreements, stock grants, share confirmations, etc.) are
**linked, not copied** — the app stores a reference to the file's existing
location and opens it with your system's default handler. Structured data
extraction from documents is Perplexity-assisted: the app itself never
calls an external AI API. See RELEASE_PLAN.md for the v0.4.0 import
workflow.

## Testing

`npm test` runs the unit tests. The Windows build on GitHub also runs `scripts/upgrade-test.mjs`. It installs the previous release, saves test records in it, then checks that upgrading, repairing and uninstalling all keep them. It runs only on GitHub's Windows machines because it installs and removes the app.

## License

Private use — Dunkin Global Advisors.
