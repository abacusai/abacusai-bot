import fs from "fs";

/**
 * A file's one spelling, the same for every row and answer that names it:
 * symlinks resolved, and on Windows the long name and drive-letter case the
 * file system uses (realpathSync.native, not the JS walk, which keeps 8.3
 * names). A path that does not exist yet keeps the string it came with.
 */
export const canonicalPath = (location: string): string => {
  try {
    return fs.realpathSync.native(location);
  } catch {
    return location;
  }
};
