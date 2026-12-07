# Deploying to Azure

Local development needs none of this: with no Azure variables set the API uses env-var keys, local-disk resumes
and plain-text logs exactly as before.

## Architecture

| Piece | Azure service |
|---|---|
| API (`apps/api`, one container) | Azure Container Apps (external ingress, port 3001) |
| Web (`apps/web`, static SPA) | Azure Static Web Apps |
| Database | Azure Database for PostgreSQL Flexible Server 16 (also hosts the `pgboss` queue schema) |
| Token-encryption keys | Azure Key Vault (`@azure/keyvault-secrets`) |
| Resume PDFs | Azure Blob Storage (private container, 60-second read SAS) |
| Images | Azure Container Registry |
| Telemetry (optional) | Application Insights |
| LLM | Any OpenAI-compatible host (Groq, etc.) via `LLM_BASE_URL` |

**Same-site requirement.** The session cookie is `SameSite=Lax; Secure`. The web app and the API must share a
registrable domain, for example `app.example.com` (Static Web Apps custom domain) and `api.example.com`
(Container Apps custom domain). Default `*.azurestaticapps.net` + `*.azurecontainerapps.io` hostnames are
different sites, so sign-in cookies will not be sent. Set `APP_WEB_URL` and `CORS_ORIGIN` to the web origin.

## Azure setup checklist

1. **Resource group** and region.
2. **PostgreSQL Flexible Server 16**, database `job_assistant`, a dedicated app user; allow the Container Apps
   environment (VNet integration or "allow Azure services") to connect. Require SSL (`?sslmode=require`).
3. **Key Vault** (RBAC mode). Create secrets `token-encryption-key-v1` (and later `-v2`, ...): each value is a
   base64-encoded 32-byte key (`openssl rand -base64 32`). Never delete an old version while rows still use it.
4. **Storage account** with a private container `resumes` (no public access). Enable shared-key access only if you
   use a connection string; with managed identity you do not need it.
5. **Container Registry** (Basic is enough).
6. **Container Apps environment** + a **Container App** `job-assistant-api`:
   - image from ACR (pull via managed identity: assign `AcrPull`), min replicas 1 (the pg-boss workers and the
     15-minute Gmail sweep run inside the API process), target port 3001;
   - **system-assigned managed identity** with roles: `Key Vault Secrets User` on the vault,
     `Storage Blob Data Contributor` and `Storage Blob Delegator` on the storage account;
   - probes: **Liveness** `GET /health/live`, **Readiness** and **Startup** `GET /health` (Postgres check, 503 when
     the database is unreachable or slower than 2 s);
   - secrets/env: see the table below.
7. **Container Apps Job** `job-assistant-migrate` (manual trigger) using the same image, same identity and the same
   `DATABASE_URL`, with command `node_modules/.bin/prisma migrate deploy`. The deploy workflow runs it before each
   new revision. The image never migrates on start, because several replicas would race.
8. **Static Web App** (Free/Standard). Copy its deployment token.
9. **GitHub OIDC**: create an Entra app registration with a federated credential for this repository, and grant it
   `Contributor` on the resource group plus `AcrPush` on the registry. No client secret is created.
10. **Google OAuth** (for Gmail): add `https://<api-host>/auth/google/callback` as a redirect URI.
11. *(Optional)* Application Insights resource; copy its connection string.

## GitHub configuration (no secrets in the repo)

Secrets: `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_STATIC_WEB_APPS_API_TOKEN`.

Variables: `ACR_NAME`, `AZURE_RESOURCE_GROUP`, `CONTAINER_APP_NAME`, `MIGRATE_JOB_NAME`, `VITE_API_URL`
(public API URL baked into the web bundle). Optional: `AUTO_DEPLOY_MAIN=true` to deploy every green push to `main`.

Workflows: `.github/workflows/ci.yml` (install, build, typecheck, test on every PR and push to `main`, Postgres
service container) and `.github/workflows/deploy-azure.yml` (manual `workflow_dispatch`; runs CI, pushes the image,
runs the migration job, updates the Container App, deploys the SPA).

