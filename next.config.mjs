import { PHASE_DEVELOPMENT_SERVER } from 'next/constants.js'

/** @type {import('next').NextConfig} */
const nextConfig = {
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  // Public storage photos are proxied because some Indian ISPs block supabase.co.
  async rewrites() {
    return [{ source: '/sb-storage/:path*', destination: 'https://rhlwcjfryuivtlbrgnae.supabase.co/storage/v1/object/public/:path*' }]
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'rhlwcjfryuivtlbrgnae.supabase.co',
        pathname: '/storage/v1/object/public/**',
      },
    ],
  },
};

export default function config(phase) {
  return {
    ...nextConfig,
    distDir: phase === PHASE_DEVELOPMENT_SERVER ? '.next-dev' : '.next',
  };
}
