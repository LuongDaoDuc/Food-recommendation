# Food Recommendation Backend

## Current status

The active Backend is a NestJS/TypeScript modular monolith. This checkpoint
implements application initialization, environment validation, API versioning,
global validation and exception handling, configurable logging, health,
Swagger/OpenAPI, PostgreSQL connectivity through Prisma ORM, and the initial
registration, email-verification, and login flows. The Auth schema was applied
to the configured PostgreSQL database in M3.7.

The NestJS stack supersedes the earlier M2 FastAPI stack by explicit user
approval. No FastAPI files are present in the current `Backend/` tree. Earlier
in this work they were observed, but they are not restored or deleted by this
implementation; Git metadata is unavailable in this workspace, so their
removal or movement cannot be attributed.

## Structure

```text
Backend/
├── src/
│   ├── app.module.ts
│   ├── app.setup.ts
│   ├── main.ts
│   ├── common/filters/
│   ├── auth/
│   ├── config/
│   ├── health/
│   └── prisma/
├── prisma/
│   ├── migrations/
│   ├── review-drafts/
│   ├── schema.prisma
├── test/
├── package.json
├── package-lock.json
├── tsconfig.json
├── nest-cli.json
├── .env.example
└── README.md
```

Later domain modules can be added under `src/` without coupling the Backend to
the existing Python CLI or ML package.

## Requirements and installation

- Node.js LTS 24 or newer. The current machine has Node.js 26.13.1 LTS and npm
  11.20.0 installed under `C:\Program Files\nodejs`.
- Dependencies are local to this Backend package; no global packages are
  required.

From PowerShell:

```powershell
Set-Location Backend
npm ci
```

If `npm` is not on `PATH`, add the Node.js installation directory to the
current terminal's `PATH` or invoke `C:\Program Files\nodejs\npm.cmd` directly.
If PowerShell blocks `npm.ps1` under its execution policy, use `npm.cmd`.

## Configuration

The application reads process environment variables. In local development, it
also loads the repository-root `.env` shared with the existing CLI; test and
production environments ignore dotenv files. The path is resolved from the
Backend module location, so it does not depend on the current working
directory.

| Variable | Default | Description |
|---|---|---|
| `NODE_ENV` | `development` | `development`, `test`, or `production`. |
| `APP_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error`. |
| `APP_VERSION` | `0.1.0` | Application and OpenAPI version. |
| `PORT` | `3000` | HTTP port from 1 through 65535. |
| `DATABASE_URL` | unset | PostgreSQL connection URL used by Prisma. |
| `JWT_SECRET` | unset | HS256 signing key; at least 32 bytes, required in production. |

`.env.example` contains placeholders only. Keep the repository-root `.env` out
of source control. Environment variables already present in the process take
precedence over the local file. Configuration is validated during startup;
invalid values stop startup without printing environment contents.

For a local PowerShell session:

```powershell
$env:NODE_ENV = "development"
$env:APP_LOG_LEVEL = "info"
$env:APP_VERSION = "0.1.0"
$env:PORT = "3000"
$env:DATABASE_URL = "postgresql://your_username:your_password@localhost:5432/your_database?schema=auth"
$env:JWT_SECRET = "<unique cryptographically random value of at least 32 bytes>"
```

The URL must use the `postgresql://` or `postgres://` scheme. Encode special
characters in usernames or passwords as URL components. A missing
`DATABASE_URL` does not prevent application liveness; PostgreSQL readiness
returns HTTP 503 until a valid connection is available. The example URL uses
placeholders; supply real credentials through the repository-root `.env` or
the deployment environment. Keep `JWT_SECRET` in a secret manager or the
runtime environment; do not commit a real key. In development and test, login
returns HTTP 503 if the key is missing. A configured key shorter than 32 bytes
fails configuration validation, and production requires the key at startup.

## Database readiness

- Application liveness: <http://localhost:3000/api/v1/health>
- PostgreSQL readiness: <http://localhost:3000/api/v1/health/ready>

The readiness endpoint runs only `SELECT 1`. It responds with HTTP 200 and
`{"status":"ready","database":"ready"}` when PostgreSQL is reachable, or HTTP
503 and `{"status":"not_ready","database":"not_ready"}` otherwise. The
liveness endpoint remains independent from database availability.

## Prisma

Prisma ORM and Prisma Client are installed locally in this package. The Auth
models are defined in the `auth` PostgreSQL schema in `prisma/schema.prisma`.
The reviewed Auth migration is recorded in `prisma/migrations/` and was applied
to the configured PostgreSQL database in M3.7. Use Prisma Migrate for other
environments; do not use `db push` as a substitute.

