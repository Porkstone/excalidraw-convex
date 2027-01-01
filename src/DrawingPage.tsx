import { Suspense, lazy, useState } from "react";
import {
  useConvexAuth,
  useConvexConnectionState,
  useMutation,
  useQuery,
} from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../convex/_generated/api";
import { SignIn } from "./SignIn";
import type { SaveStatus } from "./sync/SceneSync";

// Excalidraw is large; don't make the dashboard wait for it.
const Editor = lazy(() => import("./Editor"));

type Drawing = NonNullable<FunctionReturnType<typeof api.drawings.get>>;

export function DrawingPage(props: { drawingId: string; shareKey?: string }) {
  const { isAuthenticated } = useConvexAuth();
  const drawing = useQuery(api.drawings.get, props);
  const [status, setStatus] = useState<SaveStatus>("saved");
  const { isWebSocketConnected } = useConvexConnectionState();
  const [guestName, setGuestName] = useState(
    () => localStorage.getItem("guestName") ?? "",
  );

  if (drawing === undefined) return <p className="notice">Loading…</p>;
  if (drawing === null) {
    return isAuthenticated ? (
      <p className="notice">
        This drawing doesn’t exist, or you don’t have access to it.{" "}
        <a href="#/">Your drawings</a>
      </p>
    ) : (
      <SignIn message="This link doesn’t work, or needs you to sign in." />
    );
  }
  const canEdit = drawing.role !== "viewer";
  return (
    <div className="drawing">
      <header>
        <a href="#/">← Drawings</a>
        <Title key={drawing.title} drawing={drawing} />
        <span className="muted" role="status">
          {!isWebSocketConnected
            ? "Offline"
            : !canEdit
              ? "View only"
              : {
                  saved: "Saved",
                  saving: "Saving…",
                  error: "Not saved, retrying…",
                }[status]}
        </span>
        <span className="spacer" />
        {!isAuthenticated && (
          <input
            aria-label="Your name"
            placeholder="Your name"
            maxLength={40}
            defaultValue={guestName}
            onBlur={(e) => {
              localStorage.setItem("guestName", e.target.value);
              setGuestName(e.target.value);
            }}
          />
        )}
        {drawing.sharing && (
          <Share drawing={drawing} sharing={drawing.sharing} />
        )}
      </header>
      <main>
        <Suspense fallback={<p className="notice">Loading…</p>}>
          <Editor
            key={drawing._id}
            access={{ drawingId: drawing._id, shareKey: props.shareKey }}
            canEdit={canEdit}
            cursorRoom={drawing.cursorRoom}
            guestName={guestName}
            onStatus={setStatus}
          />
        </Suspense>
      </main>
    </div>
  );
}

function Title({ drawing }: { drawing: Drawing }) {
  const rename = useMutation(api.drawings.rename);
  if (drawing.role !== "owner") return <strong>{drawing.title}</strong>;
  return (
    <input
      className="title"
      aria-label="Title"
      maxLength={200}
      defaultValue={drawing.title}
      onBlur={(e) => {
        if (e.target.value !== drawing.title) {
          void rename({ drawingId: drawing._id, title: e.target.value });
        }
      }}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
    />
  );
}

function Share({
  drawing,
  sharing,
}: {
  drawing: Drawing;
  sharing: NonNullable<Drawing["sharing"]>;
}) {
  const setLinkAccess = useMutation(api.drawings.setLinkAccess);
  const [copied, setCopied] = useState(false);
  const link = `${location.origin}${location.pathname}#/d/${drawing._id}/${sharing.shareKey}`;
  return (
    <>
      <select
        aria-label="Link access"
        value={sharing.linkAccess}
        onChange={(e) => {
          setCopied(false);
          void setLinkAccess({
            drawingId: drawing._id,
            linkAccess: e.target.value as typeof sharing.linkAccess,
          });
        }}
      >
        <option value="none">Private</option>
        <option value="view">Anyone with the link can view</option>
        <option value="edit">Anyone with the link can edit</option>
      </select>
      {sharing.linkAccess !== "none" && (
        <button
          data-link={link}
          onClick={async () => {
            await navigator.clipboard.writeText(link);
            setCopied(true);
          }}
        >
          {copied ? "Copied" : "Copy link"}
        </button>
      )}
    </>
  );
}
