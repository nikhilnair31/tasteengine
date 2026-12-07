// Install-time defaults for a private single-user build.
//
// The public repo ships `null` so no server address, handle or credential ever
// lands in git. `scripts/sign-extension.sh` rewrites this file inside a temp
// build copy from ~/.secrets/taste-engine/extension-defaults.json right before
// signing, so the packed XPI is pre-filled and the working tree stays clean.
//
// Shape:
//   { server, user, pass, stopRatio, sources: { twitter|reddit|instagram|
//     pinterest: { enabled, url } } }
self.TE_DEFAULTS = null;