```powershell
npm run prisma:generate
npm run build
```

Regenerate Prisma Client after changing `prisma/schema.prisma`. Auth requests
require the Auth tables to be present in the configured PostgreSQL database.

## Registration and email verification

- `POST /api/v1/auth/register` accepts an email and a password of 8–128 characters with at least one digit and one special character (`src/auth/password-policy.ts`; also used for reset and change, never for login).
  The email is normalized and the password is hashed with Argon2id. Once the
  outbox is configured, existing and eligible addresses receive the same
  generic accepted response.
- `POST /api/v1/auth/verify-email` accepts the one-time verification token.
  Tokens are generated with CSPRNG, stored as SHA-256 digests, and expire after
  24 hours. Successful verification consumes the token and marks the account
  verified in one transaction.
- `POST /api/v1/auth/login` accepts a normalized email and password. Login
  verifies Argon2id, rejects unverified, disabled, or currently locked accounts
  with a generic unauthorized response, and creates a database session only
  after authentication succeeds. Access tokens are HS256 JWTs with a 15-minute
  lifetime. The opaque refresh token is returned once; only its SHA-256 digest
  is stored in the session, which expires within seven days.
- Public registration cannot set a role; new accounts use `user`.

By default (`EMAIL_DELIVERY=disabled`) registration and forgot-password fail
closed with HTTP 503 and do not create an account or claim that an email was
sent. No token is ever returned in an HTTP response.

### Real e-mail: `EMAIL_DELIVERY=smtp`

