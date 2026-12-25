import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const isDev = process.env.NODE_ENV === 'development';

// Next.js only needs 'unsafe-eval' for the dev-mode HMR runtime; production builds don't.
const scriptSrc = `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`;

const csp = [
  "default-src 'self'",
  scriptSrc,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self'",
  "frame-src 'self' https://www.youtube-nocookie.com",
  // api/content.dropboxapi.com: Evidencias de Terreno uploads go straight from the browser to
  // Dropbox (never through our own server) so they aren't bound by Vercel's serverless body-size cap.
  "connect-src 'self' https://api.dropboxapi.com https://content.dropboxapi.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  'upgrade-insecure-requests',
].join('; ');

const securityHeaders = [
  { key: 'X-DNS-Prefetch-Control', value: 'on' },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'Content-Security-Policy', value: csp },
];

const nextConfig: NextConfig = {
  // Don't advertise the framework version.
  poweredByHeader: false,

  // The Evidencias app's files and each project's data folder (src/evidencias-assets/proyectos/<slug>) are read from
  // disk by path, which file tracing cannot follow on its own.
  outputFileTracingIncludes: {
    '/api/evidencias/**': ['src/evidencias-assets/**/*'],
    '/api/intranet/panel': ['src/evidencias-assets/**/catalogue.json', 'src/evidencias-assets/**/estado.json'],
    // The panel page lists the stages of the copy bundled with the app when the Núcleo cannot be read.
    '/\\[locale\\]/intranet/proyectos/\\[slug\\]/panel': ['src/evidencias-assets/**/estado.json'],
  },

  async headers() {
    return [
      { source: '/(.*)', headers: securityHeaders },
      // Evidencias de Terreno stamps each photo with the phone's GPS position and lets the technician
      // dictate the observation; geolocation and microphone stay blocked everywhere else. Later
      // entries override earlier ones for the same header key.
      {
        source: '/api/evidencias/:path*',
        headers: [{ key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=(self)' }],
      },
    ];
  },
};

export default withNextIntl(nextConfig);
