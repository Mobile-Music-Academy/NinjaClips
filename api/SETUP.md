# NinjaClips service setup

## Firebase project

Use the dedicated `ninjaclips` project. In Firebase Authentication, enable Google sign-in and authorise `ninjaclips.onrender.com` under Settings → Authorised domains. Keep the Firebase popup handler on `ninjaclips.firebaseapp.com`.

Register a Firebase web app and create the default Firestore database in production mode. From the repository root, deploy the checked-in rules after authenticating the Firebase CLI:

```sh
firebase deploy --project ninjaclips --only firestore:rules
```

The browser uses the API for private data. Firestore Security Rules deny all direct client reads and writes. Apply these rules only to the dedicated NinjaClips project.

## Render backend

The frontend at `ninjaclips.onrender.com` fetches its public Firebase web configuration from `ninjaclips-api.onrender.com/auth/config`. Set these variables on the API service:

| Variable | Setting |
| --- | --- |
| `FIREBASE_WEB_CONFIG` | Firebase web app JSON containing `apiKey`, `appId`, `authDomain` and `projectId` |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Dedicated NinjaClips service account JSON, entered directly in Render |
| `NINJACLIPS_ADMIN_UIDS` | Comma-separated Firebase UIDs for verified MMA administrators |
| `FRONTEND_ORIGIN` | `https://ninjaclips.onrender.com` |
| `R2_BUCKET_NAME` | `ninjaclips-videos` |
| `R2_ENDPOINT` | HTTPS R2 S3 API account endpoint |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Bucket-scoped S3 credentials |
| `ENABLE_TEST_MEDIA` | `false` for membership testing |

Grant the runtime account Firestore data access and permission to read Firebase Auth users for token revocation checks, for example Cloud Datastore User and Firebase Authentication Viewer. Keep the private key in Render. The web app config comes from Firebase Project Settings under Your apps.

To bootstrap an administrator, set the web configuration first. Have the administrator sign in with Google, then copy their verified UID from Firebase Authentication → Users into the Render API service. Google sign-in can create the Firebase identity before an administrator UID is configured. Membership endpoints stay unavailable until the server credentials and administrator UID are set.

## Verification

```sh
npm --prefix api ci
firebase emulators:exec --project demo-ninjaclips --only auth,firestore 'npm --prefix api test'
```

Check `/health` on the API. `r2: connected` confirms a successful read-only bucket check from Render. It does not verify object writes or playback. Both the health response and checkout should show student uploads disabled.

With separate adult-owned test accounts, verify that the user can request approval and that Feed stays restricted until a verified administrator approves the request in User Review. Confirm Feed opens after approval and is restricted again after suspension. Verify that only the administrator can open User Review and Clip Review.
