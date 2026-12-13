// Voice cloning reference clips on disk, in tts-clone-references. routes/tts.routes.ts uploads, serves and deletes
// them, and reads one into a provider request when a line is spoken with the cloned voice.
import { createWriteStream } from "node:fs";
import { mkdir, readFile, stat, unlink } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import { DATA_DIR } from "../utils/data-dir.js";
import { assertInsideDir, sanitizePathFilename } from "../utils/security.js";
import { newId } from "../utils/id-generator.js";
import { dataPath } from "./data-layout.js";

export const TTS_CLONE_REFERENCE_ROOT = dataPath(DATA_DIR, "ttsCloneReferences");

const CLONE_REFERENCE_MIME_BY_EXT: Record<string, string> = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".webm": "audio/webm",
};
const CLONE_REFERENCE_ALLOWED_EXTS = new Set(Object.keys(CLONE_REFERENCE_MIME_BY_EXT));

export class CloneReferenceError extends Error {}

function cloneReferenceMime(filePath: string): string {
  return CLONE_REFERENCE_MIME_BY_EXT[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

/** The saved clip's path, or a CloneReferenceError for a name that is not a plain file inside the folder. */
function cloneReferencePath(filename: string): string {
  try {
    return assertInsideDir(TTS_CLONE_REFERENCE_ROOT, join(TTS_CLONE_REFERENCE_ROOT, sanitizePathFilename(filename)));
  } catch {
    throw new CloneReferenceError("Invalid path");
  }
}

/**
 * Saves an uploaded clip under a new name and returns that name. `isTruncated` is asked after the upload ends, since
 * the size limit only shows once the stream is read; a truncated or unreadable upload leaves no file behind.
 */
export async function saveCloneReferenceUpload(
  file: Readable,
  originalName: string,
  isTruncated: () => boolean,
): Promise<string> {
  let ext: string;
  try {
    ext = extname(sanitizePathFilename(originalName, CLONE_REFERENCE_ALLOWED_EXTS));
  } catch {
    throw new CloneReferenceError("Unsupported file type. Use WAV, MP3, OGG, FLAC, M4A, or WebM.");
  }
  await mkdir(TTS_CLONE_REFERENCE_ROOT, { recursive: true });
  const filename = `${newId()}${ext}`;
  const filePath = cloneReferencePath(filename);
  try {
    await pipeline(file, createWriteStream(filePath));
  } catch {
    await unlink(filePath).catch(() => undefined);
    throw new CloneReferenceError("Failed to read uploaded reference clip.");
  }
  if (isTruncated()) {
    await unlink(filePath).catch(() => undefined);
    throw new CloneReferenceError("Reference clip is too large (max 25 MB).");
  }
  return filename;
}

/** The saved clip's bytes, type and file name, or null when it is gone or the name is not valid. */
export async function readCloneReference(
  filename: string,
): Promise<{ bytes: Buffer; mime: string; name: string } | null> {
  try {
    const filePath = cloneReferencePath(filename);
    return { bytes: await readFile(filePath), mime: cloneReferenceMime(filePath), name: basename(filePath) };
  } catch {
    return null;
  }
}

/** Where a saved clip can be served from: its name inside TTS_CLONE_REFERENCE_ROOT and its type, or null. */
export async function locateCloneReference(filename: string): Promise<{ name: string; mime: string } | null> {
  const filePath = cloneReferencePath(filename);
  const found = await stat(filePath).catch(() => null);
  return found?.isFile() ? { name: basename(filePath), mime: cloneReferenceMime(filePath) } : null;
}

export async function deleteCloneReference(filename: string): Promise<void> {
  await unlink(cloneReferencePath(filename)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}
