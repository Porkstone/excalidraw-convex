import { StrictMode, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { ConvexReactClient, useConvexAuth } from "convex/react";
import { ConvexAuthProvider } from "@convex-dev/auth/react";
import { api } from "../convex/_generated/api";
import { Dashboard } from "./Dashboard";
import { DrawingPage } from "./DrawingPage";
import { SignIn } from "./SignIn";
import "./index.css";

const convex = new ConvexReactClient(import.meta.env.VITE_CONVEX_URL);

function subscribeToHash(callback: () => void) {
  window.addEventListener("hashchange", callback);
  return () => window.removeEventListener("hashchange", callback);
}

/** Routes: `#/` and `#/d/<drawing id>[/<share key>]`. */
function App() {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const hash = useSyncExternalStore(subscribeToHash, () => location.hash);
  if (isLoading) return <p className="notice">Loading…</p>;
  // In the hash, the share key never reaches a server log.
  const [, page, drawingId, shareKey] = hash.split("/");
  if (page === "d" && drawingId) {
    return (
      <DrawingPage key={hash} drawingId={drawingId} shareKey={shareKey} />
    );
  }
  return isAuthenticated ? <Dashboard /> : <SignIn />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ConvexAuthProvider
      client={convex}
      api={{
        refreshSession: api.auth.refreshSession,
        signOut: api.auth.signOut,
        isAuthenticated: api.auth.isAuthenticated,
      }}
    >
      <App />
    </ConvexAuthProvider>
  </StrictMode>,
);
