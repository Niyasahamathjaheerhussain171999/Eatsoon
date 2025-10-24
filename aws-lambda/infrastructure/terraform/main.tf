# AWS Infrastructure for Eatsoon Receipt Processing
# This Terraform configuration sets up the hybrid Firebase + AWS architecture

terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

provider "aws" {
  region = var.aws_region
}

# Variables
variable "aws_region" {
  description = "AWS region for resources"
  type        = string
  default     = "us-east-1"
}

variable "firebase_webhook_url" {
  description = "Firebase webhook URL for receiving results"
  type        = string
}

variable "firebase_project_id" {
  description = "Firebase project ID"
  type        = string
}

# IAM Role for Lambda
resource "aws_iam_role" "lambda_role" {
  name = "eatsoon-lambda-role"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Action = "sts:AssumeRole"
        Effect = "Allow"
        Principal = {
          Service = "lambda.amazonaws.com"
        }
      }
    ]
  })
}

# IAM Policy for Lambda
resource "aws_iam_role_policy" "lambda_policy" {
  name = "eatsoon-lambda-policy"
  role = aws_iam_role.lambda_role.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "logs:CreateLogGroup",
          "logs:CreateLogStream",
          "logs:PutLogEvents"
        ]
        Resource = "arn:aws:logs:*:*:*"
      },
      {
        Effect = "Allow"
        Action = [
          "textract:DetectDocumentText",
          "textract:AnalyzeDocument"
        ]
        Resource = "*"
      },
      {
        Effect = "Allow"
        Action = [
          "s3:GetObject",
          "s3:PutObject"
        ]
        Resource = "arn:aws:s3:::${aws_s3_bucket.receipt_images.bucket}/*"
      }
    ]
  })
}

# S3 Bucket for temporary image storage
resource "aws_s3_bucket" "receipt_images" {
  bucket = "eatsoon-receipt-images-${random_string.bucket_suffix.result}"
}

resource "random_string" "bucket_suffix" {
  length  = 8
  special = false
  upper   = false
}

# S3 Bucket Versioning
resource "aws_s3_bucket_versioning" "receipt_images_versioning" {
  bucket = aws_s3_bucket.receipt_images.id
  versioning_configuration {
    status = "Enabled"
  }
}

# S3 Bucket Lifecycle Configuration
resource "aws_s3_bucket_lifecycle_configuration" "receipt_images_lifecycle" {
  bucket = aws_s3_bucket.receipt_images.id

  rule {
    id     = "delete_old_images"
    status = "Enabled"

    expiration {
      days = 7
    }
  }
}

# Lambda Function
resource "aws_lambda_function" "receipt_processor" {
  filename         = "../receipt-processor.zip"
  function_name    = "eatsoon-receipt-processor"
  role            = aws_iam_role.lambda_role.arn
  handler         = "index.handler"
  runtime         = "nodejs18.x"
  timeout         = 300
  memory_size     = 1024

  environment {
    variables = {
      FIREBASE_WEBHOOK_URL = var.firebase_webhook_url
      FIREBASE_PROJECT_ID  = var.firebase_project_id
      AWS_REGION          = var.aws_region
    }
  }

  depends_on = [
    aws_iam_role_policy.lambda_policy,
    aws_cloudwatch_log_group.lambda_logs
  ]
}

# CloudWatch Log Group
resource "aws_cloudwatch_log_group" "lambda_logs" {
  name              = "/aws/lambda/eatsoon-receipt-processor"
  retention_in_days = 14
}

# API Gateway for Firebase integration
resource "aws_api_gateway_rest_api" "eatsoon_api" {
  name        = "eatsoon-api"
  description = "API Gateway for Eatsoon Firebase integration"
}

resource "aws_api_gateway_resource" "process_receipt" {
  rest_api_id = aws_api_gateway_rest_api.eatsoon_api.id
  parent_id   = aws_api_gateway_rest_api.eatsoon_api.root_resource_id
  path_part   = "process-receipt"
}

resource "aws_api_gateway_method" "process_receipt_post" {
  rest_api_id   = aws_api_gateway_rest_api.eatsoon_api.id
  resource_id   = aws_api_gateway_resource.process_receipt.id
  http_method   = "POST"
  authorization = "NONE"
}

resource "aws_api_gateway_integration" "process_receipt_integration" {
  rest_api_id = aws_api_gateway_rest_api.eatsoon_api.id
  resource_id = aws_api_gateway_resource.process_receipt.id
  http_method = aws_api_gateway_method.process_receipt_post.http_method

  integration_http_method = "POST"
  type                   = "AWS_PROXY"
  uri                    = aws_lambda_function.receipt_processor.invoke_arn
}

# Lambda Permission for API Gateway
resource "aws_lambda_permission" "allow_api_gateway" {
  statement_id  = "AllowExecutionFromAPIGateway"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.receipt_processor.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_api_gateway_rest_api.eatsoon_api.execution_arn}/*/*"
}

# API Gateway Deployment
resource "aws_api_gateway_deployment" "eatsoon_deployment" {
  depends_on = [
    aws_api_gateway_integration.process_receipt_integration
  ]

  rest_api_id = aws_api_gateway_rest_api.eatsoon_api.id
  stage_name  = "prod"
}

# Outputs
output "lambda_function_name" {
  description = "Name of the Lambda function"
  value       = aws_lambda_function.receipt_processor.function_name
}

output "lambda_function_arn" {
  description = "ARN of the Lambda function"
  value       = aws_lambda_function.receipt_processor.arn
}

output "s3_bucket_name" {
  description = "Name of the S3 bucket for receipt images"
  value       = aws_s3_bucket.receipt_images.bucket
}

output "api_gateway_url" {
  description = "URL of the API Gateway"
  value       = "https://${aws_api_gateway_rest_api.eatsoon_api.id}.execute-api.${var.aws_region}.amazonaws.com/prod"
}

output "api_gateway_process_receipt_url" {
  description = "URL for processing receipts"
  value       = "https://${aws_api_gateway_rest_api.eatsoon_api.id}.execute-api.${var.aws_region}.amazonaws.com/prod/process-receipt"
}



