resource "google_cloud_run_v2_service" "bob" {
  project             = var.project_id
  name                = var.service_name
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = var.deletion_protection

  template {
    service_account  = google_service_account.bob.email
    timeout          = "${var.timeout_seconds}s"
    session_affinity = var.session_affinity

    scaling {
      min_instance_count = var.min_instances
      max_instance_count = var.max_instances
    }

    containers {
      image = var.image

      ports {
        container_port = local.container_port
      }

      env {
        name  = "BOB_PRODUCTION"
        value = "1"
      }
      env {
        name  = "BOB_V2_HOST"
        value = "0.0.0.0"
      }
      env {
        name  = "BOB_V2_PORT"
        value = tostring(local.container_port)
      }
      env {
        name  = "SUPABASE_URL"
        value = var.supabase_url
      }
      env {
        name  = "SUPABASE_PUBLISHABLE_KEY"
        value = var.supabase_publishable_key
      }
      env {
        name = "BOB_DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.database_url.secret_id
            version = "latest"
          }
        }
      }
      env {
        name = "AI_GATEWAY_API_KEY"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.ai_gateway_api_key.secret_id
            version = "latest"
          }
        }
      }

      resources {
        limits = {
          cpu    = var.cpu
          memory = var.memory
        }
        # Always-allocated CPU (instance-based billing) keeps the in-process
        # reminder, routine and timer ticks running between requests.
        cpu_idle = false
      }

      startup_probe {
        http_get {
          path = "/health"
          port = local.container_port
        }
        initial_delay_seconds = 5
        timeout_seconds       = 3
        period_seconds        = 10
        failure_threshold     = 6
      }

      liveness_probe {
        http_get {
          path = "/health"
          port = local.container_port
        }
        timeout_seconds   = 3
        period_seconds    = 30
        failure_threshold = 3
      }
    }
  }

  lifecycle {
    precondition {
      condition     = var.max_instances >= var.min_instances
      error_message = "max_instances must be greater than or equal to min_instances."
    }
  }

  depends_on = [
    google_project_service.required,
    google_secret_manager_secret_iam_member.database_url,
    google_secret_manager_secret_iam_member.ai_gateway_api_key,
    google_artifact_registry_repository_iam_member.bob_reader,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "public_invoker" {
  count = var.allow_unauthenticated_invocations ? 1 : 0

  project  = var.project_id
  location = google_cloud_run_v2_service.bob.location
  name     = google_cloud_run_v2_service.bob.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}
