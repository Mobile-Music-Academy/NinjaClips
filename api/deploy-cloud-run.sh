#!/usr/bin/env bash
set -euo pipefail
set +x

project=ninjaclips
region=africa-south1
service=ninjaclips-api
runtime_name=ninjaclips-render
runtime_account="${runtime_name}@${project}.iam.gserviceaccount.com"
admin_email=info@mobilemusicacademy.co.za
frontend=https://ninjaclips.onrender.com

cd "$(dirname "${BASH_SOURCE[0]}")/.."

test_media=false
use_saved_secrets=false
case "$#:${1:-}" in
  0:) ;;
  1:--with-r2-test-uploads) test_media=true ;;
  1:--with-r2-secrets) test_media=true; use_saved_secrets=true ;;
  *) printf 'Usage: bash api/deploy-cloud-run.sh [--with-r2-test-uploads | --with-r2-secrets]\n' >&2; exit 2 ;;
esac

billing_enabled="$(gcloud billing projects describe "$project" --format='value(billingEnabled)')"
if [[ "${billing_enabled,,}" != true ]]; then
  printf 'Enable billing for the NinjaClips project, then rerun the script.\n' >&2
  exit 1
fi

required_services=(run.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com)
if [[ "$test_media" == true ]]; then required_services+=(secretmanager.googleapis.com); fi
enabled_services="$(gcloud services list --enabled --project "$project" --format='value(config.name)')"
for required_service in "${required_services[@]}"; do
  if ! grep -Fxq "$required_service" <<< "$enabled_services"; then
    if ! gcloud services enable "$required_service" --project "$project"; then
      printf 'Enable this API in the Google Cloud console and rerun:\nhttps://console.cloud.google.com/apis/library/%s?project=%s\n' \
        "$required_service" "$project" >&2
      exit 1
    fi
  fi
done

# Fetch the public web configuration and look up the verified Firebase account.
config="$(curl -fsS --retry 2 --max-time 45 https://ninjaclips-api-luz6n6cshq-bq.a.run.app/auth/config |
  jq -ce --arg project "$project" 'select(.projectId == $project and .apiKey and .appId and .authDomain)')"

access_token="$(gcloud auth print-access-token)"
admin_uid="$(printf 'Authorization: Bearer %s\n' "$access_token" |
  curl -fsS --max-time 30 --header @- --header 'Content-Type: application/json' \
    --header "x-goog-user-project: ${project}" \
    --data "$(jq -nc --arg email "$admin_email" '{email: [$email]}')" \
    "https://identitytoolkit.googleapis.com/v1/projects/${project}/accounts:lookup" |
  jq -er --arg email "$admin_email" '
    .users[] | select(.email == $email and .emailVerified == true and .disabled != true)
    | select(any(.providerUserInfo[]?; .providerId == "google.com"))
    | .localId | select(test("^[A-Za-z0-9_-]{1,128}$"))
  ')"
unset access_token

if ! gcloud iam service-accounts describe "$runtime_account" --project "$project" >/dev/null 2>&1; then
  gcloud iam service-accounts create "$runtime_name" \
    --project "$project" --display-name 'NinjaClips API runtime'
fi
for role in roles/datastore.user roles/firebaseauth.viewer; do
  gcloud projects add-iam-policy-binding "$project" --member "serviceAccount:${runtime_account}" \
    --role "$role" --condition=None --quiet --format=none
done

build_account="$(gcloud builds get-default-service-account --project "$project" --region "$region" \
  --format='value(serviceAccountEmail)')"
build_account="${build_account##*/}"
if [[ ! "$build_account" =~ ^[0-9]+(-compute@developer\.gserviceaccount\.com|@cloudbuild\.gserviceaccount\.com)$ ]]; then
  printf 'Cloud Build did not return a default build service account for %s.\n' "$project" >&2
  exit 1
fi
gcloud projects add-iam-policy-binding "$project" --member "serviceAccount:${build_account}" \
  --role roles/run.builder --condition=None --quiet --format=none

