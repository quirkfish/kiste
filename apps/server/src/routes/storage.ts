// Storage usage per project and in total (ADR 0036).
import { readdir, stat, statfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createRoute, z } from "@hono/zod-openapi";
import {
  blobTotals,
  type Db,
  getProject,
  type ProjectStorage,
  projectStorage,
} from "@kiste/core/db";
import { adminOnly } from "../access.ts";
import { createRouter, errorResponses, json } from "../openapi.ts";

const Bytes = z.number().int().nonnegative();

const ProjectStorageSchema = z
  .object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    archivedAt: z.string().nullable(),
    assets: z.number().int(),
    files: z.number().int(),
    inUseBytes: Bytes,
    inTrashBytes: Bytes,
  })
  .openapi("ProjectStorage", {
    description:
      "What a project's files take (ADR 0036): every distinct blob its versions reference (main and extra files, renditions, candidates; archived assets included) counted once within the project. `inUseBytes`: blobs an asset outside the trash references; `inTrashBytes`: blobs only assets in the trash reference, which go after `KISTE_TRASH_DAYS` unless another project uses them too. A blob shared by two projects counts in both, so the projects do not add up to the total. `assets`: normal assets outside the trash; `files`: distinct blobs.",
  });

const StorageTotalSchema = z
  .object({
    bytes: Bytes,
    blobs: z.object({
      files: z.number().int(),
      bytes: Bytes,
      referencedFiles: z.number().int(),
      referencedBytes: Bytes,
      unreferencedFiles: z.number().int(),
      unreferencedBytes: Bytes,
    }),
    uploadsBytes: Bytes,
    databaseBytes: Bytes,
    volume: z.object({ freeBytes: Bytes, sizeBytes: Bytes }).nullable(),
  })
  .openapi("StorageTotal", {
    description:
      "What the data directory holds (ADR 0036): `blobs` every stored file once according to the database (`unreferenced*`: uploaded but attached to no version), `uploadsBytes` unfinished resumable uploads and interrupted writes, `databaseBytes` `kiste.db` with `-wal` and `-shm`; `bytes` their sum. `volume`: free and total space of the file system the data directory is on, `null` if the system does not tell. Files on disk whose row is gone (a failed delete) are not counted.",
  });

const toDto = (row: ProjectStorage): z.infer<typeof ProjectStorageSchema> => ({
  ...row,
  archivedAt: row.archivedAt?.toISOString() ?? null,
});

/** Total size of the files below `dir`; a missing directory is empty. */
async function sizeOfDir(dir: string): Promise<number> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true, recursive: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw err;
  }
  let total = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    total += await fileSize(join(entry.parentPath, entry.name));
  }
  return total;
}

async function fileSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    // Gone between listing and stat (an upload finished, a checkpoint removed the WAL).
    return 0;
  }
}

async function volumeOf(dir: string) {
  try {
    const fs = await statfs(dir);
    return { freeBytes: fs.bavail * fs.bsize, sizeBytes: fs.blocks * fs.bsize };
  } catch {
    return null;
  }
}

const tags = ["Storage"];

export function storageRoutes(db: Db, uploadDir: string) {
  const router = createRouter();
  // The layout of the data directory (`openDb`, `createLocalBlobStore`): the database file's directory.
  const dbFile = db.$client.name;
  const dataDir = dirname(dbFile);

  router.openapi(
    createRoute({
      method: "get",
      path: "/storage",
      tags,
      summary: "Storage per project and in total",
      description:
        "Global admins only (admin sign-in or admin token; any other sign-in 403 `admin_required`, an API token 403 `token_not_allowed`). All projects, archived ones included, sorted by name, and the total of the data directory.",
      middleware: [adminOnly] as const,
      responses: {
        200: json(
          z.object({ total: StorageTotalSchema, projects: z.array(ProjectStorageSchema) }),
          "Usage",
        ),
        ...errorResponses(),
      },
    }),
    async (c) => {
      const projects = projectStorage(db).map(toDto);
      const blobs = blobTotals(db);
      const [uploads, tmp, database, volume] = await Promise.all([
        sizeOfDir(uploadDir),
        sizeOfDir(join(dataDir, "blobs", ".tmp")),
        Promise.all(["", "-wal", "-shm"].map((suffix) => fileSize(`${dbFile}${suffix}`))),
        volumeOf(dataDir),
      ]);
      const uploadsBytes = uploads + tmp;
      const databaseBytes = database.reduce((a, b) => a + b, 0);
      return c.json(
        {
          total: {
            bytes: blobs.bytes + uploadsBytes + databaseBytes,
            blobs,
            uploadsBytes,
            databaseBytes,
            volume,
          },
          projects,
        },
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/projects/{project}/storage",
      tags,
      summary: "Storage of one project",
      description:
        "From project admin, only when signed in or with the admin token (an API token gets 403 `token_not_allowed`).",
      request: {
        params: z.object({
          project: z
            .string()
            .openapi({ param: { name: "project", in: "path" }, description: "ID or slug" }),
        }),
      },
      responses: { 200: json(ProjectStorageSchema, "Usage"), ...errorResponses(404) },
    }),
    (c) => {
      const project = getProject(db, c.req.valid("param").project);
      const [row] = projectStorage(db, project.id);
      if (!row) throw new Error(`Project ${project.id} has no storage row`);
      return c.json(toDto(row), 200);
    },
  );

  return router;
}
