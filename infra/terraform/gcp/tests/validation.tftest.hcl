mock_provider "google" {}

variables {
  project_id               = "demo-project"
  image                    = "us-central1-docker.pkg.dev/demo-project/bob/bob:latest"
  supabase_url             = "https://your-project.example"
  supabase_publishable_key = "sb_publishable_placeholder"
}

run "rejects_bad_project_id" {
  command = plan
  variables {
    project_id = "Bad_Project"
  }
  expect_failures = [var.project_id]
}

run "rejects_bad_region" {
  command = plan
  variables {
    region = "not a region"
  }
  expect_failures = [var.region]
}

run "rejects_bad_service_name" {
  command = plan
  variables {
    service_name = "Bad_Name!"
  }
  expect_failures = [var.service_name]
}

run "rejects_bad_run_service_account_id" {
  command = plan
  variables {
    run_service_account_id = "bad"
  }
  expect_failures = [var.run_service_account_id]
}

run "rejects_bad_artifact_repository_id" {
  command = plan
  variables {
    artifact_repository_id = "Bad_Repo"
  }
  expect_failures = [var.artifact_repository_id]
}

run "rejects_non_artifact_registry_image" {
  command = plan
  variables {
    image = "docker.io/library/bob:latest"
  }
  expect_failures = [var.image]
}

run "rejects_image_without_tag_or_digest" {
  command = plan
  variables {
    image = "us-central1-docker.pkg.dev/demo-project/bob/bob"
  }
  expect_failures = [var.image]
}

run "rejects_bad_supabase_url" {
  command = plan
  variables {
    supabase_url = "http://your-project.example"
  }
  expect_failures = [var.supabase_url]
}

run "rejects_empty_publishable_key" {
  command = plan
  variables {
    supabase_publishable_key = "   "
  }
  expect_failures = [var.supabase_publishable_key]
}

run "rejects_negative_min_instances" {
  command = plan
  variables {
    min_instances = -1
  }
  expect_failures = [var.min_instances]
}

run "rejects_too_many_min_instances" {
  command = plan
  variables {
    min_instances = 11
  }
  expect_failures = [var.min_instances]
}

run "rejects_fractional_min_instances" {
  command = plan
  variables {
    min_instances = 1.5
  }
  expect_failures = [var.min_instances]
}

run "rejects_zero_max_instances" {
  command = plan
  variables {
    max_instances = 0
  }
  expect_failures = [var.max_instances]
}

run "rejects_too_many_max_instances" {
  command = plan
  variables {
    max_instances = 51
  }
  expect_failures = [var.max_instances]
}

run "rejects_timeout_over_cloud_run_limit" {
  command = plan
  variables {
    timeout_seconds = 3601
  }
  expect_failures = [var.timeout_seconds]
}

run "rejects_zero_timeout" {
  command = plan
  variables {
    timeout_seconds = 0
  }
  expect_failures = [var.timeout_seconds]
}

run "rejects_unsupported_cpu" {
  command = plan
  variables {
    cpu = "3"
  }
  expect_failures = [var.cpu]
}

run "rejects_half_vcpu_because_cpu_is_always_allocated" {
  command = plan
  variables {
    cpu    = "0.5"
    memory = "512Mi"
  }
  expect_failures = [var.cpu]
}

run "rejects_bad_memory" {
  command = plan
  variables {
    memory = "512MB"
  }
  expect_failures = [var.memory]
}

run "rejects_1cpu_with_more_than_4gi_memory" {
  command = plan
  variables {
    cpu    = "1"
    memory = "5Gi"
  }
  expect_failures = [var.memory]
}

run "rejects_2cpu_with_more_than_8gi_memory" {
  command = plan
  variables {
    cpu    = "2"
    memory = "9Gi"
  }
  expect_failures = [var.memory]
}

run "rejects_4cpu_with_less_than_2gi_memory" {
  command = plan
  variables {
    cpu    = "4"
    memory = "1Gi"
  }
  expect_failures = [var.memory]
}

run "rejects_4cpu_with_more_than_16gi_memory" {
  command = plan
  variables {
    cpu    = "4"
    memory = "17Gi"
  }
  expect_failures = [var.memory]
}

run "rejects_6cpu_with_less_than_4gi_memory" {
  command = plan
  variables {
    cpu    = "6"
    memory = "2Gi"
  }
  expect_failures = [var.memory]
}

run "rejects_8cpu_with_more_than_32gi_memory" {
  command = plan
  variables {
    cpu    = "8"
    memory = "33Gi"
  }
  expect_failures = [var.memory]
}

run "rejects_max_instances_below_min_instances" {
  command = plan
  variables {
    min_instances = 3
    max_instances = 2
  }
  expect_failures = [google_cloud_run_v2_service.bob]
}
