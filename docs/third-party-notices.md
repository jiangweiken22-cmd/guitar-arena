# Third-party notices

This release keeps the learner-facing notation lightweight: TAB is the default view, numbered notation is optional, and no staff-notation renderer is bundled. MusicXML is retained only as an interchange field.

## Runtime and build dependencies

Versions are locked in `package-lock.json`; license text should be refreshed when dependencies change.

| Package | License | Use |
| --- | --- | --- |
| React / React DOM | MIT | UI runtime |
| motion 14.2.0 | MIT | Learner answer feedback and skill-path animations |
| canvas-confetti 1.9.4 | ISC | Milestone celebration |
| sonner 2.0.8 | MIT | Toast notifications |
| i18next 26.4.4 / react-i18next 17.0.16 | MIT | Fixed UI language resources |
| lucide-react | ISC | UI icons |
| jpeg-js 0.4.4 | BSD-3-Clause | Server-side strict JPEG decoding; original LICENSE ships with runtime |
| pngjs 7.0.0 | MIT | Server-side PNG pixel and CRC validation; original LICENSE ships with runtime |
| @fontsource/nunito 5.3.0 / Nunito | SIL Open Font License 1.1 | Self-hosted Latin and Latin-ext normal 700/800/900 fonts with upstream Unicode ranges; other scripts use system fallback. Original copyright and OFL text ship in `docs/Nunito-OFL.txt` |
| Vite / @vitejs/plugin-react | MIT | development and build |
| vite-plugin-pwa | MIT | PWA manifest and service worker |

Test-only packages (`vitest`, Testing Library, `jsdom`, `fake-indexeddb`, TypeScript and coverage tooling) are not shipped in the browser bundle. Their license metadata is retained in the lockfile.

The server release includes only the allowlisted `jpeg-js` and `pngjs` package runtime files and their original license texts under `node_modules/`; no frontend toolchain or historical platform dependency tree is copied to the server package. Exact server versions are recorded in `server-runtime-dependencies.json` in each release.

## Models and data

- Uploaded-video local analysis uses the repository's own autocorrelation estimator and onset/evidence helpers; no pitchy, Meyda, Basic Pitch, CREPE, Oemer, Audiveris, alphaTab, OSMD or VexFlow package is bundled.
- The local post-practice transcription flag is disabled by default. It must not be described as active until a model and its license are recorded here.
- The built-in《欢乐颂》practice score is rendered from repository-owned structured note data; no unverified score image or demonstration video is included in the runtime release.

Before distributing a model or dataset, add its exact version, source URL, license, weight checksum and attribution to this file.

## Public repository distribution gate

This public repository is distributed under the MIT License (`LICENSE`), while third-party dependencies and bundled font files remain governed by their respective upstream licenses listed above (`docs/Nunito-OFL.txt` for Nunito).

Prior to public open-source publication, the repository tree and Git history were audited and sanitized to exclude non-redistributable and environment-specific artifacts:

- account-private character and story reference artwork (`references/yiyi/` and private `yiyi` skin/avatar assets);
- historical test or template assets named after third-party properties (such as Doraemon, Minions, Frozen, and My Little Pony);
- local operational files, databases, secrets, and authentication QR screenshots (`lark-auth-qr*.png`).