secret_flags=()
r2_setting=''
if [[ "$test_media" == true ]]; then
  read -r -p 'R2 S3 API endpoint: ' r2_endpoint
  if [[ ! "$r2_endpoint" =~ ^https://[[:xdigit:]]{32}(\.(eu|fedramp))?\.r2\.cloudflarestorage\.com/?$ ]]; then
    printf 'Paste the HTTPS S3 API endpoint from the R2 dashboard.\n' >&2
    exit 1
  fi
  key_name=ninjaclips-r2-access-key-id
  secret_name=ninjaclips-r2-secret-access-key

  if [[ "$use_saved_secrets" == true ]]; then
    enabled_version() {
      gcloud secrets versions list "$1" --project "$project" --filter='state=ENABLED' \
        --sort-by='~createTime' --limit=1 --format='value(name)'
    }
    key_version="$(enabled_version "$key_name")"
    secret_version="$(enabled_version "$secret_name")"
    if [[ -z "$key_version" || -z "$secret_version" ]]; then
      printf 'Add an enabled version to both NinjaClips R2 secrets in Secret Manager.\n' >&2
      exit 1
    fi
  else
    read -r -s -p 'R2 Access Key ID (input hidden): ' r2_access_key
    printf '\n'
    read -r -s -p 'R2 Secret Access Key (input hidden): ' r2_secret
    printf '\n'
    if [[ ! "$r2_access_key" =~ ^[[:xdigit:]]{32}$ || ! "$r2_secret" =~ ^[[:xdigit:]]{64}$ ]]; then
      printf 'Use the Access Key ID and Secret Access Key shown together in Cloudflare R2.\n' >&2
      exit 1
    fi
    save_secret() {
      local name="$1"
      if ! gcloud secrets describe "$name" --project "$project" >/dev/null 2>&1; then
        gcloud secrets create "$name" --project "$project" --replication-policy=automatic --quiet >&2
      fi
      gcloud secrets versions add "$name" --project "$project" --data-file=- --format='value(name)'
    }
    key_version="$(printf '%s' "$r2_access_key" | save_secret "$key_name")"
    secret_version="$(printf '%s' "$r2_secret" | save_secret "$secret_name")"
    unset r2_access_key r2_secret
  fi

  key_version="${key_version##*/}"
  secret_version="${secret_version##*/}"
  [[ "$key_version" =~ ^[0-9]+$ && "$secret_version" =~ ^[0-9]+$ ]]
  for name in "$key_name" "$secret_name"; do
    gcloud secrets add-iam-policy-binding "$name" --project "$project" \
      --member "serviceAccount:${runtime_account}" --role roles/secretmanager.secretAccessor --format=none
  done
  r2_setting="|R2_ENDPOINT=${r2_endpoint}"
  secret_flags=(--update-secrets "R2_ACCESS_KEY_ID=${key_name}:${key_version},R2_SECRET_ACCESS_KEY=${secret_name}:${secret_version}")
fi

# Send only what the Docker build needs. Cloud Build pushes the image to Artifact Registry.
source_dir="$(mktemp -d -t ninjaclips-source.XXXXXXXX)"
trap 'rm -rf -- "$source_dir"' EXIT
mkdir "$source_dir/api"
cp Dockerfile avatar-studio.mjs "$source_dir/"
cp api/package.json api/package-lock.json api/server.mjs "$source_dir/api/"

settings="^|^FIREBASE_USE_ADC=true|ENABLE_TEST_MEDIA=${test_media}|FRONTEND_ORIGIN=${frontend}|R2_BUCKET_NAME=ninjaclips-videos|NINJACLIPS_ADMIN_UIDS=${admin_uid}|FIREBASE_WEB_CONFIG=${config}${r2_setting}"
gcloud run deploy "$service" --project "$project" --region "$region" --source "$source_dir" \
  --service-account "$runtime_account" --no-invoker-iam-check \
  --cpu 1 --memory 512Mi --cpu-throttling --min 0 --max 2 --timeout 30s \
  --update-env-vars "$settings" "${secret_flags[@]}" --quiet

url="$(gcloud run services describe "$service" --project "$project" --region "$region" --format='value(status.url)')"
[[ "$url" == https://*.run.app ]]
printf '\nCloud Run URL: %s\n' "$url"

# Allow IAM propagation and verify runtime access after deployment.
health=''
for attempt in {1..8}; do
  if health="$(curl -sS --max-time 22 "$url/health")" &&
     jq -e --argjson test "$test_media" '
       .configured == true and .firebase == "connected" and .uploadsEnabled == false
       and .testMediaEnabled == $test and (if $test then .r2 == "connected" and .testUploadsEnabled == true else true end)
     ' <<< "$health" >/dev/null; then
    break
  fi
  if (( attempt == 8 )); then
    printf 'Cloud Run deployed, but the requested Firebase or R2 checks did not pass.\n' >&2
    jq -c '{configured, firebase, r2, testUploadsEnabled, uploadsEnabled}' <<< "$health" >&2 || true
    exit 1
  fi
  sleep 8
done
curl -fsS --max-time 15 "$url/auth/config" |
  jq -e --arg project "$project" '.projectId == $project' >/dev/null
[[ "$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "$url/v1/me")" == 401 ]]
curl -fsS --max-time 15 -o /dev/null -D - -X OPTIONS \
  -H "Origin: ${frontend}" -H 'Access-Control-Request-Method: GET' \
  -H 'Access-Control-Request-Headers: Authorization' "$url/v1/me" |
  tr -d '\r' | grep -Fxi "Access-Control-Allow-Origin: ${frontend}" >/dev/null

printf 'Firebase runtime access verified, unauthenticated requests rejected, and student uploads disabled.\n'
if [[ "$test_media" == true ]]; then
  printf 'R2 is connected and administrator test uploads are enabled.\n'
fi
