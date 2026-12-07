type OriginCallback = (err: Error | null, allow?: boolean) => void;

const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;

/**
 * CORS origin check: the configured web origin(s), any Chrome extension (chrome-extension://<id>), and
 * requests without an Origin header (curl, server-to-server and extension service workers). Everything
 * else is refused. Extensions authenticate with a Bearer token, never a cookie, so allowing every
 * extension id does not expose cookie sessions.
 */
export function corsOriginCheck(configured: string): (origin: string | undefined, cb: OriginCallback) => void {
  const allowed = new Set(configured.split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean));
  return (origin, cb) => {
    if (!origin) return cb(null, true);
    cb(null, allowed.has(origin.replace(/\/$/, '')) || EXTENSION_ORIGIN.test(origin));
  };
}
