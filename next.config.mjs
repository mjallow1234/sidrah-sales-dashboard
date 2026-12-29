import path from 'node:path';
import { fileURLToPath } from 'node:url';

const isolatedWorktreeRoot = path.dirname(fileURLToPath(import.meta.url));

const nextConfig = {
  reactStrictMode: true,
  output: 'standalone',
  // Keep standalone tracing within this release worktree. Without an explicit
  // root, Next.js can select the parent checkout because it contains another lockfile.
  outputFileTracingRoot: isolatedWorktreeRoot,
  images: {
    remotePatterns: [],
  },
};

export default nextConfig;
