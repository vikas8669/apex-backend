import type { CorsOptions } from 'cors';
import { env } from './env';

export function buildCorsOptions(): CorsOptions {
  const allowedSet = new Set(env.corsAllowedOrigins);

  return {
    origin(origin, callback) {
      // Allow native mobile / curl / server-to-server requests with no Origin header.
      if (!origin) {
        callback(null, true);
        return;
      }
      if (!env.isProduction && allowedSet.size === 0) {
        callback(null, true);
        return;
      }
      if (allowedSet.has(origin)) {
        callback(null, true);
        return;
      }
      callback(new Error(`Origin "${origin}" is not allowed by CORS policy.`));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Institute-Timezone',
      'X-Request-Id',
    ],
    exposedHeaders: ['X-Request-Id', 'Content-Disposition'],
    maxAge: 600,
  };
}
