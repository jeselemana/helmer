#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Helmer - Google Cloud Run Clean Build & Deploy Script
# ==============================================================================
# Bu skript layihəni heç bir gizli fayl (.env, data/*.json) daxil olmadan
# Google Cloud Build vasitəsilə buludda təhlükəsiz build edib Cloud Run-a yerləşdirir.
# ==============================================================================

PROJECT_ID="${GOOGLE_CLOUD_PROJECT:-$(gcloud config get-value project 2>/dev/null || true)}"
BUILD_REGION="${GOOGLE_CLOUD_REGION:-us-central1}"
SERVICE_NAME="${SERVICE_NAME:-marketify-ai}"
AR_REPO="${AR_REPOSITORY:-cloud-run-source-deploy}"
COMMIT_TAG="$(git rev-parse --short HEAD 2>/dev/null || echo 'latest')-$(date +%s)"
IMAGE_NAME="${BUILD_REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/${SERVICE_NAME}:${COMMIT_TAG}"

echo "=== 1. Təhlükəsizlik yoxlanışı ==="
if [ ! -f ".dockerignore" ] || ! grep -q "\.env\*" .dockerignore; then
  echo "❌ Xəta: .dockerignore faylında .env* qeydi tapılmadı!"
  exit 1
fi

if [ ! -f ".gcloudignore" ] || ! grep -q "\.env\*" .gcloudignore; then
  echo "❌ Xəta: .gcloudignore faylında .env* qeydi tapılmadı!"
  exit 1
fi
echo "✅ .dockerignore və .gcloudignore təhlükəsizliyi təsdiqləndi (.env* kənarlaşdırılıb)."

if [[ ! "$PROJECT_ID" =~ ^[a-z][a-z0-9-]{4,61}[a-z0-9]$ ]]; then
  echo "❌ Xəta: GCP Project ID təyin edilməyib. Əvvəlcə 'gcloud config set project <PROJECT_ID>' icra edin."
  exit 1
fi

# Attached service account uses ADC; discover per region dynamically instead of hardcoding.
TARGET_REGIONS=("us-central1" "europe-west3")
SA_PATTERN='^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+\.gserviceaccount\.com$'

resolve_region_service_account() {
  local region="$1"
  local override=""
  if [[ "$region" =~ ^europe- ]]; then
    override="${EU_CLOUD_RUN_SERVICE_ACCOUNT:-}"
  else
    override="${US_CLOUD_RUN_SERVICE_ACCOUNT:-}"
  fi
  if [[ -n "$override" ]]; then
    echo "$override"
    return 0
  fi
  if [[ -n "${CLOUD_RUN_SERVICE_ACCOUNT:-}" ]]; then
    echo "$CLOUD_RUN_SERVICE_ACCOUNT"
    return 0
  fi
  local discovered=""
  discovered="$(gcloud run services describe "${SERVICE_NAME}" \
    --project "${PROJECT_ID}" \
    --region "${region}" \
    --format='value(spec.template.spec.serviceAccountName)' 2>/dev/null || true)"
  if [[ -n "$discovered" ]]; then
    echo "$discovered"
    return 0
  fi
  local project_number=""
  project_number="$(gcloud projects describe "${PROJECT_ID}" \
    --format='value(projectNumber)' 2>/dev/null || true)"
  if [[ "$project_number" =~ ^[0-9]+$ ]]; then
    echo "${project_number}-compute@developer.gserviceaccount.com"
    return 0
  fi
  return 0
}

US_SERVICE_ACCOUNT="$(resolve_region_service_account "us-central1")"
EU_SERVICE_ACCOUNT="$(resolve_region_service_account "europe-west3")"

for pair in "us-central1:${US_SERVICE_ACCOUNT}" "europe-west3:${EU_SERVICE_ACCOUNT}"; do
  chk_region="${pair%%:*}"
  chk_sa="${pair#*:}"
  if [[ -z "$chk_sa" || ! "$chk_sa" =~ $SA_PATTERN ]]; then
    echo "❌ Xəta: ${chk_region} üçün Cloud Run runtime service account tapılmadı və ya yanlış formatdadır. Mövcud servis yoxdursa CLOUD_RUN_SERVICE_ACCOUNT təyin edin."
    exit 1
  fi
  gcloud iam service-accounts describe "$chk_sa" --project "$PROJECT_ID" >/dev/null
  echo "✅ ${chk_region} runtime SA: ${chk_sa}"
done

echo "Layihə: ${PROJECT_ID}"
echo "Servis: ${SERVICE_NAME}"
echo "İmage:  ${IMAGE_NAME}"

