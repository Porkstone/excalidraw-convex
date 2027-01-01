import type { Doc } from "./_generated/dataModel";

// A Convex function may read 16 MiB. Elements are up to 1 MiB each, so a count
// alone can't keep a batch within that.
const MAX_BATCH_CHARS = 4_000_000;

/** Reads elements in order until either limit is reached; always at least one. */
export async function takeWithin(
  elements: AsyncIterable<Doc<"elements">>,
  maxDocs: number,
): Promise<{ docs: Doc<"elements">[]; hasMore: boolean }> {
  const docs: Doc<"elements">[] = [];
  let chars = 0;
  for await (const doc of elements) {
    if (docs.length >= maxDocs || chars >= MAX_BATCH_CHARS) {
      return { docs, hasMore: true };
    }
    docs.push(doc);
    chars += doc.data.length;
  }
  return { docs, hasMore: false };
}
