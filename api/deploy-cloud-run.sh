#!/usr/bin/env bash
set -euo pipefail
set +x

project=ninjaclips
region=africa-south1
service=ninjaclips-api
repository=ninjaclips
runtime_name=ninjaclips-render
runtime_account="${runtime_name}@${project}.iam.gserviceaccount.com"
admin_email=info@mobilemusicacademy.co.za
frontend=https://ninjaclips.onrender.com
registry="${region}-docker.pkg.dev"

cd "$(dirname "${BASH_SOURCE[0]}")/.."

billing_enabled="$(gcloud billing projects describe "$project" --format='value(billingEnabled)')"
if [[ "${billing_enabled,,}" != true ]]; then
  printf 'Enable billing for the NinjaClips project, then rerun the script.\n' >&2
  exit 1
fi

# Fetch the public web configuration and look up the verified Firebase account.
config="$(curl -fsS --retry 2 --max-time 45 https://ninjaclips-api.onrender.com/auth/config |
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

gcloud services enable run.googleapis.com artifactregistry.googleapis.com --project "$project"

if ! gcloud iam service-accounts describe "$runtime_account" --project "$project" >/dev/null 2>&1; then
  gcloud iam service-accounts create "$runtime_name" \
    --project "$project" --display-name 'NinjaClips API runtime'
fi
for role in roles/datastore.user roles/firebaseauth.viewer; do
  gcloud projects add-iam-policy-binding "$project" --member "serviceAccount:${runtime_account}" \
    --role "$role" --condition=None --quiet --format=none
done

if ! gcloud artifacts repositories describe "$repository" --project "$project" --location "$region" >/dev/null 2>&1; then
  gcloud artifacts repositories create "$repository" --project "$project" --location "$region" \
    --repository-format=docker --description 'NinjaClips API images'
fi

image="${registry}/${project}/${repository}/${service}:$(git rev-parse --short=12 HEAD)"
gcloud auth configure-docker "$registry" --quiet
docker build --platform linux/amd64 --tag "$image" .
docker push "$image"

settings="^|^FIREBASE_USE_ADC=true|ENABLE_TEST_MEDIA=false|FRONTEND_ORIGIN=${frontend}|R2_BUCKET_NAME=ninjaclips-videos|NINJACLIPS_ADMIN_UIDS=${admin_uid}|FIREBASE_WEB_CONFIG=${config}"
gcloud run deploy "$service" --project "$project" --region "$region" --image "$image" \
  --service-account "$runtime_account" --no-invoker-iam-check \
  --cpu 1 --memory 512Mi --cpu-throttling --min 0 --max 2 --timeout 30s \
  --update-env-vars "$settings" --quiet

url="$(gcloud run services describe "$service" --project "$project" --region "$region" --format='value(status.url)')"
[[ "$url" == https://*.run.app ]]
printf '\nCloud Run URL: %s\n' "$url"

# Allow IAM propagation and verify runtime access before moving frontend traffic.
health=''
for attempt in {1..8}; do
  if health="$(curl -sS --max-time 22 "$url/health")" &&
     jq -e '.configured == true and .firebase == "connected" and .uploadsEnabled == false and .testMediaEnabled == false' \
       <<< "$health" >/dev/null; then
    break
  fi
  if (( attempt == 8 )); then
    printf 'Cloud Run deployed, but the Firebase runtime check did not pass.\n' >&2
    jq -c '{configured, firebase, r2, uploadsEnabled}' <<< "$health" >&2 || true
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

printf 'Firebase runtime access verified, unauthenticated requests rejected, and uploads disabled.\n'
printf 'Send this Cloud Run URL so NinjaClips can be switched to it: %s\n' "$url"
