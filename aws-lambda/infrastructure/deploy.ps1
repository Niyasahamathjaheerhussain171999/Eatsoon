# AWS Infrastructure Deployment Script for Eatsoon (Windows PowerShell)
# This script deploys the hybrid Firebase + AWS architecture

param(
    [string]$AWS_REGION = "us-east-1",
    [string]$FIREBASE_WEBHOOK_URL = "",
    [string]$FIREBASE_PROJECT_ID = ""
)

# Colors for output
$RED = "Red"
$GREEN = "Green"
$YELLOW = "Yellow"

Write-Host "🚀 Deploying Eatsoon AWS Infrastructure" -ForegroundColor $GREEN

# Check if required parameters are provided
if ([string]::IsNullOrEmpty($FIREBASE_WEBHOOK_URL)) {
    Write-Host "❌ Error: FIREBASE_WEBHOOK_URL parameter is required" -ForegroundColor $RED
    Write-Host "Please provide it as a parameter: -FIREBASE_WEBHOOK_URL 'https://us-central1-your-project.cloudfunctions.net/receiptProcessed'"
    exit 1
}

if ([string]::IsNullOrEmpty($FIREBASE_PROJECT_ID)) {
    Write-Host "❌ Error: FIREBASE_PROJECT_ID parameter is required" -ForegroundColor $RED
    Write-Host "Please provide it as a parameter: -FIREBASE_PROJECT_ID 'your-firebase-project-id'"
    exit 1
}

Write-Host "📋 Configuration:" -ForegroundColor $YELLOW
Write-Host "AWS Region: $AWS_REGION"
Write-Host "Firebase Webhook URL: $FIREBASE_WEBHOOK_URL"
Write-Host "Firebase Project ID: $FIREBASE_PROJECT_ID"
Write-Host ""

# Check if AWS CLI is installed
try {
    aws --version | Out-Null
    Write-Host "✅ AWS CLI is installed" -ForegroundColor $GREEN
} catch {
    Write-Host "❌ AWS CLI is not installed. Please install it first." -ForegroundColor $RED
    Write-Host "Visit: https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html"
    exit 1
}

# Check if Terraform is installed
try {
    terraform --version | Out-Null
    Write-Host "✅ Terraform is installed" -ForegroundColor $GREEN
} catch {
    Write-Host "❌ Terraform is not installed. Please install it first." -ForegroundColor $RED
    Write-Host "Visit: https://learn.hashicorp.com/tutorials/terraform/install-cli"
    exit 1
}

# Check AWS credentials
Write-Host "🔐 Checking AWS credentials..." -ForegroundColor $YELLOW
try {
    aws sts get-caller-identity | Out-Null
    Write-Host "✅ AWS credentials configured" -ForegroundColor $GREEN
} catch {
    Write-Host "❌ AWS credentials not configured. Please run 'aws configure'" -ForegroundColor $RED
    exit 1
}

# Create Lambda deployment package
Write-Host "📦 Creating Lambda deployment package..." -ForegroundColor $YELLOW
Set-Location "../receipt-processor"
npm install
Compress-Archive -Path ".\*" -DestinationPath "receipt-processor.zip" -Force
Set-Location "../infrastructure"

# Initialize Terraform
Write-Host "🏗️  Initializing Terraform..." -ForegroundColor $YELLOW
terraform init

# Create terraform.tfvars file
Write-Host "📝 Creating Terraform variables file..." -ForegroundColor $YELLOW
@"
aws_region = "$AWS_REGION"
firebase_webhook_url = "$FIREBASE_WEBHOOK_URL"
firebase_project_id = "$FIREBASE_PROJECT_ID"
"@ | Out-File -FilePath "terraform.tfvars" -Encoding UTF8

# Plan Terraform deployment
Write-Host "📋 Planning Terraform deployment..." -ForegroundColor $YELLOW
terraform plan -out=tfplan

# Ask for confirmation
Write-Host "⚠️  This will create AWS resources that may incur costs." -ForegroundColor $YELLOW
$confirmation = Read-Host "Do you want to proceed with the deployment? (y/N)"
if ($confirmation -ne 'y' -and $confirmation -ne 'Y') {
    Write-Host "❌ Deployment cancelled" -ForegroundColor $YELLOW
    exit 1
}

# Apply Terraform
Write-Host "🚀 Deploying infrastructure..." -ForegroundColor $YELLOW
terraform apply tfplan

# Get outputs
Write-Host "✅ Infrastructure deployed successfully!" -ForegroundColor $GREEN
Write-Host ""
Write-Host "📊 Deployment Summary:" -ForegroundColor $GREEN
$lambdaFunction = terraform output -raw lambda_function_name
$s3Bucket = terraform output -raw s3_bucket_name
$apiGatewayUrl = terraform output -raw api_gateway_url

Write-Host "Lambda Function: $lambdaFunction"
Write-Host "S3 Bucket: $s3Bucket"
Write-Host "API Gateway URL: $apiGatewayUrl"
Write-Host ""

# Update Firebase environment variables
Write-Host "🔧 Next steps:" -ForegroundColor $YELLOW
Write-Host "1. Update your Firebase Cloud Functions with these environment variables:"
Write-Host "   - AWS_REGION: $AWS_REGION"
Write-Host "   - AWS_API_GATEWAY_URL: $apiGatewayUrl"
Write-Host ""
Write-Host "2. Deploy your Firebase functions:"
Write-Host "   cd ../../functions && npm install && firebase deploy --only functions"
Write-Host ""
Write-Host "3. Test the integration by uploading a receipt image to your app"

# Clean up
Remove-Item -Path "tfplan" -ErrorAction SilentlyContinue
Remove-Item -Path "terraform.tfvars" -ErrorAction SilentlyContinue

Write-Host "🎉 Deployment complete!" -ForegroundColor $GREEN



