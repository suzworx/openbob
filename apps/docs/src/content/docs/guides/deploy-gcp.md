---
title: Deploy to Google Cloud Run with Terraform
description: "Use the optional Terraform module to run the OpenBob container on Cloud Run with Artifact Registry and Secret Manager."
---

The repository's optional Terraform module in `infra/terraform/gcp` deploys the root `Dockerfile`
container to Google Cloud Run (v2). It is opt-in infrastructure: nothing runs it by default, and
Supabase stays external.

## What it creates

- A **Cloud Run v2 service** on port `7444` with WebSocket support (session affinity on, request
  timeout up to 3600 s), default single-instance scaling (`min_instances = 1`, `max_instances = 1`),
  CPU always allocated (`cpu_idle = false`) with validated CPU/memory pairs, `/health` startup and
  liveness probes, `BOB_PRODUCTION=1`, destroy protection on by default
  (`deletion_protection = true`), and public invocation on by default (OpenBob's own Supabase JWT
  guard and device pairing still protect `/api/*` and `/v2/cardputer`).
- An **Artifact Registry** Docker repository for images built from the root `Dockerfile`.
- **Secret Manager containers** for `BOB_DATABASE_URL` and `AI_GATEWAY_API_KEY` and a least-privilege
  runtime service account with `secretmanager.secretAccessor` on those secrets and
  `artifactregistry.reader` on the repository.
- The required Google APIs (`run`, `artifactregistry`, `secretmanager`, `iam`).

Secret **values** never enter Terraform: the module creates secret containers only, and Cloud Run
references their `latest` versions. Add versions with `gcloud secrets versions add` on stdin before
deploying.

## Turn it on

Follow `infra/terraform/gcp/README.md` in the repository:

1. Copy `terraform.tfvars.example` to `terraform.tfvars` and set `project_id`, `region`, `image`,
   `supabase_url`, `supabase_publishable_key` (public key) and scaling values. No secrets go in
   the tfvars file.
2. `terraform init`, then apply the first targets — the required APIs, the Artifact Registry
   repository and both Secret Manager secret containers:
   `terraform apply -target=google_project_service.required -target=google_artifact_registry_repository.bob -target=google_secret_manager_secret.database_url -target=google_secret_manager_secret.ai_gateway_api_key`.
   Build and push the root `Dockerfile` (`gcloud builds submit --tag <image> .`), add the two
   secret versions, then `terraform plan` and `terraform apply`.
3. Point clients and devices at `wss://<service_url host>/v2/cardputer` and
   `https://<service_url host>/api/...`; `/health` is the probe and public health check.

## Check it works

- Local checks (no cloud credentials, never applies): from `infra/terraform/gcp`, run
  `terraform fmt -check -recursive`, `terraform init -backend=false`, `terraform validate`,
  `terraform test` and `tflint`. They also run in the CI `terraform` job for changes under
  `infra/terraform/gcp`.
- `terraform test` uses mocked Google providers: plan assertions cover WebSockets affinity/timeout,
  single-instance defaults, always-allocated CPU (`cpu_idle = false`), destroy protection, probes,
  IAM roles, Secret Manager references and outputs; validation tests cover bad inputs and
  disallowed CPU/memory pairs. After a real deploy, `terraform output service_url` and
  `curl <service_url>/health` confirm the service answers.

## Limits

- **Validated and plan-tested with mocks, not applied to a real project**: the tests use mocked
  Google provider responses and no cloud credentials; your project still needs billing and the IAM
  permissions to enable APIs/create resources, and a reachable external Supabase database.
- Supabase (database, auth, edge functions, migrations) is not created by the module; set it up
  separately as in [Self-host OpenBob](/guides/self-hosting/).
- Cloud Run caps a request at 3600 seconds, so long-lived WebSocket connections reconnect; session
  affinity is best-effort. Conversations, messages, timers and reminders live in external Supabase
  Postgres, but live device sockets and announcement outboxes live in one process's memory: reminder
  (`outbox-module.ts`), routine (`routine-module.ts`) and timer (`workflow-timer-ring.ts`) ticks run
  in the web process and announce only to devices connected to it. That is why the module defaults
  to `min_instances = 1` and `max_instances = 1`; scaling to zero stops those ticks, and scaling out
  can miss device rings. `cpu_idle = false` keeps the process on CPU between requests.
- CPU must be 1, 2, 4, 6 or 8 with always-allocated CPU (below 1 needs request-based billing), and
  memory must fit it: `1` CPU `512Mi`-`4Gi`, `2` `512Mi`-`8Gi`, `4` `2Gi`-`16Gi`, `6` `4Gi`-`24Gi`,
  `8` `4Gi`-`32Gi`.
- Terraform state is local (`terraform.tfstate`) by default; use a versioned GCS backend to share
  it (see the module README). `deletion_protection = true` makes `terraform destroy` fail until you
  set it to `false` and apply; APIs stay enabled on destroy.
- The runtime service account's image reader role is scoped to the repository this module creates.
  `min_instances = 1` keeps an instance warm and billed.
