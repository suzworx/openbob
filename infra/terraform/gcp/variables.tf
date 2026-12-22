variable "project_id" {
  description = "Google Cloud project id that hosts Cloud Run, Artifact Registry and Secret Manager."
  type        = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.project_id))
    error_message = "project_id must be a Google Cloud project id (6-30 lowercase letters, digits or hyphens)."
  }
}

variable "region" {
  description = "Region for Cloud Run, Artifact Registry and Secret Manager replicas."
  type        = string
  default     = "us-central1"
  validation {
    condition     = can(regex("^[a-z]+-[a-z]+[0-9]+$", var.region))
    error_message = "region must be a single Google Cloud region such as us-central1 or europe-west1."
  }
}

variable "service_name" {
  description = "Cloud Run service name; also prefixes the Secret Manager secret ids."
  type        = string
  default     = "bob"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,22}[a-z0-9]$", var.service_name))
    error_message = "service_name must be 2-24 lowercase letters, digits or hyphens, starting with a letter and ending with a letter or digit."
  }
}

variable "run_service_account_id" {
  description = "Account id (without domain) of the least-privilege Cloud Run runtime service account."
  type        = string
  default     = "bob-run"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.run_service_account_id))
    error_message = "run_service_account_id must be 6-30 lowercase letters, digits or hyphens, starting with a letter."
  }
}

variable "artifact_repository_id" {
  description = "Artifact Registry Docker repository id that stores images built from the root Dockerfile."
  type        = string
  default     = "bob"
  validation {
    condition     = can(regex("^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$", var.artifact_repository_id))
    error_message = "artifact_repository_id must be 1-63 lowercase letters, digits or hyphens."
  }
}

variable "image" {
  description = "Full Artifact Registry image URI to run on Cloud Run, including tag or sha256 digest. Build it from the repository root Dockerfile."
  type        = string
  validation {
    condition     = can(regex("^[a-z0-9-]+-docker\\.pkg\\.dev/[a-z][a-z0-9-]{4,28}[a-z0-9]/[a-z][a-z0-9-]{0,62}/[a-z0-9][a-z0-9._/-]*(?::[A-Za-z0-9._-]+|@sha256:[a-f0-9]{64})$", var.image))
    error_message = "image must be a full Artifact Registry image URI such as us-central1-docker.pkg.dev/your-project-id/bob/bob:latest."
  }
}

variable "supabase_url" {
  description = "External Supabase project URL (Supabase is not created by this module)."
  type        = string
  validation {
    condition     = can(regex("^https://[A-Za-z0-9.-]+/?$", var.supabase_url))
    error_message = "supabase_url must be an https origin without a path, such as https://your-project.example."
  }
}

variable "supabase_publishable_key" {
  description = "Supabase publishable key (public by design; it ships to browsers). Never put a secret key here."
  type        = string
  validation {
    condition     = length(trimspace(var.supabase_publishable_key)) > 0
    error_message = "supabase_publishable_key must be set to the project's publishable key."
  }
}

variable "min_instances" {
  description = "Minimum Cloud Run instances kept warm (0 scales to zero; 1 avoids WebSocket cold starts at extra cost)."
  type        = number
  default     = 0
  validation {
    condition     = var.min_instances >= 0 && var.min_instances <= 10 && floor(var.min_instances) == var.min_instances
    error_message = "min_instances must be a whole number between 0 and 10."
  }
}

variable "max_instances" {
  description = "Maximum Cloud Run instances."
  type        = number
  default     = 4
  validation {
    condition     = var.max_instances >= 1 && var.max_instances <= 50 && floor(var.max_instances) == var.max_instances
    error_message = "max_instances must be a whole number between 1 and 50."
  }
}

variable "timeout_seconds" {
  description = "Cloud Run request timeout in seconds (WebSockets need a long-lived request; Cloud Run allows at most 3600)."
  type        = number
  default     = 3600
  validation {
    condition     = var.timeout_seconds >= 1 && var.timeout_seconds <= 3600 && floor(var.timeout_seconds) == var.timeout_seconds
    error_message = "timeout_seconds must be a whole number between 1 and 3600."
  }
}

variable "cpu" {
  description = "CPU limit for the Cloud Run container."
  type        = string
  default     = "1"
  validation {
    condition     = contains(["0.5", "1", "2", "4", "6", "8"], var.cpu)
    error_message = "cpu must be one of 0.5, 1, 2, 4, 6 or 8."
  }
}

variable "memory" {
  description = "Memory limit for the Cloud Run container."
  type        = string
  default     = "512Mi"
  validation {
    condition     = can(regex("^[0-9]+(Mi|Gi)$", var.memory))
    error_message = "memory must be a size such as 512Mi or 1Gi."
  }
}

variable "session_affinity" {
  description = "Enable Cloud Run best-effort session affinity (recommended for WebSockets and SSE)."
  type        = bool
  default     = true
}

variable "allow_unauthenticated_invocations" {
  description = "Allow public HTTPS/WebSocket calls to Cloud Run. OpenBob still enforces its own Supabase JWT guard on /api/* and device tokens on /v2/cardputer."
  type        = bool
  default     = true
}
