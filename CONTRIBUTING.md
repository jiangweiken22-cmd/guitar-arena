# Contributing to Lianjita (练吉他)

Thank you for contributing to **Lianjita (练吉他)**, a Pad-first daily guitar practice companion, skill-bound card battle workspace, and asynchronous AI + human mentor teaching desk.

---

## Core engineering principles

1. **Pad-first horizontal ergonomics (`1366x1024`)**:
   - Student and mentor layouts target a horizontal tablet viewport (`1366x1024` at `2x` Retina without horizontal scroll overflow) while remaining usable on desktop browsers.
   - Keep the full-screen Focus Score reader clutter-free so a tablet resting on a music stand shows large staff/TAB notation and essential bottom controls (metronome, BPM, timer, volume, save).
2. **Human mentor authority over final grading**:
   - Automated checks and the online AI guitar tutor exist to shorten waiting times and reduce repetitive explanations. Never auto-assign final `D` to `S` skill ratings without explicit human teacher confirmation, and ensure student AI questions continue syncing to the mentor supervision board.
3. **Practice-driven card balance (zero pay-to-win)**:
   - Stat boosts in **Qinling Battle** must derive strictly from verified practice progress, mentor `D` to `S` skill grades, and allocated practice attributes. Do not add paid stat multipliers.
4. **Credential and privacy hygiene**:
   - Never commit `.env` files, API keys, personal student recordings, local filesystem paths, server IP addresses, or production account passwords into source files, fixtures, screenshots, or documentation.

---

## Local development setup

Lianjita uses the built-in `node:sqlite` module introduced in **Node.js `>= 22.5`**, requiring no external database daemon:

```bash
git clone https://github.com/jiangweiken22-cmd/guitar-arena.git
cd guitar-arena

# Install dependencies from package-lock.json
npm ci

# Start the Vite frontend (:9000) and Node.js SQLite backend (:8789)
npm run dev
```

- Open `http://localhost:9000` in your browser (use browser device emulation at `1366x1024` to test the horizontal iPad layout).
- Local development mode automatically prepares a local SQLite database and local-only demo accounts so you can test both the student workspace and the `#teacher` workbench without touching production data.

---

## Pre-PR verification checklist

Before opening a pull request, run the project checks and verify a clean production bundle:

```bash
npm run check   # TypeScript static type check
npm test        # Automated test suite
npm run build   # Vite client and PWA production bundle
```

If you modify UI views, verify both the student routes (`/#home`, `/#practice`, `/#video`, `/#teacherBoard`, `/#skills`, `/#skillTreeFull`, `/#friends`, `/#growth`, `/#shop`) and the mentor workbench (`/#teacher`) at `1366x1024` with `overflowX: false`.

---

## Pull request workflow

1. Fork the repository and create a focused topic branch from `main`.
2. Keep changes scoped to a single fix or feature, and add or update tests for backend SQLite queries, card stat formulas, or API routes.
3. Describe what changed, how you verified it locally, and any scope limitations introduced.

By submitting a contribution, you agree that your work is licensed under the [MIT License](./LICENSE).
