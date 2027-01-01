import { Component, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useMutation, useQuery } from "convex/react";
import { usePlayback } from "@convex-dev/batched-replay/react";
import type {
  Collaborator,
  ExcalidrawImperativeAPI,
  SocketId,
} from "@excalidraw/excalidraw/types";
import type { Infer } from "convex/values";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { vCursor } from "../convex/cursors";
import type { DrawingAccess } from "./sync/SceneSync";

type Cursor = Infer<typeof vCursor>;

const HEARTBEAT_MS = 10_000;

/** Shows this tab to the others. Returns the id they see it under. */
export function useHeartbeat(
  { drawingId, shareKey }: DrawingAccess,
  sessionId: string,
  guestName: string,
): Id<"presence"> | null {
  const heartbeat = useMutation(api.presence.heartbeat);
  const leave = useMutation(api.presence.leave);
  const [id, setId] = useState<Id<"presence"> | null>(null);

  useEffect(() => {
    const beat = () => {
      heartbeat({ drawingId, shareKey, sessionId, guestName }).then(
        setId,
        // Access was lost, or the next beat fixes it.
        () => {},
      );
    };
    beat();
    const timer = setInterval(beat, HEARTBEAT_MS);
    // Browsers slow down timers in the background, so come back right away.
    document.addEventListener("visibilitychange", beat);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", beat);
    };
  }, [heartbeat, drawingId, shareKey, sessionId, guestName]);

  useEffect(() => {
    const bye = () => void leave({ drawingId, sessionId });
    window.addEventListener("pagehide", bye);
    return () => {
      window.removeEventListener("pagehide", bye);
      bye();
    };
  }, [leave, drawingId, sessionId]);

  return id;
}

type Props = {
  access: DrawingAccess;
  cursorRoom: string;
  sessionId: string;
  selfId: Id<"presence">;
  editor: ExcalidrawImperativeAPI;
};

/**
 * Feeds the others' names, cursors and selections to the editor. Renders
 * nothing, but does so on every frame while cursors move, which is why it is a
 * component of its own.
 */
function CollaboratorsInner(props: Props) {
  const { access, cursorRoom, sessionId, selfId, editor } = props;
  const others = useQuery(api.presence.list, { ...access, sessionId });
  const { values: cursors } = usePlayback<Cursor>(api.cursors, {
    room: cursorRoom,
    self: selfId,
    interpolate: true,
  });

  useEffect(() => {
    const collaborators = new Map<SocketId, Collaborator>();
    for (const other of others ?? []) {
      const cursor = cursors.get(other.id);
      collaborators.set(other.id as string as SocketId, {
        id: other.id,
        username: other.name,
        selectedElementIds: Object.fromEntries(
          other.selectedElementIds.map((id) => [id, true as const]),
        ),
        ...(cursor && {
          pointer: { x: cursor.x, y: cursor.y, tool: cursor.tool },
          button: cursor.button,
        }),
      });
    }
    editor.updateScene({ collaborators });
  }, [others, cursors, editor]);

  return null;
}

/** Losing the cursors is no reason to lose the editor. */
class Optional extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function Collaborators(props: Props) {
  return (
    <Optional key={props.cursorRoom}>
      <CollaboratorsInner {...props} />
    </Optional>
  );
}
