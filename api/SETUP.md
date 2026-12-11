# NinjaClips service setup

## Firebase project

Use the dedicated `ninjaclips` project. In Firebase Authentication, enable Google sign-in and authorise `ninjaclips.onrender.com` under Settings → Authorised domains. Keep the Firebase popup handler on `ninjaclips.firebaseapp.com`.

Register a Firebase web app and create the default Firestore database in production mode. From the repository root, deploy the checked-in rules after authenticating the Firebase CLI:

```sh
firebase deploy --project ninjaclips --only firestore:rules
```

The browser uses the API for private data. Firestore Security Rules deny all direct client reads and writes. Apply these rules only to the dedicated NinjaClips project.

## API configuration

The frontend at `ninjaclips.onrender.com` fetches its public Firebase web configuration from `https://ninjaclips-api-luz6n6cshq-bq.a.run.app/auth/config` (Cloud Run). Set these variables on the API service:

| Variable | Setting |
| --- | --- |
| `FIREBASE_WEB_CONFIG` | Firebase web app JSON containing `apiKey`, `appId`, `authDomain` and `projectId` |
| `FIREBASE_USE_ADC` | Set to `true` when using a keyless runtime identity |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Legacy credential setting for deployments that already use a service account key |
| `NINJACLIPS_ADMIN_UIDS` | Comma-separated Firebase UIDs for verified MMA administrators |
| `FRONTEND_ORIGIN` | `https://ninjaclips.onrender.com` |
| `R2_BUCKET_NAME` | `ninjaclips-videos` |
| `R2_ENDPOINT` | HTTPS R2 S3 API account endpoint |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Bucket-scoped S3 credentials |
| `ENABLE_TEST_MEDIA` | `false` for membership testing |

Grant the runtime account Firestore data access and permission to read Firebase Auth users for token revocation checks, for example Cloud Datastore User and Firebase Authentication Viewer. The web app config comes from Firebase Project Settings under Your apps.

To bootstrap an administrator, set the web configuration first. Have the administrator sign in with Google, then copy their verified UID from Firebase Authentication → Users into the Render API service. Google sign-in can create the Firebase identity before an administrator UID is configured. Membership endpoints stay unavailable until the server credentials and administrator UID are set.

## Keyless runtime identity

Keep the Google Cloud policy blocking service account keys enforced. The API supports Application Default Credentials when `FIREBASE_USE_ADC` is set to `true`.

- **Render Pro workspace or higher.** Follow [Render's Google Cloud OIDC setup](https://render.com/docs/oidc). Scope the Workload Identity Federation provider and the Workload Identity User grant to the exact OIDC subject of `ninjaclips-api`. Grant the target service account the runtime roles above. On the API service, set `FIREBASE_USE_ADC=true`, `GCP_WORKLOAD_IDENTITY_PROVIDER` to the provider resource name, and `GCP_SERVICE_ACCOUNT_EMAIL` to the dedicated service account. Render sets `GOOGLE_APPLICATION_CREDENTIALS` automatically.
- **Cloud Run.** With billing enabled for the NinjaClips project, open Google Cloud Shell as a project administrator and run `bash api/deploy-cloud-run.sh` from this repository. The script creates or reuses the dedicated runtime identity, builds and pushes the image through Google Cloud Build, deploys in Johannesburg, then verifies Firebase access, CORS and the unauthenticated API response. It uses one vCPU and 512 MiB RAM, with request-based billing and limits of zero to two instances. Switch the static frontend's API URL only after these checks pass. To add private R2 media later, put the S3 credentials in Secret Manager and grant the runtime account access only to those secrets.

Once the runtime identity is set up, verify a live approved sign-in and membership decision. The `configured` health field checks whether the application loaded its settings. On Cloud Run, `firebase: connected` also confirms that the runtime can read Firebase Auth and Firestore.

## Connect private R2 and enable administrator test uploads

Keep public bucket access disabled. In [Cloudflare R2](https://dash.cloudflare.com/?to=/:account/r2), create a token with **Object Read & Write** access scoped only to `ninjaclips-videos`. Have the S3 API endpoint, Access Key ID and matching Secret Access Key ready.

From the current checkout in Google Cloud Shell, run:

```sh
bash api/deploy-cloud-run.sh --with-r2-test-uploads
```

To enter the keys in the Google Cloud console instead, enable the [Secret Manager API](https://console.cloud.google.com/apis/library/secretmanager.googleapis.com?project=ninjaclips). In [Secret Manager](https://console.cloud.google.com/security/secret-manager?project=ninjaclips), save the S3 access key ID as `ninjaclips-r2-access-key-id` and its matching secret access key as `ninjaclips-r2-secret-access-key`. Then run `bash api/deploy-cloud-run.sh --with-r2-secrets`. In this mode the script asks for the endpoint and uses only version metadata to configure Cloud Run.

The interactive mode accepts S3 credentials through hidden prompts and stores them in Secret Manager. Both modes deploy the API with pinned secret versions. It only reports success if the private R2 bucket check passes. Admins can upload an MP4 with H.264 video and optional AAC audio through **Review → Clip Review → Upload a test clip**. Test uploads are limited to 60 seconds and 12 MB. After approval the clip appears only in the administrator feed. Use footage with no students or identifying details. Member uploads remain disabled.

## Verification

```sh
npm --prefix api ci
# ffmpeg and ffprobe must be on PATH for the media tests.
firebase emulators:exec --project demo-ninjaclips --only auth,firestore 'npm --prefix api test'
```

Check `/health` on the API. `r2: connected` confirms a successful read-only bucket check from the API. It does not verify object writes or playback. Both the health response and checkout should show student uploads disabled.

With separate adult-owned test accounts, verify that the user can request approval and that Feed stays restricted until a verified administrator approves the request in User Review. Confirm Feed opens after approval and is restricted again after suspension. Verify that only the administrator can open User Review and Clip Review.
