import type {
  BinaryFileData,
  BinaryFiles,
  DataURL,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import type {
  ExcalidrawElement,
  FileId,
} from "@excalidraw/excalidraw/element/types";
import type { ConvexReactClient } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import type { DrawingAccess } from "./SceneSync";

const RETRY_MS = 5000;

function toDataURL(blob: Blob): Promise<DataURL> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as DataURL);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Uploads images added to the editor and downloads those added by others. */
export class ImageSync {
  /** Images that are on the server or on their way there. */
  private stored = new Set<string>();
  private downloading = new Set<string>();
  private disposed = false;

  constructor(
    private convex: ConvexReactClient,
    private access: DrawingAccess,
    private onRejected: (reason: string) => void,
  ) {}

  dispose() {
    this.disposed = true;
  }

  uploadNew(elements: readonly ExcalidrawElement[], files: BinaryFiles) {
    for (const e of elements) {
      if (e.type !== "image" || e.isDeleted || e.fileId === null) continue;
      const file = files[e.fileId];
      if (file === undefined || this.stored.has(file.id)) continue;
      this.stored.add(file.id);
      void this.upload(file);
    }
  }

  downloadNew(
    remote: FunctionReturnType<typeof api.files.list>,
    editor: ExcalidrawImperativeAPI,
  ) {
    for (const file of remote) {
      this.stored.add(file.fileId);
      if (
        editor.getFiles()[file.fileId] !== undefined ||
        this.downloading.has(file.fileId)
      ) {
        continue;
      }
      this.downloading.add(file.fileId);
      void this.download(file, editor);
    }
  }

  private async upload(file: BinaryFileData) {
    while (!this.disposed) {
      try {
        const blob = await (await fetch(file.dataURL)).blob();
        const url = await this.convex.mutation(
          api.files.generateUploadUrl,
          this.access,
        );
        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": file.mimeType },
          body: blob,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const { storageId } = await response.json();
        const result = await this.convex.mutation(api.files.save, {
          ...this.access,
          fileId: file.id,
          storageId,
        });
        if (!result.ok) this.onRejected(result.reason);
        return;
      } catch (error) {
        console.error("Uploading an image failed, trying again", error);
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
    }
  }

  private async download(
    file: FunctionReturnType<typeof api.files.list>[number],
    editor: ExcalidrawImperativeAPI,
  ) {
    while (!this.disposed) {
      try {
        const response = await fetch(file.url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const dataURL = await toDataURL(await response.blob());
        if (this.disposed) return;
        editor.addFiles([
          {
            id: file.fileId as FileId,
            mimeType: file.mimeType as BinaryFileData["mimeType"],
            dataURL,
            created: file.created,
          },
        ]);
        return;
      } catch (error) {
        console.error("Downloading an image failed, trying again", error);
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
    }
  }
}
