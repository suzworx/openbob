resource "google_artifact_registry_repository" "bob" {
  project       = var.project_id
  location      = var.region
  repository_id = var.artifact_repository_id
  format        = "DOCKER"
  description   = "OpenBob images built from the repository root Dockerfile."

  depends_on = [google_project_service.required]
}
