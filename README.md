# F&B

Last updated: 4 December 2026. Checked against the code on branch dev-v1-1.1.

F&B runs hospital food and beverage operations: master data for locations, stores, kitchens
and restaurants; stock from ERP goods receipts through stores, kitchens and counters; point of
sale at counter tills with UPI and card payments; self-service kiosks; QR ordering from a
table, a bed or a pickup point; order boards on TVs; room deliveries by stewards; shift
reconciliation with Supervisor approval; reports; and revenue posting to the ERP.

The product was called AAHAR until November 2026. Code identifiers keep that name: the
`@aahar/*` packages, the `aahar` database, environment variables, and the `/fandb` routing
prefix.

## What is in the repository

| Part                 | Path                                                                 | What it is                                                                               |
| -------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Portal               | `frontend/apps/admin-portal`                                         | Next.js 16 app: staff screens, till, kiosk, TV board, guest QR pages                     |
| auth-service         | `backend/services/auth-service`                                      | Sign-in codes by email or SMS, tokens, sign-out (port 4001)                              |
| user-service         | `backend/services/user-service`                                      | Users, roles, permissions, own access and preferences (port 4002)                        |
| organization-service | `backend/services/organization-service`                              | Masters, catalogue, stock, POS, orders, payments, ERP, reports, live updates (port 4003) |
| Backend packages     | `backend/packages/{auth,config,logging}`                             | Guards, RBAC, Redis store, change feed, env schema, JSON logging                         |
| Frontend packages    | `frontend/packages/{api-client,types,ui}`                            | Typed API client, shared types, UI primitives                                            |
| Steward app          | `frontend/mobile/steward-app`                                        | Expo (React Native) phone app for deliveries; its own npm project                        |
| Database             | `prisma/`                                                            | One Prisma schema, migrations, idempotent seed                                           |
| Deployment           | `backend/Dockerfile`, `frontend/Dockerfile`, `Jenkinsfile`, `infra/` | Images, pipeline, Helm chart, manifests, runbook                                         |
| Scripts              | `scripts/`                                                           | Pre-dev step, smoke test, image build helper, pre-deploy SQL check, load tests           |

## Technology

Node.js 24 (22.12 or newer), pnpm 10 workspaces, Turborepo 2, TypeScript 6. NestJS 12 with
Passport JWT, Prisma 7 on PostgreSQL 16, Redis 7 (optional). Next.js 16 with React 19,
TanStack Query 5, Tailwind CSS 4. Expo SDK 58 for the phone app. Vitest, React Testing
Library and Playwright for tests. Docker, Helm and Jenkins for delivery.

```text
Browser ── /fandb ──────────────> portal (Next.js, :3000)
        ── /fandb/api/v1/auth ──> auth-service (:4001)
        ── /fandb/api/v1/users|roles|permissions ──> user-service (:4002)
        ── /fandb/api/v1/* ─────> organization-service (:4003)
                                   │
                    PostgreSQL + Redis; SMS, mail, Razorpay, PayU, Pine Labs, ERP
```

Locally each service is called on its own port without the prefix.

## Prerequisites

- Node.js 24 (22.12 at least) and Corepack (`corepack enable` gives the pinned pnpm).
- Docker Desktop, for PostgreSQL and Redis.
- Git, and [gitleaks](https://github.com/gitleaks/gitleaks) on the PATH: the pre-commit hook
  refuses to commit without it.

## Run it locally

1. Install:

   ```bash
   pnpm install
   ```

2. Create the environment files:

   ```bash
   cp .env.example .env
   cp frontend/apps/admin-portal/.env.example frontend/apps/admin-portal/.env
   ```

   In `.env`, replace both JWT secrets (`openssl rand -base64 48`, two different values): the
   services refuse the example placeholders. Keep `NODE_ENV=development` and
   `ALLOW_DEV_OTP=true` so the code `000000` signs in without SMS or mail. Leave the SMS, mail,
   payment and ERP settings empty unless you are testing them: filled in, they send real texts
   and emails and call real gateways.

3. Start PostgreSQL and Redis:

   ```bash
   docker compose --env-file .env -f infra/docker/docker-compose.yml up -d postgres redis
   ```

   Postgres is published on `POSTGRES_PORT` (compose uses 5433 when it is unset); make
   `DATABASE_URL` use the same port.

4. Prepare the database:

   ```bash
   pnpm db:generate
   pnpm db:deploy
   pnpm db:seed
   ```

5. Start everything:

   ```bash
   pnpm dev
   ```

   This runs the portal, the three services (`nest start --watch`) and one TypeScript watcher
   for the shared packages. `scripts/predev.mjs` runs first and applies missing migrations or
   regenerates the Prisma client only when needed. Run one `pnpm dev` at a time: a second copy
   fights over the ports.

6. Open <http://localhost:3000/fandb> and sign in as the seeded Super Admin (email and mobile
   are in `prisma/seed.ts`) with the code `000000`.

| What    | URL                                                                               |
| ------- | --------------------------------------------------------------------------------- |
| Portal  | <http://localhost:3000/fandb>                                                     |
| Health  | `http://localhost:4001/api/v1/health` (and 4002, 4003): database and Redis status |
| Swagger | `http://localhost:4001/api/docs` (and 4002, 4003); off in production              |

