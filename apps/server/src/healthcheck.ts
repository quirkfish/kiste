// Docker HEALTHCHECK: the distroless image has no shell, curl or wget.
const port = process.env.KISTE_PORT ?? "3000";
const res = await fetch(`http://127.0.0.1:${port}/api/v1/health`).catch(() => undefined);
process.exit(res?.ok ? 0 : 1);
