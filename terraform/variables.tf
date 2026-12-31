variable "name" {
  type    = string
  default = "relay"
}

variable "region" {
  type    = string
  default = "us-east-2"
}

variable "site_bucket" {
  description = "Existing private bucket behind CloudFront that serves the demo page"
  type        = string
}

variable "site_origin" {
  description = "Only this origin may call the API from a browser"
  type        = string
}

variable "alarm_topic_name" {
  description = "Existing SNS topic with a confirmed subscription"
  type        = string
}

variable "deploy_subject" {
  description = "Exact GitHub OIDC subject allowed to deploy"
  type        = string
}
