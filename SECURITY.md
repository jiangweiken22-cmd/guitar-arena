# Security Policy

## Supported versions

| Version | Supported |
| :--- | :---: |
| `1.0.x` (`main`) | Yes |

---

## Built-in security and data-privacy boundaries

Lianjita serves young guitar learners, families, and remote mentors, so credential isolation, media retention limits, and human oversight are built into the default workflow:

1. **Separation of local dev seeds and production accounts**:
   - Local seed demo accounts exist strictly for `npm run dev` against a local `node:sqlite` file.
   - Production deployments disable local quick-login helpers (`NODE_ENV=production`) and never expose live mentor or test credentials in public documentation or client bundles.
2. **7-day cloud video lifecycle**:
   - Student practice recordings (`MP4`, `MOV`, `WebM`, typically 20 to 30 seconds) are retained for 7 days by default before media cleanup removes raw video files, while structured text diagnostics, `[M:SS]` timestamps, and mentor comments remain stored in SQLite.
3. **Upload validation & role isolation**:
   - Media and custom sheet-music uploads enforce file-type, size, and authenticated session checks.
   - Mentor endpoints (`/api/teacher/*` backing `#teacher`) verify mentor/admin role permissions on the server so students can access only their own records and permitted class co-practice summaries.
4. **Human-in-the-loop AI guardrail**:
   - Student prompts sent to the online AI guitar tutor are logged directly to the bound mentor's AI Supervision tab so teachers can audit answers, correct edge-case fingering advice, and send follow-up micro-prescriptions.

---

## Production deployment checklist

When hosting Lianjita on a public server:

- Run on **Node.js `>= 22.5`** behind an HTTPS reverse proxy (such as Nginx, Caddy, or Cloudflare) with TLS enabled.
- Set `NODE_ENV=production` and configure a strong, unique `SESSION_SECRET`.
- Store the `node:sqlite` database file and upload directory on a persistent volume outside the public static web root, with restrictive OS file permissions (`0600` / `0700`).
- Keep model API keys (such as DashScope / Qwen keys) strictly in server-side environment variables; never expose them in `VITE_*` client variables.
- Configure reverse-proxy request body limits appropriate for short practice clips and verify that the 7-day expired-video cleanup job is active.

---

## Reporting a vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities, authentication flaws, unauthorized cross-student data access, or upload validation bypasses.

Report security issues privately through **GitHub Security Advisories**:

- **Private advisory URL**: https://github.com/jiangweiken22-cmd/guitar-arena/security/advisories/new

Please include:
- The affected API route, frontend view, or configuration option;
- Minimal steps or a proof-of-concept request to reproduce the issue;
- Potential impact on student or mentor data and any suggested fix.

We review private reports promptly and publish fixes before public disclosure.