Set `EMAIL_DELIVERY=smtp`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`,
`SMTP_PASSWORD`, `EMAIL_FROM`, `EMAIL_OUTBOX_KEY` and (in production)
`APP_PUBLIC_URL`; see `.env.example`. Any SMTP provider works (Gmail with an
App Password, Brevo, Mailgun, SES SMTP, a local relay).

- The message is written to `auth.email_outbox` in the same transaction as
  the token (status `pending`). Recipient and raw token are sealed with
  AES-256-GCM under a per-row data key, which is wrapped with
  `EMAIL_OUTBOX_KEY`; the row id and type are authenticated data.
- `EmailOutboxWorker` polls every `EMAIL_WORKER_INTERVAL_MS`, claims due rows
  with a lease (`FOR UPDATE SKIP LOCKED`, safe with several processes) and
  sends a Vietnamese text+HTML e-mail whose link opens
  `APP_PUBLIC_URL/verify-email?token=…` or `/reset-password?token=…`.
- Outcomes: `sent`; `retry_wait` with backoff 30 s → 10 min (connection, 4xx);
  `dead_letter` on SMTP 5xx, undecryptable payload or the 5th failure;
  `expired` when the token expired first; `cancelled` when the token was
  revoked (newer resend) or used. Every terminal state purges the ciphertext.
- Logs carry the outbox id and error code only, never the address or token.
- Live run: `npm run build`, then
  `npx ts-node --transpile-only scripts/email-smtp-flow-demo.ts` (starts its
  own local SMTP sink and Backend on :3101).

For local development only, set `EMAIL_DELIVERY=dev-log` (rejected at startup
unless `NODE_ENV=development`). Registration then works and the server log
prints a `[DEV ONLY - not an e-mail]` line with the verification token:

```text
WARN [DevEmail] [DEV ONLY - not an e-mail] Verification for you@example.com:
POST /api/v1/auth/verify-email {"token":"..."} (expires ...)
```

Send that token to `POST /api/v1/auth/verify-email` (e.g. in Swagger), then
log in. The token is never stored: the outbox row is recorded as sent with
its payload purged, and the database keeps only the SHA-256 digest.

`POST /api/v1/auth/resend-verification {"email": ...}` issues a new link for
an active, unverified account (at most one per 60 s per account; earlier
unused tokens are revoked). It always answers 202 with the same message.

## Sessions

- Login returns a 15-minute access JWT (claims `sub`, `sid` = session ID,
  `av` = `users.auth_version`) and a refresh token `<sessionId>.<secret>`.
  Only the SHA-256 of the current refresh token is stored (`auth.sessions`).
- `POST /auth/refresh {refreshToken}` rotates: it returns new tokens and the
  old refresh token stops working. Presenting an already-rotated token
  revokes the whole session (`revoke_reason = refresh_reuse`). Clients must
  run one refresh at a time. Sessions end 7 days after login (no sliding).
- `POST /auth/logout {refreshToken}` revokes the session (always 204).
- Web client (B5): login/refresh also set the HttpOnly cookie `frs_refresh`
  (`Path=/api/v1/auth`, `SameSite=Strict`, `Secure` per `AUTH_COOKIE_SECURE`,
  default on in production). With the header `X-Auth-Transport: cookie` the
  JSON body has no `refreshToken`, and refresh/logout read the cookie (no
  body). Without that header the cookie is ignored (CSRF guard) and the JSON
  flow above is unchanged. CORS uses `credentials: true` for `WEB_ORIGINS`.
- `GET /auth/me` returns id, email, role and verification state.
- Every protected request checks the session and account in PostgreSQL:
  logout, revocation, a disabled account or a bumped `auth_version` end
  access immediately (not only when the access token expires).
- 5 consecutive wrong passwords lock the account for 15 minutes (the
  response stays the generic 401). Login, logout, refresh replays and locks
  are written to `auth.audit_events`.
- Per-IP limits per minute: login 10, register 5, resend 5, verify 20,
  refresh 30, logout 30 (HTTP 429 with `Retry-After`). The counter is in
  memory, i.e. per Backend process.

## Roles and access

Every route declares `@Access('public' | 'guest' | 'user' | 'admin')`
(`src/auth/access.ts`); the global `AccessGuard` enforces it and denies
routes without a declaration. Callers:

| Caller | Credential | Can use |
|---|---|---|
| anonymous | none | `public` routes (calculator, catalogue, register/login, `POST /guest/sessions`) |
| guest | `X-Guest-Token` (7-day trial, `app.guest_sessions`) | public + guest recommendations and own meal plans |
| user | `Authorization: Bearer` | public + profile, health profile, ratings, own meal plans, recommendations |
| admin | Bearer, role `admin` | everything a user can + `/admin` |

Errors: 401 (no/invalid credential), 403 `guest_expired` (trial ended),
403 `account_required` (guest on an account route), 403 `forbidden`.

Guest trial: `POST /guest/sessions` (max 5 per hour per IP) returns a
`guestToken` once (only its SHA-256 is stored) valid for 7 days.
`POST /meal-plans` from a guest takes `health` (body metrics, not stored)
and `preferences` (kept on the session for meal swaps) in the body.
`GET /guest/session` shows the remaining time; `DELETE /guest/session` ends
the trial and deletes its plans. After 7 days guest routes return
`403 guest_expired`; the data is kept (what happens next is undecided).
Migration: `prisma/migrations/20261127090000_guest_sessions`.

## Admin API (`/api/v1/admin`, role `admin` only)

Declared with `@Access('admin')`; the role is read from the database on
every request. A User gets 403.

| Endpoint | Purpose |
|---|---|
| `GET /admin/stats` | Aggregate counts only |
| `GET /admin/users?q=&role=&status=&page=&limit=` | Accounts: id, email, role, active, verified, lock, active sessions, dates — no profile or health data |
| `GET /admin/users/:id` | One account |
| `PATCH /admin/users/:id/status {isActive, reason}` | Disable (bumps `auth_version`, revokes all sessions) / enable |
| `PATCH /admin/users/:id/role {role, reason}` | Change role (bump + revoke: the user signs in again) |
| `POST /admin/users/:id/unlock {reason}` | Clear a wrong-password lock |
| `POST /admin/users/:id/revoke-sessions {reason}` | Sign out everywhere |
| `GET /admin/audit-events?userId=&type=&limit=` | Audit log |

Every change needs a reason (3–200 characters) and writes an `admin.*` audit
event. Admins cannot disable or demote themselves; the last active admin
cannot be disabled or demoted (Serializable transaction, 409 on conflict).
Create the first admin with `scripts/create-user.ts --role admin`.

## Web clients (CORS) and error format

`WEB_ORIGINS` is a comma-separated allow-list of browser origins, e.g.
`WEB_ORIGINS=http://localhost:5173,https://app.example.com` (no `*`, path or
trailing slash). When it is unset and `NODE_ENV=development`, the Vite dev
server origins `http://localhost:5173` and `http://127.0.0.1:5173` are allowed.

Errors use `{ statusCode, error: { code, message, details? }, timestamp }`.
4xx responses carry the reason (`message`); validation errors use
`code: "validation_failed"` and `details: [{ field, messages }]` (field names
and rules only, never submitted values). 5xx responses stay generic.

## Operator accounts (Admin bootstrap)

