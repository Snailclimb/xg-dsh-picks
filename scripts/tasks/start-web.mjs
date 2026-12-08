// Let Next load the environment-specific override before instrumentation uses this default.
process.env.DSH_WEB_WORKER_DEFAULT = "1";
await import("next/dist/bin/next");
