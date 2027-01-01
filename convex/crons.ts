import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.daily(
  "purge trash",
  { hourUTC: 3, minuteUTC: 0 },
  internal.maintenance.purgeTrash,
);
crons.daily(
  "prune tombstones",
  { hourUTC: 3, minuteUTC: 15 },
  internal.maintenance.pruneTombstones,
);
crons.daily(
  "remove orphaned uploads",
  { hourUTC: 3, minuteUTC: 30 },
  internal.maintenance.removeOrphanedUploads,
  {},
);

export default crons;
