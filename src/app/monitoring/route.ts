// Serves `tunnelRoute` in next.config.mjs: @sentry/nextjs installs that
// rewrite only on Vercel, so on Netlify this file is the tunnel.
export { POST } from '@sentry/nextjs/tunnel';