# Per-region capacity & billing defaults
US_MIN_INSTANCES="${US_MIN_INSTANCES:-0}"
EU_MIN_INSTANCES="${EU_MIN_INSTANCES:-0}"
MAX_INSTANCES="${MAX_INSTANCES:-10}"
CONTAINER_CONCURRENCY="${CONTAINER_CONCURRENCY:-30}"
# Request-based billing by default: background work runs in Cloud Tasks requests.
# --no-cpu-throttling bills the whole instance lifetime, including idle time.
CPU_THROTTLING_FLAG="${CPU_THROTTLING_FLAG:---cpu-throttling}"
if [[ "$CPU_THROTTLING_FLAG" != "--no-cpu-throttling" && "$CPU_THROTTLING_FLAG" != "--cpu-throttling" ]]; then
  echo "❌ Xəta: CPU_THROTTLING_FLAG yalnız '--no-cpu-throttling' və ya '--cpu-throttling' ola bilər."
  exit 1
fi

CLOUD_TASKS_ENABLED="${CLOUD_TASKS_ENABLED:-}"
CLOUD_TASKS_QUEUE="${CLOUD_TASKS_QUEUE:-helmer-background-tasks}"
INTERNAL_TASK_OIDC_EMAIL="${INTERNAL_TASK_OIDC_EMAIL:-helmer-tasks-invoker@${PROJECT_ID}.iam.gserviceaccount.com}"
INTERNAL_TASK_MAX_ATTEMPTS="${INTERNAL_TASK_MAX_ATTEMPTS:-3}"
AI_PLATFORM_DAILY_USD="${AI_PLATFORM_DAILY_USD:-20}"
# Retries at about 0/30/90/210s must outlast the 180s owner lease left by a crashed worker.
MIN_QUEUE_ATTEMPTS=4

# Throttled instances have no CPU outside requests, so background work needs a working queue.
if [[ "$CPU_THROTTLING_FLAG" == "--cpu-throttling" ]]; then
  for REGION in "${TARGET_REGIONS[@]}"; do
    REGION_TASKS_ENABLED="$CLOUD_TASKS_ENABLED"
    if [[ -z "$REGION_TASKS_ENABLED" ]]; then
      REGION_TASKS_ENABLED="$(gcloud run services describe "${SERVICE_NAME}" --project "${PROJECT_ID}" --region "${REGION}" --format=json \
        | node -e 'const s=JSON.parse(require("fs").readFileSync(0,"utf8"));const e=s.spec.template.spec.containers[0].env||[];process.stdout.write(e.find(v=>v.name==="CLOUD_TASKS_ENABLED")?.value||"")' 2>/dev/null || true)"
    fi
    if [[ "$REGION_TASKS_ENABLED" != "true" ]]; then
      echo "❌ Xəta: ${REGION} üçün Cloud Tasks aktiv deyil. --cpu-throttling ilə fon işləri dayanar. CLOUD_TASKS_ENABLED=true təyin edin."
      exit 1
    fi
    QUEUE_STATUS="$(gcloud tasks queues describe "${CLOUD_TASKS_QUEUE}" --project "${PROJECT_ID}" --location "${REGION}" --format='csv[no-heading](state,retryConfig.maxAttempts)' 2>/dev/null || true)"
    QUEUE_STATE="${QUEUE_STATUS%%,*}"
    QUEUE_ATTEMPTS="${QUEUE_STATUS##*,}"
    if [[ "$QUEUE_STATE" != "RUNNING" || ! "$QUEUE_ATTEMPTS" =~ ^-?[0-9]+$ ]] ||
       (( QUEUE_ATTEMPTS != -1 && QUEUE_ATTEMPTS < MIN_QUEUE_ATTEMPTS )); then
      echo "❌ Xəta: ${REGION} növbəsi (${CLOUD_TASKS_QUEUE}) RUNNING olmalı və maxAttempts ən azı ${MIN_QUEUE_ATTEMPTS} olmalıdır. Hazırkı vəziyyət: ${QUEUE_STATUS:-tapılmadı}."
      exit 1
    fi
    echo "✅ ${REGION} Cloud Tasks növbəsi hazırdır (maxAttempts=${QUEUE_ATTEMPTS})."
  done
fi

echo "=== 2. Təmiz Docker Image Build (Google Cloud Build vasitəsilə) ==="
# Lokal Docker tələb olunmur, birbaşa GCP Cloud Build üzərində təmiz build olunur
gcloud builds submit --tag "${IMAGE_NAME}" .

