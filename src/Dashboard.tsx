import { useState } from "react";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { api } from "../convex/_generated/api";

export function Dashboard() {
  const me = useQuery(api.users.me);
  const { signOut } = useAuthActions();
  const [trashed, setTrashed] = useState(false);
  const { results, status, loadMore } = usePaginatedQuery(
    api.drawings.list,
    { trashed },
    { initialNumItems: 30 },
  );
  const create = useMutation(api.drawings.create);
  const trash = useMutation(api.drawings.trash);
  const restore = useMutation(api.drawings.restore);
  const deleteForever = useMutation(api.drawings.deleteForever);

  return (
    <div className="dashboard">
      <header>
        <h1>{trashed ? "Trash" : "Drawings"}</h1>
        <span className="spacer" />
        <span className="muted">{me?.username}</span>
        <button onClick={() => void signOut()}>Sign out</button>
      </header>
      <nav>
        <button
          className="primary"
          onClick={async () => {
            location.hash = `#/d/${await create({})}`;
          }}
        >
          New drawing
        </button>
        <button onClick={() => setTrashed(!trashed)}>
          {trashed ? "Back to drawings" : "Trash"}
        </button>
      </nav>
      {status !== "LoadingFirstPage" && results.length === 0 && (
        <p className="muted">
          {trashed ? "The trash is empty." : "No drawings yet."}
        </p>
      )}
      <ul>
        {results.map((d) => (
          <li key={d._id}>
            {trashed ? (
              <span>{d.title}</span>
            ) : (
              <a href={`#/d/${d._id}`}>{d.title}</a>
            )}
            <span className="muted">
              {d.linkAccess !== "none" && "Shared · "}
              {new Date(d.updatedAt).toLocaleString()}
            </span>
            {trashed ? (
              <>
                <button onClick={() => void restore({ drawingId: d._id })}>
                  Restore
                </button>
                <button
                  onClick={() => {
                    if (confirm(`Delete “${d.title}” forever?`)) {
                      void deleteForever({ drawingId: d._id });
                    }
                  }}
                >
                  Delete forever
                </button>
              </>
            ) : (
              <button onClick={() => void trash({ drawingId: d._id })}>
                Move to trash
              </button>
            )}
          </li>
        ))}
      </ul>
      {status === "CanLoadMore" && (
        <button onClick={() => loadMore(30)}>Show more</button>
      )}
    </div>
  );
}
