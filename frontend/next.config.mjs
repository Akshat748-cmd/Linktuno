/** @type {import('next').NextConfig} */
const backend = process.env.BACKEND_URL ?? 'http://127.0.0.1:4000';

const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com" + (process.env.NODE_ENV === 'production' ? '' : " 'unsafe-eval'"),
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src https://challenges.cloudflare.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

const nextConfig = {
  // Production builds use their own folder so `npm run build` can never corrupt a running `next dev` (.next).
  // Vercel expects the default `.next`.
  distDir: process.env.NEXT_DIST_DIR ?? (process.env.NODE_ENV === 'production' && !process.env.VERCEL ? '.next-build' : '.next'),
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@linktuno/core', '@linktuno/shared-types'],
  async rewrites() {
    // Same-origin API: the browser never talks to the backend directly (no CORS, simple cookies later).
    return [{ source: '/api/:path*', destination: `${backend}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default nextConfig;