# Regions to deploy
for REGION in "${TARGET_REGIONS[@]}"; do
  LOCATION="global"
  MIN_INSTANCES="${US_MIN_INSTANCES}"
  REGION_SERVICE_ACCOUNT="${US_SERVICE_ACCOUNT}"
  REGION_TASK_BASE_URL="${US_INTERNAL_TASK_BASE_URL:-${INTERNAL_TASK_BASE_URL:-}}"
  if [[ "$REGION" =~ ^europe- ]]; then
    MIN_INSTANCES="${EU_MIN_INSTANCES}"
    REGION_SERVICE_ACCOUNT="${EU_SERVICE_ACCOUNT}"
    REGION_TASK_BASE_URL="${EU_INTERNAL_TASK_BASE_URL:-${INTERNAL_TASK_BASE_URL:-}}"
  fi
  ENV_VARS="NODE_ENV=production##REQUIRE_REDIS=true##ENABLE_BUILD_ADAPTIVE_ROUTING=true##HELMER_SPLIT_VIEW=true##GEMINI_USE_VERTEX=true##GOOGLE_CLOUD_PROJECT=${PROJECT_ID}##GOOGLE_CLOUD_LOCATION=${LOCATION}##BUILD_VERTEX_LOCATION=${LOCATION}##GOOGLE_CLOUD_REGION=${REGION}##AI_PLATFORM_DAILY_USD=${AI_PLATFORM_DAILY_USD}"
  if [[ "$CLOUD_TASKS_ENABLED" == "true" ]]; then
    if [[ -z "$REGION_TASK_BASE_URL" ]]; then
      REGION_TASK_BASE_URL="$(gcloud run services describe "${SERVICE_NAME}" --project "${PROJECT_ID}" --region "${REGION}" --format='value(status.url)' 2>/dev/null || true)"
    fi
    REGION_TASK_BASE_URL="${REGION_TASK_BASE_URL%/}"
    if [[ ! "$REGION_TASK_BASE_URL" =~ ^https:// ]]; then
      echo "❌ Xəta: ${REGION} üçün INTERNAL_TASK_BASE_URL (https://*.run.app) tapılmadı."
      exit 1
    fi
    ENV_VARS="${ENV_VARS}##CLOUD_TASKS_ENABLED=true##CLOUD_TASKS_QUEUE=${CLOUD_TASKS_QUEUE}##CLOUD_TASKS_LOCATION=${REGION}##INTERNAL_TASK_BASE_URL=${REGION_TASK_BASE_URL}##INTERNAL_TASK_OIDC_EMAIL=${INTERNAL_TASK_OIDC_EMAIL}##INTERNAL_TASK_MAX_ATTEMPTS=${INTERNAL_TASK_MAX_ATTEMPTS}"
  elif [[ "$CLOUD_TASKS_ENABLED" == "false" ]]; then
    ENV_VARS="${ENV_VARS}##CLOUD_TASKS_ENABLED=false"
  fi
  echo "=== 3. Cloud Run Deploy: ${REGION} (vertex: ${LOCATION}, sa=${REGION_SERVICE_ACCOUNT}, min=${MIN_INSTANCES}, max=${MAX_INSTANCES}, cpu=${CPU_THROTTLING_FLAG}, tasks=${CLOUD_TASKS_ENABLED:-unchanged}) ==="
  gcloud run deploy "${SERVICE_NAME}" \
    --image "${IMAGE_NAME}" \
    --platform managed \
    --project "${PROJECT_ID}" \
    --region "${REGION}" \
    --service-account "${REGION_SERVICE_ACCOUNT}" \
    --allow-unauthenticated \
    --port 8080 \
    --timeout 3600 \
    --memory 2Gi \
    --cpu 2 \
    --concurrency "${CONTAINER_CONCURRENCY}" \
    "${CPU_THROTTLING_FLAG}" \
    --cpu-boost \
    --min-instances "${MIN_INSTANCES}" \
    --max-instances "${MAX_INSTANCES}" \
    --startup-probe="httpGet.path=/api/health,httpGet.port=8080,initialDelaySeconds=5,periodSeconds=10,timeoutSeconds=5,failureThreshold=6" \
    --readiness-probe="httpGet.path=/ready,httpGet.port=8080,periodSeconds=10,timeoutSeconds=5,failureThreshold=3" \
    --liveness-probe="httpGet.path=/live,httpGet.port=8080,periodSeconds=20,timeoutSeconds=5,failureThreshold=3" \
    --update-env-vars "^##^${ENV_VARS}"
  echo "✅ ${REGION} deploy uğurla tamamlandı!"
done

echo "🎉 Bütün serverlərdə (us-central1 və europe-west3) deploy uğurla başa çatdı!"
