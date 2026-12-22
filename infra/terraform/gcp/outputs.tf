output "service_name" {
  description = "Cloud Run service name."
  value       = google_cloud_run_v2_service.bob.name
}

output "service_url" {
  description = "Public Cloud Run HTTPS URL (WebSocket upgrades use the same host)."
  value       = google_cloud_run_v2_service.bob.uri
}

output "service_account_email" {
  description = "Least-privilege runtime service account email."
  value       = google_service_account.bob.email
}

output "artifact_registry_repository" {
  description = "Artifact Registry repository resource name for image pushes."
  value       = google_artifact_registry_repository.bob.name
}

output "image_repository" {
  description = "Image repository prefix to tag builds from the root Dockerfile."
  value       = local.image_repository
}

output "database_url_secret_id" {
  description = "Secret Manager secret id for BOB_DATABASE_URL (add a version before deploying)."
  value       = google_secret_manager_secret.database_url.secret_id
}

output "ai_gateway_api_key_secret_id" {
  description = "Secret Manager secret id for AI_GATEWAY_API_KEY (add a version before deploying)."
  value       = google_secret_manager_secret.ai_gateway_api_key.secret_id
}

output "required_apis" {
  description = "Google Cloud APIs enabled by the module."
  value       = sort(tolist(local.required_apis))
}
