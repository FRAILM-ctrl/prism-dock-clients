# MyArtHub download homepage

English | [中文](2026-11-02-download-homepage-design.zh.md)

The public download domain needs a Chinese homepage showing the current stable Windows x64 release and an obvious download button. The existing R2 stable latest.yml remains the release authority; publishing a new stable release must update the homepage without another site deployment.

Use a Cloudflare Worker bound to the existing download bucket, rendering `/` and `/index.html`. A domain wildcard route covers shared URLs with query parameters; install more-specific no-script `/releases/*` and `/updates/*` exclusions before enabling it. Render a responsive HTML page on the server from the stable YAML, using the existing YAML dependency. Version, size and installer URL come from the feed; accept only stable versions and the existing versioned HTTPS download origin. Missing or invalid metadata returns a readable retry page with HTTP 503 and no download button. Do not cache the homepage. GET and HEAD work; other methods return 405. Existing installer, blockmap and update paths continue directly to R2.

A static page would need a second promotion step and could display an outdated version. Moving all downloads behind a Worker would add unnecessary transfer handling. Explicit R2 route exclusions keep the existing download and legacy updater behavior intact. These implementation choices are the agent's defaults for the user's explicit request to configure the existing domain.

Use a warm neutral background, dark text, one prominent orange download button and compact release details. Include an unsigned-package note only when the installer filename identifies an unsigned build. Do not add analytics, authentication, a framework or external assets.

Build and deploy homepage code only after its clean source is published to origin/main. Bind the uploaded Worker bundle hash and deployed source to a deployment manifest, retrieve deployed source to verify the bundle, and check public homepage, installer and both update feeds. Keep desktop release artifacts unchanged; they retain their own published source manifest.
