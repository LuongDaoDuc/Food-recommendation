/**
 * "<browser> · <OS>" from a User-Agent header, for the device list
 * (chapter 43). Only this coarse label is stored, never the raw header or
 * the IP address. Unknown parts fall back to "Unknown"; a missing header
 * gives null. Order matters: Edge/Opera/Samsung UAs also contain "Chrome",
 * Chrome UAs also contain "Safari".
 */
const BROWSERS: [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\b(?:OPR|Opera)\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(?:Firefox|FxiOS)\//, 'Firefox'],
  [/\b(?:Chrome|CriOS|Chromium)\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari'],
  [/\bcurl\//i, 'curl'],
  [/\bPostmanRuntime\//, 'Postman'],
  [/\bnode\b|\bundici\b|axios\//i, 'Node.js'],
];

const SYSTEMS: [RegExp, string][] = [
  [/\b(?:iPhone|iPad|iPod)\b/, 'iOS'],
  [/\bAndroid\b/, 'Android'],
  [/\bWindows\b/, 'Windows'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\b(?:Macintosh|Mac OS X)\b/, 'macOS'],
  [/\bLinux\b/, 'Linux'],
];

export const DEVICE_LABEL_MAX = 64;

export function deviceLabelFromUserAgent(userAgent: unknown): string | null {
  if (typeof userAgent !== 'string') return null;
  const ua = userAgent.slice(0, 512).trim();
  if (!ua) return null;
  const browser = BROWSERS.find(([pattern]) => pattern.test(ua))?.[1] ?? 'Unknown';
  const system = SYSTEMS.find(([pattern]) => pattern.test(ua))?.[1] ?? 'Unknown';
  return `${browser} · ${system}`.slice(0, DEVICE_LABEL_MAX);
}
