# Repository Guidelines

## Project Structure & Module Organization
- Chrome MV3 source is under `src/`. The runtime service worker is `src/background/production-service-worker.js`. HTML-to-Markdown conversion runs in `src/background/offscreen.js`. Page capture is `src/contentScript/capture.js`. The popup is `src/popup/optimized-popup.html`. Options are `src/options/`. Shared helpers are `src/shared/`.
- Older background modules, `src/background/service-worker.js`, `src/background/background.js`, and `src/popup/popup.html` stay in the tree for unit tests. `npm run build` does not copy them into `dist/chrome/`.
- Assets in `media/` and `src/icons/`. Reference docs: `README.md`, `user-guide.md`, `PRIVACY.md`, `docs/`.
- Jest tests in `tests/`. Requirement-driven browser tests in `e2e/` with the catalog in `specs/requirements.json`.

## Build, Test, and Development Commands
- `npm install` — install root dependencies.
- `npm run build` — pack the Chrome extension to `dist/chrome/` and `dist/markdownload-chrome-<version>.zip` without launching a browser.
- `npm run deploy:chrome` — pack, load the extension in Chrome for Testing, and check the production service worker.
- `npm run health-check` — local release preflight. The JSON report is written to `reports/`.
- `npm run e2e:req` — requirement-driven Chrome E2E. `npm run e2e:all` is the same command.
- `npm run e2e:chrome`, `npm run e2e:docs`, and `npm run e2e:adversarial` — supplemental browser probes. They are not a second pass/fail gate.
- `npm test` — Jest suite. It is not the 4.1.0 release gate.
- `npm run test:ci` — Jest in CI mode.

## Coding Style & Naming Conventions
- 2-space indentation; single quotes in JS/JSON.
- Kebab-case directories, camelCase exports; PascalCase for constructors/factory wrappers.
- Place shared runtime helpers in `src/shared/`.

## Testing Guidelines
- Jest specs are named `*.test.js`.
- Browser E2E cases declare a `req` id from `specs/requirements.json`. Regression cases must pass. Gap cases must fail for the documented reason.
- `E2E-ENTRY-01` must open a real action popup. If the machine has no foreground window, the runner records an environment limit and does not open a background tab instead.
- Do not mock the system under test to force a green result.

## Commit & Pull Request Guidelines
- Conventional commits (`feat:`, `fix:`, `refactor:`, `test:`, `ci:`, `docs:`, `chore:`); one concern per commit.
- PRs state intent, link issues, and include before/after screenshots for UI-facing changes.
- Run `npm run health-check`, `npm run build`, and `npm run e2e:req` before a Chrome release.

## Security & Configuration Tips
- Update `src/manifest.json` alongside behavioral changes, and keep `PRIVACY.md` aligned with the permissions you ship.
- Keep `package.json`, `package-lock.json`, `src/manifest.json`, and `service-worker-config.js` on the same version. `npm run build` rejects a mismatch.
- Refresh `user-guide.md` when the recorded user journey changes.
