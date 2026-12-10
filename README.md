# NinjaClips
MMA members-only short music video platform. No challenges, direct messages or public comments.

## Current build
Static local-only UI prototype. Serve the repository over localhost HTTP (e.g. python -m http.server 8000) or deploy as a Render static site. Test video, profile and review state is in memory and resets on refresh. No actual Google login, membership approval, backend storage or consent enforcement is connected. Do not use real student videos.

Avatar Studio is copied from NinjaTrax. Username editing follows its existing profile-name form. Production work: Firebase Auth, isolated database, server-enforced membership and guardian consent, private R2 bucket, authenticated playback, moderation roles, video processing and upload limits, reporting and deletion, security integration tests. Never enable public R2 access or place service credentials in this repository.