Without Redis the services keep sign-in codes and refresh tokens in memory, so every service
restart (each backend save under `--watch`) signs everyone out. Check `checks.redis` in the
health response if you are signed out unexpectedly.

## Everyday commands

```bash
pnpm dev                 # whole stack with watch
pnpm build               # build every workspace (turbo)
pnpm typecheck
pnpm lint
pnpm test                # unit and screen tests; integration suites skip without DATABASE_URL_TEST
pnpm test:ui             # Playwright against the running local stack
pnpm format              # Prettier
pnpm db:migrate --name <change>   # create a migration while changing prisma/schema.prisma
pnpm db:deploy           # apply committed migrations
pnpm db:seed             # re-run the idempotent seed
pnpm db:studio
pnpm --filter @aahar/organization-service test   # one workspace
```

Do not run `nest build` in a service while `pnpm dev` is running: both write the same `dist/`.

## Tests

Write the failing test first, then the code.

| Kind                | Where                                                                         | How to run                                                                                                                                          |
| ------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend unit        | `*.spec.ts` next to the code                                                  | `pnpm --filter @aahar/<service> test`                                                                                                               |
| Backend integration | `*.int.spec.ts` (HTTP against a real database)                                | set `DATABASE_URL_TEST` to a migrated, seeded **test** database (for example `aahar_test`, never the dev one), plus `REDIS_URL` for the Redis tests |
| Portal logic        | `lib/**/*.test.ts`                                                            | `pnpm --filter @aahar/admin-portal test`                                                                                                            |
| Portal screens      | `components/**/*.test.tsx` (React Testing Library, jsdom; helpers in `test/`) | same                                                                                                                                                |
| Browser flows       | `frontend/apps/admin-portal/e2e/*.spec.ts`                                    | `E2E_MOBILE=<a local test Super Admin's mobile> pnpm test:ui`                                                                                       |
| Steward app         | `frontend/mobile/steward-app/lib/*.test.ts`                                   | `npm test` in that folder                                                                                                                           |

- Integration suites create their own records and never clean up, and they refuse calls to
  anything but localhost so no real SMS or payment goes out.
- Playwright uses one worker and the development code. Run one Playwright run at a time: a user
  can be signed in on one browser only, and code checks are limited to 10 a minute.
- Before a portal release also run `pnpm build` in `frontend/apps/admin-portal`; the image
  build catches things the tests miss.

Pull requests run install, `pnpm audit`, lint, typecheck, migrate, seed, test and build in
GitHub Actions (`.github/workflows/ci.yml`) with Postgres and Redis.

## Steward phone app

```bash
cd frontend/mobile/steward-app
npm install
npm start          # scan the QR code with Expo Go on the same Wi-Fi
npm run phone      # or over USB (adb reverse), see the app's README
```

It talks to the local services on ports 4001 and 4003. See
`frontend/mobile/steward-app/README.md`.

## Order board on a TV

Restaurants → Activity → Copy link gives `https://<host>/fandb/board/<restaurantId>?token=<board token>`.
No sign-in is needed; "New link" revokes old links. Add `&theme=dark` or `&sound=1` (chime when
an order is ready). Run it full screen in Chrome or Edge kiosk mode
(`--kiosk --autoplay-policy=no-user-gesture-required`) and turn off sleep. It refreshes every
3 s and recovers on its own after a network drop.

## Conventions

- Commits follow Conventional Commits (`feat:`, `fix:`, `docs:`...), checked by commitlint.
- Branch names have no `/` (the deploy pipeline puts the branch in a Docker tag).
- Releases are annotated `vX.Y.Z` tags.
- Text on screen says "F&B", uses sentence case and never shows raw codes.
- Protect every new endpoint with the existing JWT and permission guards and add new
  permissions to the seed; hiding a button is not authorization.
- A write area that changes often (bills, orders) goes into `busyAreas` in
  `lib/live-changes.ts`, or every open screen reloads everything on each save.

## Documentation

- [docs/TRD.md](docs/TRD.md): technical design as built.
- [docs/DEPLOYMENT_ARCHITECTURE.md](docs/DEPLOYMENT_ARCHITECTURE.md): what runs where.
- [docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md): build, release, migrations, rollback,
  environment variables.
- [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md): what is done and what is open.
- `infra/RELEASE_RUNBOOK.md`, `infra/helm/fandb/README.md`, `infra/aws/README.md`: runbooks
  next to the infrastructure they describe.

The other files in `docs/` (BRD, PRD, FSD and the like) are older planning documents and do
not describe the system as built.

## Troubleshooting

- **A service exits with "Invalid service environment configuration".** The message names
  the variable. Usually the JWT secrets are still the example placeholders, shorter than 32
  characters or equal to each other.
- **Every integration test is "skipped".** `DATABASE_URL_TEST` is unset, or Postgres is down
  (start Docker Desktop; `pnpm exec prisma migrate status --schema prisma/schema.prisma`
  names the cause).
- **The portal cannot reach an API.** Check the three `NEXT_PUBLIC_*_API_URL` values in
  `frontend/apps/admin-portal/.env` and that `CORS_ORIGINS` (or the development defaults)
  includes the portal's origin.
- **Signed out after a backend change.** Redis was not connected, so sessions lived in memory;
  see the health response.
- **OTP never arrives locally.** Without gateway settings nothing is sent and only `000000`
  works (development only). The code itself is never logged; the `auth_otp_generated` debug
  line shows only the channel and the masked target.
