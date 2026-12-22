# Secret containers only: the module never accepts or creates secret values, so
# values never enter Terraform state. Add versions with gcloud or the console
# before the first deploy (see README.md).

resource "google_secret_manager_secret" "database_url" {
  project   = var.project_id
  secret_id = local.database_url_secret_id
  labels    = { app = "openbob", purpose = "database-url" }

  replication {
    auto {}
  }

  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret" "ai_gateway_api_key" {
  project   = var.project_id
  secret_id = local.ai_gateway_key_secret_id
  labels    = { app = "openbob", purpose = "ai-gateway-api-key" }

  replication {
    auto {}
  }

  depends_on = [google_project_service.required]
}
