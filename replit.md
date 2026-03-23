# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Each package manages its own dependencies.

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)

## Application

**Bulk Email Verifier** — inspired by the Reacher open-source project. A full-stack web app for bulk email address verification.

### Features
- **Single Email Check**: Real-time email verification with detailed results (syntax, MX records, SMTP, disposable/role detection)
- **Bulk Upload**: Upload .txt/.csv or paste a list of emails, run async verification jobs with progress tracking
- **Job History**: View all past verification jobs with status and ability to view/download results as CSV
- **Email Verification Logic**: DNS MX record lookup + SMTP connection check via Node.js built-ins

## Structure

```text
artifacts-monorepo/
├── artifacts/              # Deployable applications
│   ├── api-server/         # Express API server
│   └── email-verifier/     # React + Vite frontend (previewPath: /)
├── lib/                    # Shared libraries
│   ├── api-spec/           # OpenAPI spec + Orval codegen config
│   ├── api-client-react/   # Generated React Query hooks
│   ├── api-zod/            # Generated Zod schemas from OpenAPI
│   └── db/                 # Drizzle ORM schema + DB connection
├── scripts/                # Utility scripts
├── pnpm-workspace.yaml     # pnpm workspace
├── tsconfig.base.json      # Shared TS options
├── tsconfig.json           # Root TS project references
└── package.json            # Root package with hoisted devDeps
```

## TypeScript & Composite Projects

Every package extends `tsconfig.base.json` which sets `composite: true`. The root `tsconfig.json` lists all packages as project references. This means:

- **Always typecheck from the root** — run `pnpm run typecheck`
- **`emitDeclarationOnly`** — we only emit `.d.ts` files during typecheck
- **Project references** — when package A depends on package B, A's `tsconfig.json` must list B in its `references` array

## Root Scripts

- `pnpm run build` — runs `typecheck` first, then recursively runs `build` in all packages that define it
- `pnpm run typecheck` — runs `tsc --build --emitDeclarationOnly` using project references

## Packages

### `artifacts/email-verifier` (`@workspace/email-verifier`)

React + Vite frontend at previewPath `/`. Pages: Single Check, Bulk Verify, Job History, Job Detail.

### `artifacts/api-server` (`@workspace/api-server`)

Express 5 API server. Routes:
- `GET /api/healthz` — health check
- `POST /api/v1/check-email` — single email check
- `GET /api/v1/bulk` — list all bulk jobs
- `POST /api/v1/bulk` — create new bulk job (processes async with 5-way concurrency)
- `GET /api/v1/bulk/:jobId` — get job status
- `DELETE /api/v1/bulk/:jobId` — delete job + results
- `GET /api/v1/bulk/:jobId/results` — get verification results

Email verification uses Node.js built-in `dns` and `net` modules for MX lookups and SMTP checks.

### `lib/db` (`@workspace/db`)

Database layer. Tables: `bulk_jobs`, `email_results`.

### `lib/api-spec` (`@workspace/api-spec`)

OpenAPI spec + Orval codegen. Run: `pnpm --filter @workspace/api-spec run codegen`

### `lib/api-zod` / `lib/api-client-react`

Generated Zod schemas and React Query hooks from OpenAPI spec.
