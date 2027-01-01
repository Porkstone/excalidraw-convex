import { defineApp } from "convex/server";
import auth from "@convex-dev/auth/convex.config.js";
import batchedReplay from "@convex-dev/batched-replay/convex.config.js";
import rateLimiter from "@convex-dev/rate-limiter/convex.config.js";
import staticHosting from "@convex-dev/static-hosting/convex.config";
import password from "@convex-dev/auth/components/password/convex.config.js";
import username from "@convex-dev/auth/components/username/convex.config.js";

// The web app is served from the root of the deployment's .convex.site address.
// HTTP endpoints of our own (there are none yet) would be under /api.
const app = defineApp({ httpPrefix: "/api" });
app.use(staticHosting, { httpPrefix: "/" });
app.use(auth);
app.use(password);
app.use(username);
app.use(batchedReplay);
app.use(rateLimiter);
export default app;
