locals {
  required_apis = toset([
    "run.googleapis.com",
    "artifactregistry.googleapis.com",
    "secretmanager.googleapis.com",
    "iam.googleapis.com",
  ])

  container_port           = 7444
  database_url_secret_id   = "${var.service_name}-database-url"
  ai_gateway_key_secret_id = "${var.service_name}-ai-gateway-api-key"
  image_repository         = "${var.region}-docker.pkg.dev/${var.project_id}/${var.artifact_repository_id}/${var.service_name}"

  # Cloud Run memory range in MiB per CPU limit with CPU always allocated:
  # 1/2 CPU 512Mi minimum, 4 CPU 2Gi, 6/8 CPU 4Gi; maximum 4/8/16/24/32Gi.
  memory_mib_limits = {
    "1" = [512, 4096]
    "2" = [512, 8192]
    "4" = [2048, 16384]
    "6" = [4096, 24576]
    "8" = [4096, 32768]
  }
}

resource "google_project_service" "required" {
  for_each = local.required_apis

  project                    = var.project_id
  service                    = each.value
  disable_on_destroy         = false
  disable_dependent_services = false
}
