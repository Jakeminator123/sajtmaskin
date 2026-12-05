/**
 * Permissions-Policy for HTML responses.
 *
 * Owner: `src/proxy.ts` (applied on every document response). `next.config.ts`
 * repeats the same value as a belt-and-suspenders header on `/:path*`.
 *
 * camera, microphone, autoplay and fullscreen are allowed for this origin
 * only: the composer's microphone and Alina's same-origin scene (autoplay)
 * need them, and no third-party frame does. Every other declared feature
 * stays off. An iframe `allow` attribute cannot widen this header.
 */
export const PERMISSIONS_POLICY = [
  "camera=(self)",
  "microphone=(self)",
  "geolocation=()",
  "browsing-topics=()",
  "payment=()",
  "usb=()",
  "bluetooth=()",
  "midi=()",
  "display-capture=()",
  "accelerometer=()",
  "gyroscope=()",
  "magnetometer=()",
  "autoplay=(self)",
  "fullscreen=(self)",
].join(", ");