There is no public admin registration. Create an active, already-verified
account directly in PostgreSQL (password typed at a hidden prompt, no
default; an existing e-mail is never modified; an `audit_events` row is
written):

```powershell
npx ts-node --transpile-only scripts/create-user.ts --email admin@example.com --role admin
```

`--role user` creates a test User the same way.

## Run

From `Backend/`:

```powershell
npm run start:dev
```

- Health: <http://localhost:3000/api/v1/health>
- Swagger UI: <http://localhost:3000/docs>
- OpenAPI JSON: <http://localhost:3000/docs-json>

Health reports application process state only; it does not claim PostgreSQL
readiness.

## Tests and build

```powershell
npm test
npm run test:e2e
npm run build
```

Tests use Jest and Supertest. They do not connect to PostgreSQL or invoke the
ML/CLI code.

## Menu recommendation domain (M4)

The Backend now covers the menu-recommendation features. Recipes and trained
models stay in the Python ML service (`ML/src/service/server.py`); the Backend
owns users, preferences, ratings and meal plans in the PostgreSQL `app`
schema (migration `prisma/migrations/20261125100000_menu_domain`).

```text
Client ──JWT──> NestJS Backend ──HTTP/JSON──> ML service (TF-IDF, SVD, ranking)
                     │
                     └── PostgreSQL: auth.* (accounts) + app.* (profiles, ratings, plans)
```

| Endpoint | Auth | Purpose |
|---|---|---|
| `POST /api/v1/nutrition/calculate` | public | BMI, body fat, BMR, TDEE, calorie target, macros |
| `GET/PUT /api/v1/me/profile` | bearer | Dietary flags, cuisines, favourite/excluded ingredients, max cook time |
| `GET/PUT /api/v1/me/health-profile` | bearer | Stored body metrics and calorie target |
| `GET /api/v1/recipes?q=` · `GET /api/v1/recipes/:id` · `GET /api/v1/recipes/:id/similar` | public | Catalogue search, detail, TF-IDF similar recipes |
| `PUT/DELETE /api/v1/recipes/:id/rating` · `GET /api/v1/me/ratings` | bearer | 1–5 feedback (used for personalization and SVD retraining) |
| `GET /api/v1/recommendations` | bearer | Hybrid (SVD + TF-IDF) when the user liked recipes, otherwise cold-start profile ranking |
| `POST /api/v1/recommendations/guest` | public | Stateless cold-start recommendations |
| `POST/GET /api/v1/meal-plans` · `GET/DELETE /api/v1/meal-plans/:id` | bearer | Calorie-balanced 1–7 day plans, 3–6 meals/day |
| `POST /api/v1/meal-plans/:id/items/:itemId/replace` | bearer | Swap one meal, keeping the day on target |

Bearer endpoints require `Authorization: Bearer <accessToken>` from login.

Meal-plan algorithm (`src/meal-plans/meal-planner.ts`, report chapters
25–27): the daily target is split into slot targets (3 meals: 25/40/35 %);
the ML service returns 200 candidates per slot (meal-role categories, diet,
excluded ingredients, cooking time) ranked by calorie fit, macro-split fit
(`targetMacroShares`), preferences and popularity; a greedy pass picks unused
recipes, then a local search minimizes the day penalty (calories outside
±10 % + protein/fat/carbohydrate ranges, saturated fat and sodium limits).
Swapping one meal (`…/replace`) minimizes the same day penalty when the plan
has nutrition targets (chapter 34). Recipes are never repeated within a plan.
`startDate` defaults to today in `timeZone` (request) or `APP_TIME_ZONE`
(default `Asia/Ho_Chi_Minh`).

Run the ML service before using recipe, recommendation or meal-plan endpoints
(it loads the data cache in ~35 s; `/health` reports `loading` until ready):

```powershell
# repository root
venv\Scripts\python.exe ML\src\service\server.py
```

Apply the new migration with `npx prisma migrate deploy` (it creates only the
`app` schema and tables; Auth tables are not modified).

| Variable | Default | Description |
|---|---|---|
| `ML_SERVICE_URL` | `http://127.0.0.1:8001` | Base URL of the ML service. |
| `ML_SERVICE_TIMEOUT_MS` | `15000` | Per-request timeout (100–120000). |
| `ML_SERVICE_TOKEN` | unset | Optional shared secret sent as `X-Service-Token`; set the same value for the ML service. |

## Not included yet

- A session list, OAuth and MFA.
- Admin view of the e-mail outbox (dead letters are visible only in the DB/log).
- Step-up re-authentication for admin actions.
- Scheduled model retraining from new ratings.
