# Kova: security practices

Kova is a **single-user personal health dashboard**, operated by one person for private use. It is not a commercial product and has no other users. This document describes the security controls in place, their known gaps, and how to report an issue.

**Last updated:** December 2026

## Security contact

| | |
|---|---|
| **Name** | Parker Hayashi |
| **Role** | Owner and developer |
| **Contact** | Open a private security advisory on [GitHub](https://github.com/parkerhayashi/kova/security/advisories/new), or email the address on the GitHub account |

## Scope

Kova brings together personal health data (Garmin runs, rides, sleep, HRV and weigh-ins; Hevy lifting; nutrition; older Oura history) and personal finances into a private Next.js app backed by Supabase Postgres. Third-party credentials are used only on the server, and the browser only sees data the server sends it.

## Access control

- **Login:** the whole app sits behind a password (`KOVA_PASSWORD`). A successful login sets an HttpOnly, Secure, `SameSite=Lax` session cookie signed with HMAC-SHA256 (`AUTH_SECRET`) that lasts 30 days. Without a valid session, pages redirect to `/login` and API routes return `401` (`proxy.ts`).
- **Two-factor (TOTP):** optional authenticator-app codes, enabled at `/settings/security`. The TOTP secret is encrypted at rest (AES-256-GCM).
- **Login rate limiting:** at most 10 failed attempts per IP per 15 minutes (`lib/rate-limit.ts`).
- **Server-only secrets:** integration keys (Garmin, Hevy, Anthropic, USDA, Plaid), the Supabase service role key and the cron secret exist only in server-side environment variables, never in client code or `NEXT_PUBLIC_*` variables.
- **Database:** every table has row-level security enabled with no policies, so the public (anon) key can't read or write any row. All reads and writes happen on the server with the service role. The browser never queries the database directly.
- **Cron routes:** only the four sync crons (`/api/sync/garmin`, `hevy`, `oura`, `plaid`) are exempt from the login check, by exact path. They require a `Bearer` `CRON_SECRET` and refuse every request in production if it isn't set (`lib/cron-auth.ts`). Every other route, including `/api/sync/client`, needs a session.
- **Hevy webhook:** `/api/hevy/webhook` requires `HEVY_WEBHOOK_SECRET` in the `Authorization` header.
- **Muse (AI assistant) API:** `/api/muse/*` requires a separate `Bearer` token (`MUSE_API_TOKEN`) and refuses every request in production if it isn't set. It can read health data and make a small set of writes: log or delete runs, log or delete run fuel, and log injuries. Replacing the running plan is refused while a training plan is active. The OpenAPI spec and setup brief are public; everything else needs the token.
- **Constant-time checks:** session, cron, webhook and Muse secrets are all compared in constant time.
- **OAuth:** the (retired) Oura connection flow uses a random `state` value in an HttpOnly cookie to prevent CSRF.

## Encryption

- **In transit:** HTTPS (TLS 1.2+) through Vercel, and HTTPS for every call to a provider.
- **At rest, tokens:** Oura and Plaid OAuth tokens and the TOTP secret are encrypted with AES-256-GCM before they're stored (`TOKEN_ENCRYPTION_KEY`). Garmin and Hevy use API keys held in environment variables, not in the database.
- **At rest, data:** health data is stored in Supabase Postgres with provider-level disk encryption.
- **Browser storage:** the Coach and Finances screens keep a local copy in `localStorage` and sync it to Supabase through `/api/sync/client` (behind the login). A few display preferences, like the Training calendar view, are stored locally only.

## Authentication limitations

- Sessions are stateless signed tokens. Logging out clears the cookie; revoking a stolen session means rotating `AUTH_SECRET` or `KOVA_PASSWORD`.
- Two-factor can be turned off from `/settings/security` with the password and a current code. Keep the manual TOTP key somewhere safe before turning it on.

## Infrastructure accounts

Multi-factor authentication is kept on every account that holds production secrets: GitHub, Vercel, Supabase, and the developer portals for Garmin, Hevy, Anthropic and Plaid.

## Vulnerability management

- **Dependabot** opens weekly pull requests for npm dependency updates (`.github/dependabot.yml`).
- **CI audit:** `npm audit --audit-level=high` runs on every push to `main` and on pull requests (`.github/workflows/audit.yml`).
- **History:** in November 2026 the login check exempted every `/api/sync/*` path on the assumption they were all crons, which left `/api/sync/client` reachable without a session. It was fixed by exempting exact cron paths only (commit `67060e3`).

## Data retention and deletion

- **Retention:** data is kept indefinitely for personal analysis unless deleted by hand. There is no automatic purge.
- **Deletion:** disconnect an integration (removes stored tokens), delete rows in Supabase, clear the browser's `localStorage`, or delete the Supabase project or Vercel deployment.

See the [privacy policy](https://kova-os.vercel.app/privacy) for a user-facing summary.

## Incident response

For a one-person app: rotate the affected secrets immediately, revoke third-party tokens, review Vercel and Supabase access logs, and redeploy. Report suspected vulnerabilities through the security contact above.

## Known gaps

- **Single-user by design:** no table has a user id, and authorization depends entirely on the login check in `proxy.ts`, because the server's service role bypasses row-level security. Opening Kova to other people would need per-user accounts, a `user_id` on every table, and per-user row-level security policies.
- **The Muse token is all-or-nothing:** one token covers every Muse route, with no per-route permissions and no log of what it wrote.
- **No automated test suite** guarding the auth paths.
- **No explicit consent screen** before third-party connection flows.
