# Dependency security maintenance

## Backend (Render): fixed 2026-12-14

`npm audit` in `backend/` reported 8 vulnerabilities (2 critical, 3 high, 3 moderate). All were fixed with `npm audit fix` (never `--force`). Every update is a patch or minor release inside the ranges `package.json` already allows, so `package.json` itself did not change; only `backend/package-lock.json` did.

| Package | Severity | Before | After | Used in production |
|---|---|---|---|---|
| proxy-addr | critical | 2.0.7 | 2.0.8 | yes (Express) |
| cross-spawn | critical | 7.0.6 | 7.1.2 | no (test runner, Windows only) |
| body-parser | high | 1.20.6 | 1.20.9 | yes (request bodies) |
| multer | high | 2.2.0 | 2.5.0 | yes (admin and affiliate uploads) |
| source-map-js | high | 1.2.1 | 1.3.0 | yes (inside sanitize-html) |
| sanitize-html | moderate | 2.17.6 | 2.18.2 | yes (product descriptions) |
| qs | moderate | 6.15.3 | 6.16.3 | yes (Express 4.22.2 to 4.22.3) |
| ip-address | moderate | 10.5.0 | 10.7.7 | yes (rate limiter) |

After the fix: `npm audit` 0 vulnerabilities, `tsc --noEmit` clean, backend tests 1781/1781.

## Frontend build tools: open, for a separate maintenance update

`npm audit` at the repo root reports 5 findings. With build tools excluded (`npm audit --omit=dev`) it reports 0: they are all in the Vite build toolchain, which builds the static site and never ships to visitors. Most of the advisories concern the Vite development server (`npm run dev`), which only runs on a developer's machine.

| Package | Severity | Fix |
|---|---|---|
| nanoid | high | patch, `npm audit fix` (no major upgrade) |
| postcss | high | patch, `npm audit fix` (no major upgrade) |
| source-map-js | high | patch, `npm audit fix` (no major upgrade) |
| esbuild | moderate | only through a Vite major upgrade |
| vite 5.4.21 | high | only through a Vite major upgrade (8.x) |

Recommended maintenance update:

1. Run `npm audit fix` (never `--force`) at the repo root to take the three patch fixes, then `npm run build` and the full local smoke suite (`npm run test:smoke`).
2. Leave Vite on 5.x for now. Moving to a new Vite major is a planned upgrade of its own (config and plugin changes, full smoke run, live check), not a security patch. Until then, run `npm run dev` only on a trusted network and don't open untrusted sites in the same browser while it runs.
