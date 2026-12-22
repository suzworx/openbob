# OpenBob on Google Cloud (Terraform)

This module deploys OpenBob's single container to Google Cloud Run from the repository root
`Dockerfile`. Supabase stays external: the module does not create a Supabase project, database or
edge functions; it passes your Supabase URL and publishable key to the service and references the
`BOB_DATABASE_URL` Secret Manager secret.

**Status:** validated and plan-tested with mocked providers, not applied to a real project.

## What it creates

- **Cloud Run v2 service** (`google_cloud_run_v2_service`) on port `7444`, with:
  - WebSocket support: session affinity on by default and request timeout up to Cloud Run's
    3600-second limit (`timeout_seconds`, default `3600`).
  - Single-instance scaling by default (`min_instances = 1`, `max_instances = 1`). Both are
    configurable, but OpenBob runs reminder, routine and timer ticks inside the web process and
    announces to device sockets held in that process's memory (see
    [Scaling and stateful behaviour](#scaling-and-stateful-behaviour)), so keep one instance unless
    you have addressed that limit.
  - CPU always allocated (`resources.cpu_idle = false`) so those ticks get CPU between requests,
    and validated CPU/memory pairs for that mode (`1` CPU with `512Mi`-`4Gi`, `2` with
    `512Mi`-`8Gi`, `4` with `2Gi`-`16Gi`, `6` with `4Gi`-`24Gi`, `8` with `4Gi`-`32Gi`). `0.5`
    CPU is rejected because less than 1 vCPU requires request-based billing.
  - Destroy protection on by default (`deletion_protection = true`, the provider default). Set
    `deletion_protection = false` when you intend to run `terraform destroy`.
  - Startup and liveness probes on `GET /health` (port `7444`), and `BOB_PRODUCTION=1`.
  - Public invocation optional (`allow_unauthenticated_invocations = true` by default, because
    clients reach the server's own Supabase JWT guard and device-token pairing; set `false` to keep
    the service private).
- **Artifact Registry** Docker repository (`artifact_repository_id`, default `bob`) in `region`.
- **Secret Manager secret containers** for `BOB_DATABASE_URL` and `AI_GATEWAY_API_KEY`. The module
  never accepts secret values as variables: values never enter Terraform state. Cloud Run references
  `latest` of each secret by `secret_key_ref`.
- **Least-privilege runtime service account** (`run_service_account_id`, default `bob-run`):
  `roles/secretmanager.secretAccessor` on each of the two secrets only, and
  `roles/artifactregistry.reader` on the created repository only.
- **State:** local by default; see [State and backend](#state-and-backend) for a GCS backend.
- **Required APIs** enabled through `google_project_service`: `run.googleapis.com`,
  `artifactregistry.googleapis.com`, `secretmanager.googleapis.com`, `iam.googleapis.com`
  (`disable_on_destroy = false`).

The provider and Terraform versions are pinned in `versions.tf`; `.terraform.lock.hcl` commits the
`hashicorp/google` 8.12.0 checksums for `linux_amd64` (CI) and `windows_amd64`.

## Files

| File | Purpose |
| --- | --- |
| `versions.tf` | Terraform `>= 1.9.0`, `hashicorp/google = 8.12.0`, provider config |
| `variables.tf` | Inputs with validation (project, region, image, Supabase, scaling, timeout, CPU/memory) |
| `apis.tf` | Required Google APIs |
| `artifact.tf` | Artifact Registry Docker repository |
| `secrets.tf` | Secret Manager containers (no versions, no values) |
| `iam.tf` | Runtime service account and its scoped IAM bindings |
| `cloud-run.tf` | Cloud Run v2 service and optional public invoker binding |
| `outputs.tf` | Service URL, service account, image repository, secret ids, API list |
| `terraform.tfvars.example` | Example variables with placeholders and no secrets |
| `tests/plan.tftest.hcl` | Mock-provider plan assertions (WebSockets/timeout/scaling/probes/IAM/secrets) |
| `tests/validation.tftest.hcl` | Variable validation and cross-variable failure tests |
| `.tflint.hcl` | TFLint bundled Terraform ruleset |

## Deploy steps

Set these shell variables or replace the placeholders in `terraform.tfvars` (copy from
`terraform.tfvars.example`; `terraform.tfvars` is git-ignored):

```bash
PROJECT_ID=your-project-id
REGION=us-central1
REPO=bob
IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}/bob:latest"
```

1. **Apply the APIs, the image repository and both secret containers first** (Cloud Run needs
   the image and secret versions to exist, and step 3 adds versions to these containers):

   ```bash
   terraform init
   terraform apply \
     -target=google_project_service.required \
     -target=google_artifact_registry_repository.bob \
     -target=google_secret_manager_secret.database_url \
     -target=google_secret_manager_secret.ai_gateway_api_key
   ```

2. **Build and push the root `Dockerfile`** with Cloud Build (or `docker build`/`docker push` after
   `gcloud auth configure-docker "${REGION}-docker.pkg.dev"`):

   ```bash
   gcloud builds submit --project "$PROJECT_ID" --tag "$IMAGE" .
   ```

   Run from the repository root so the root `Dockerfile` and `.dockerignore` are used. This is the
   same multi-stage image described in `Dockerfile`; no Terraform change is needed to rebuild.

3. **Add secret versions outside Terraform.** The module creates empty secret containers
   `<service_name>-database-url` and `<service_name>-ai-gateway-api-key`. Pipe values from your
   secret store or a protected shell variable on stdin; never put them in `terraform.tfvars`, state,
   command-line arguments or git:

   ```bash
   printf '%s' "$BOB_DATABASE_URL" | gcloud secrets versions add bob-database-url --project "$PROJECT_ID" --data-file=-
   printf '%s' "$AI_GATEWAY_API_KEY" | gcloud secrets versions add bob-ai-gateway-api-key --project "$PROJECT_ID" --data-file=-
   ```

   `BOB_DATABASE_URL` is the external Supabase `bob_server` pooler connection string (see
   `docs/deploy.md`); the Supabase URL and publishable key are non-secret variables
   (`supabase_url`, `supabase_publishable_key`). Apply Supabase migrations and deploy its edge
   functions separately as described in `docs/deploy.md`.

4. **Apply the rest:**

   ```bash
   terraform plan -out=bob.tfplan
   terraform apply bob.tfplan
   ```

   This project's checks only ran `fmt`, `init -backend=false`, `validate`, `test` with mocks and
   `tflint`; no `apply` was run here.

5. Read the outputs:

   ```bash
   terraform output service_url       # https://<service>-<hash>-<region>.run.app
   terraform output service_name
   terraform output service_account_email
   terraform output image_repository
   ```

   Point clients and devices at `wss://<service_url host>/v2/cardputer` (the device WebSocket) and
   `https://<service_url host>/api/...` (web chat behind the Supabase JWT guard). `/health` is the
   Cloud Run probe and public health endpoint.

## State and backend

Terraform state is **local by default**: `terraform init` writes `terraform.tfstate` (and backups)
in `infra/terraform/gcp`, which is git-ignored. State holds resource attributes and IAM bindings,
never secret values, but it is still worth protecting and sharing only through a locked backend.

For shared or CI use, put state in a Google Cloud Storage bucket. Create the bucket first (for
example with `gcloud storage buckets create gs://YOUR_STATE_BUCKET --location=us-central1
--uniform-bucket-level-access`), then add a `backend.tf` next to `versions.tf` (do not commit it if
the bucket name is private):

```hcl
terraform {
  backend "gcs" {
    bucket = "YOUR_STATE_BUCKET"
    prefix = "openbob/gcp"
  }
}
```

Run `terraform init -migrate-state` to copy any existing local state into the bucket. The bucket
needs versioning or retention if you want state history; the deploy identity needs object access
on it. `terraform init -backend=false` (used by the local checks and CI) skips the backend.

## Verify locally (no cloud credentials, no apply)

Commands use Terraform 1.17.3 and TFLint 0.66.0; both are run in CI's `terraform` job for changes
under `infra/terraform/gcp`. Keep Terraform's working data and plugin cache outside the repository
if you do not want them in the checkout, for example with `TF_DATA_DIR` and `TF_PLUGIN_CACHE_DIR`.

```bash
cd infra/terraform/gcp
terraform fmt -check -recursive
terraform init -backend=false -input=false
terraform validate
terraform test
tflint --init && tflint --format compact
```

`terraform test` uses `mock_provider "google"` (no credentials, no API calls):
- plan assertions cover the Cloud Run timeout (`3600s`), session affinity, min/max scaling,
  port `7444`, `/health` startup probe, service account, Artifact Registry Docker repo, both
  Secret Manager containers and their scoped IAM roles, public invoker toggle, required APIs and
  `service_url`;
- secret tests assert the secret env vars use `value_source.secret_key_ref` and have no literal
  `value` in state;
- default-scaling tests assert `min_instances = 1`, `max_instances = 1`, `cpu_idle = false`,
  `deletion_protection = true`, `cpu = "1"` and `memory = "512Mi"`;
- validation tests reject bad project/region/service names, non-Artifact-Registry or untagged
  images, non-HTTPS Supabase URLs, empty publishable key, out-of-range scaling/timeout,
  `0.5` CPU (`< 1` vCPU is not allowed with always-allocated CPU), CPU/memory pairs Cloud Run does
  not allow (`1`/`2`/`4`/`6`/`8` CPU with memory outside the ranges above) and
  `max_instances < min_instances`.

## Scaling and stateful behaviour

The module deliberately defaults to one always-running instance (`min_instances = 1`,
`max_instances = 1`). Traced in the server code (`apps/api/src`):

- `outbox-module.ts` ticks reminder delivery every 60 s in the web process. The fanout claims each
  occurrence in Postgres first (so two processes would not notify twice), then announces it through
  `deps.deviceSessions.announce`, which only reaches device WebSockets registered in **that**
  process's `DeviceSessions` (in-memory maps in `voice/device-sessions.ts`).
- `routine-module.ts` ticks due routine runs every 30 s in the web process and hands them to the
  durable `pg-boss` queue; dispatch is claim-safe in Postgres, but notification announcements again
  go through the local `DeviceSessions`.
- `workflows/workflow-timer-ring.ts` starts the timer/alarm scheduler in the web process; firing is
  a conditional `pending -> fired` update (once across processes), but the ring is announced only
  to the account's devices connected to the process that won the claim.

So with `max_instances > 1` a reminder, routine notice or timer may be claimed and fired on an
instance other than the one holding the recipient's device socket, and the device does not ring
(and request-based billing would throttle the ticks between requests). With `min_instances = 0`
Cloud Run can shut the idle instance down, so timers and reminders stop firing until traffic wakes
it. Both defaults keep the process that owns the sockets and timers alive; `cpu_idle = false`
keeps its event loop on CPU between requests. Horizontal scale-out for web-only traffic would
need a cross-instance announcement relay (for example Postgres `LISTEN`/`NOTIFY` or Pub/Sub)
before `max_instances > 1` is safe for devices.

## Limits and notes

- **Not applied to a real project.** Plan tests use mocked Google provider responses; they prove the
  configuration and variable validation, not that a real project has the IAM permissions, enabled
  billing, or a reachable Supabase database.
- **Cloud Run WebSockets:** Cloud Run supports WebSocket upgrades on the same port; requests are
  capped at 3600 seconds and a long-lived socket reconnects after that. Session affinity is
  best-effort. Conversations, messages, timers and reminders persist in external Supabase Postgres,
  but live device sessions and announcement outboxes live in memory in one process; see
  [Scaling and stateful behaviour](#scaling-and-stateful-behaviour). Do not raise
  `max_instances` above `1` unless you accept missed device rings, and keep `min_instances = 1` so
  the timer/reminder ticks run.
- **Destroy:** `deletion_protection = true` matches the provider default, so `terraform destroy`
  fails until you set `deletion_protection = false` and apply that change first. The module leaves
  APIs enabled on destroy (`disable_on_destroy = false`).
- **Supabase external:** the module creates no Supabase resources. `supabase_publishable_key` is
  public by design (it ships to browsers); never use a secret/service-role key there.
- **Secrets:** only containers and `latest` references exist in Terraform. Rotating a secret means
  adding a new Secret Manager version and redeploying (a new Cloud Run revision resolves `latest`).
  Terraform state contains secret ids and IAM bindings, never values.
- **Billing:** Cloud Run, Artifact Registry, Secret Manager and API enablement can incur Google
  Cloud charges; `min_instances = 1` keeps an instance warm and billed. The module leaves APIs
  enabled on destroy (`disable_on_destroy = false`).
- **Image pulls:** the runtime service account gets `roles/artifactregistry.reader` on this
  repository. If you point `image` at a different Artifact Registry repository or project, grant
  that repository's reader role separately.
- **Public invoker:** `allow_unauthenticated_invocations = true` is required for browser/device
  clients to reach Cloud Run without a Google IAM token; OpenBob's own Supabase JWT guard and
  device pairing still protect `/api/*` and `/v2/cardputer`. Set it to `false` to require IAM auth.
