mock_provider "google" {
  mock_resource "google_cloud_run_v2_service" {
    defaults = {
      name = "bob"
      uri  = "https://bob.example.run.app"
    }
    override_during = plan
  }

  mock_resource "google_service_account" {
    defaults = {
      email = "mock-run-service-account"
    }
    override_during = plan
  }
}

variables {
  project_id               = "demo-project"
  image                    = "us-central1-docker.pkg.dev/demo-project/bob/bob:latest"
  supabase_url             = "https://your-project.example"
  supabase_publishable_key = "sb_publishable_placeholder"
}

run "plans_cloud_run_service_with_mocks" {
  command = plan

  variables {
    min_instances   = 1
    max_instances   = 4
    timeout_seconds = 3600
  }

  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].timeout == "3600s"
    error_message = "Cloud Run timeout must be set from timeout_seconds."
  }
  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].session_affinity == true
    error_message = "Session affinity must be enabled for WebSockets by default."
  }
  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].scaling[0].min_instance_count == 1
    error_message = "min_instances must reach Cloud Run scaling."
  }
  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].scaling[0].max_instance_count == 4
    error_message = "max_instances must reach Cloud Run scaling."
  }
  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].containers[0].ports[0].container_port == 7444
    error_message = "The container must listen on port 7444 from the root Dockerfile."
  }
  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].containers[0].resources[0].cpu_idle == false
    error_message = "Cloud Run must keep CPU always allocated so the in-process timer, reminder and routine ticks run between requests."
  }
  assert {
    condition     = google_cloud_run_v2_service.bob.deletion_protection == true
    error_message = "The Cloud Run service must be protected from accidental destroy by default."
  }
  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].service_account == "mock-run-service-account"
    error_message = "Cloud Run must run as the dedicated least-privilege service account."
  }
  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].containers[0].startup_probe[0].http_get[0].path == "/health"
    error_message = "The startup probe must check /health."
  }
  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].containers[0].startup_probe[0].http_get[0].port == 7444
    error_message = "The startup probe must check port 7444."
  }
  assert {
    condition     = google_artifact_registry_repository.bob.format == "DOCKER"
    error_message = "The Artifact Registry repository must be a Docker repository."
  }
  assert {
    condition     = google_artifact_registry_repository.bob.location == "us-central1"
    error_message = "The Artifact Registry repository must live in the selected region."
  }
  assert {
    condition     = google_secret_manager_secret.database_url.secret_id == "bob-database-url"
    error_message = "The database URL secret container must be created."
  }
  assert {
    condition     = google_secret_manager_secret.ai_gateway_api_key.secret_id == "bob-ai-gateway-api-key"
    error_message = "The AI Gateway key secret container must be created."
  }
  assert {
    condition     = google_secret_manager_secret_iam_member.database_url.role == "roles/secretmanager.secretAccessor"
    error_message = "The runtime service account must get secretAccessor on the database URL secret."
  }
  assert {
    condition     = google_secret_manager_secret_iam_member.ai_gateway_api_key.role == "roles/secretmanager.secretAccessor"
    error_message = "The runtime service account must get secretAccessor on the AI Gateway key secret."
  }
  assert {
    condition     = google_artifact_registry_repository_iam_member.bob_reader.role == "roles/artifactregistry.reader"
    error_message = "The runtime service account must get Artifact Registry reader on the image repository."
  }
  assert {
    condition     = google_cloud_run_v2_service_iam_member.public_invoker[0].member == "allUsers"
    error_message = "Public invocations must be granted by default so clients reach the server's own guards."
  }
  assert {
    condition     = contains(output.required_apis, "run.googleapis.com") && contains(output.required_apis, "artifactregistry.googleapis.com") && contains(output.required_apis, "secretmanager.googleapis.com")
    error_message = "The required APIs must be enabled."
  }
  assert {
    condition     = one([for env in google_cloud_run_v2_service.bob.template[0].containers[0].env : env if env.name == "BOB_PRODUCTION"]).value == "1"
    error_message = "BOB_PRODUCTION=1 must be set."
  }
  assert {
    condition     = output.service_url == "https://bob.example.run.app"
    error_message = "service_url must expose the Cloud Run URI."
  }
}

run "secrets_are_referenced_never_values" {
  command = plan

  assert {
    condition     = one([for env in google_cloud_run_v2_service.bob.template[0].containers[0].env : env if env.name == "BOB_DATABASE_URL"]).value_source[0].secret_key_ref[0].secret == "bob-database-url"
    error_message = "BOB_DATABASE_URL must reference the Secret Manager secret container."
  }
  assert {
    condition     = one([for env in google_cloud_run_v2_service.bob.template[0].containers[0].env : env if env.name == "BOB_DATABASE_URL"]).value_source[0].secret_key_ref[0].version == "latest"
    error_message = "BOB_DATABASE_URL must reference the latest secret version."
  }
  assert {
    condition     = one([for env in google_cloud_run_v2_service.bob.template[0].containers[0].env : env if env.name == "AI_GATEWAY_API_KEY"]).value_source[0].secret_key_ref[0].secret == "bob-ai-gateway-api-key"
    error_message = "AI_GATEWAY_API_KEY must reference the Secret Manager secret container."
  }
  assert {
    condition     = one([for env in google_cloud_run_v2_service.bob.template[0].containers[0].env : env if env.name == "BOB_DATABASE_URL"]).value == null
    error_message = "A secret env var must not carry a literal value in Terraform state."
  }
}

run "public_invoker_binding_can_be_disabled" {
  command = plan

  variables {
    allow_unauthenticated_invocations = false
  }

  assert {
    condition     = length(google_cloud_run_v2_service_iam_member.public_invoker) == 0
    error_message = "No public invoker binding may exist when allow_unauthenticated_invocations is false."
  }
}

run "min_instances_zero_scales_to_zero" {
  command = plan

  variables {
    min_instances = 0
  }

  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].scaling[0].min_instance_count == 0
    error_message = "min_instances = 0 must reach Cloud Run scaling."
  }
}

run "defaults_to_one_instance_and_always_allocated_cpu" {
  command = plan

  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].scaling[0].min_instance_count == 1
    error_message = "The default must keep one instance warm so in-process timers fire."
  }
  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].scaling[0].max_instance_count == 1
    error_message = "The default must cap at one instance because device sockets and announcement outboxes are per process."
  }
  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].containers[0].resources[0].cpu_idle == false
    error_message = "CPU must be always allocated by default."
  }
  assert {
    condition     = google_cloud_run_v2_service.bob.deletion_protection == true
    error_message = "deletion_protection must default to true, matching the provider."
  }
  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].containers[0].resources[0].limits["cpu"] == "1"
    error_message = "The default CPU must be 1."
  }
  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].containers[0].resources[0].limits["memory"] == "512Mi"
    error_message = "The default memory must be 512Mi."
  }
}

run "deletion_protection_can_be_disabled" {
  command = plan

  variables {
    deletion_protection = false
  }

  assert {
    condition     = google_cloud_run_v2_service.bob.deletion_protection == false
    error_message = "deletion_protection = false must reach Cloud Run."
  }
}

run "larger_cpu_with_valid_memory" {
  command = plan

  variables {
    cpu    = "4"
    memory = "8Gi"
  }

  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].containers[0].resources[0].limits["cpu"] == "4"
    error_message = "cpu = 4 must reach Cloud Run."
  }
  assert {
    condition     = google_cloud_run_v2_service.bob.template[0].containers[0].resources[0].limits["memory"] == "8Gi"
    error_message = "memory = 8Gi must reach Cloud Run."
  }
}
