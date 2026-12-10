# NinjaClips API — configuration stage
Render build: npm --prefix api install
Start: npm --prefix api start

Set credentials directly in Render, never in GitHub or chat.
FIREBASE_SERVICE_ACCOUNT_JSON: dedicated Firebase service account JSON, ideally separate NinjaClips project with least privilege.
NINJACLIPS_ADMIN_UIDS: comma-separated verified Firebase UIDs.
R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME: private bucket scoped credentials.
FRONTEND_ORIGIN: https://ninjaclips.onrender.com
ENABLE_TEST_MEDIA: false by default.

Firestore collections are isolated by name but server credentials must be protected. Use a separate Firebase project for production, deny direct client access to these collections, and enable Google authentication. The API fails closed when not configured. Health checks do not validate live credentials. This stage supports admin-only non-personal test media, membership decisions and test clip moderation. Signed URLs are bearer links valid for 60 seconds; they cannot be revoked instantly. Production requires guardian consent, server-side duration/codec validation and metadata removal, quotas, audit and deletion policies, private delivery review and integration tests. No frontend connection yet. Do not enable real student uploads.