resource "google_service_account" "bob" {
  project      = var.project_id
  account_id   = var.run_service_account_id
  display_name = "OpenBob Cloud Run runtime"

  depends_on = [google_project_service.required]
}

# Least privilege: secret access is granted per secret, and image pull only on
# the Artifact Registry repository this module creates.

resource "google_secret_manager_secret_iam_member" "database_url" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.database_url.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.bob.email}"
}

resource "google_secret_manager_secret_iam_member" "ai_gateway_api_key" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.ai_gateway_api_key.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.bob.email}"
}

resource "google_artifact_registry_repository_iam_member" "bob_reader" {
  project    = var.project_id
  location   = google_artifact_registry_repository.bob.location
  repository = google_artifact_registry_repository.bob.name
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.bob.email}"
}