## Production environment variables (API)

Required: `DATABASE_URL`, `API_PORT=3001`, `JWT_SECRET` (>= 32 chars), `NODE_ENV=production`, `CORS_ORIGIN`,
`APP_WEB_URL`, `API_PUBLIC_URL` (public API origin; used for resume links).

| Variable | Purpose |
|---|---|
| `KEY_VAULT_URI` | Selects Key Vault keys (else `TOKEN_ENCRYPTION_KEY[_Vn]` from env). Keys are fetched once at boot and cached in memory, per `token_key_version`. Rotate by adding `-v<N+1>` and rolling a new revision. |
| `KEY_VAULT_KEY_PREFIX` | Secret name prefix, default `token-encryption-key`. |
| `AZURE_STORAGE_ACCOUNT_URL` | Blob storage via managed identity (preferred; SAS signed with a user-delegation key). |
| `AZURE_STORAGE_CONNECTION_STRING` | Alternative: key-based connection string. Wins if both are set. |
| `AZURE_STORAGE_CONTAINER` | Default `resumes`. |
| `APPLICATIONINSIGHTS_CONNECTION_STRING` | Enables Application Insights; any SDK failure is logged and ignored. |
| `LOG_FORMAT` | `json` (default in production) or `text`. |
| `LLM_ENABLED`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | Hosted open-source LLM. Groq example: `LLM_BASE_URL=https://api.groq.com/openai/v1`, a Groq key, and an open-weight model name. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | Gmail sign-in (optional). |
| `QUEUE_WORKERS_ENABLED`, `QUEUE_SCHEMA` | Background jobs (default on, schema `pgboss`). |
| `SAFE_BROWSING_API_KEY`, `VIRUSTOTAL_API_KEY` | Link reputation. Unset = checker off. Each lookup has a hard 3 s budget; verdicts are cached in `domain_cache` for 6 h. |
| `REGISTRY_API_URL` + `REGISTRY_API_KEY` (+ `REGISTRY_PROVIDER`) | MCA / GST company lookup (Surepass / Signzy style). Set both or neither. Cached 30 days in `domain_cache`. |

Store secrets (`DATABASE_URL`, `JWT_SECRET`, `LLM_API_KEY`, `GOOGLE_CLIENT_SECRET`, verifier keys) as Container Apps
secrets (or Key Vault references), never in the image. `ALLOW_DEV_LOGIN` must stay unset in production (the API refuses to start otherwise).

## Release step and rollback

1. Migrations run first via the Container Apps Job (additive migrations are safe to run while the old revision serves).
2. The new revision starts; Container Apps routes traffic only after the readiness probe passes.
3. Roll back by activating the previous revision (`az containerapp revision activate`) and re-pointing traffic. Do not
   roll back schema changes automatically.

The Prisma schema engine is downloaded on first `migrate deploy` run, so the migration job needs outbound HTTPS to
`binaries.prisma.sh`.

## Verifier notes

* `MALICIOUS_LINK` (HIGH, +45): any of the first 10 unique http(s) links flagged by Google Safe Browsing, or by
  VirusTotal (>= 1 malicious or suspicious engine). If every configured provider fails or times out the checker is
  reported as degraded in the report's `checkerErrors` and no verdict is cached.
* `COMPANY_REGISTRY_VERIFIED` (-10) is ignored when sender/link doubt signals fired and can never lift a
  `FEE_DEMAND` email out of HIGH. `COMPANY_REGISTRY_NOT_FOUND` (+15) fires only when the company is not in your
  verified `companies` (by name or by the sender's registrable domain).
* The registry adapter is a generic HTTP client (`POST REGISTRY_API_URL`, bearer key, `{"company_name": ...}`) with a
  tolerant response parser. Confirm the exact path, auth and payload against your Surepass/Signzy contract before
  enabling it; only `HttpRegistryProvider` in `company-registry.service.ts` needs to change.
