import type { Asset, CandidateSet, Comment, UserRef, Version } from "@kiste/api";
import { COMMENTS_MAX_PAGE_SIZE } from "@kiste/core";
import { checksOf, checksSummary } from "@kiste/core/checks";
import { parseRef, resolveAsset } from "../assets.ts";
import { call, createApiClient, resolveConnection } from "../connection.ts";
import { usageError } from "../errors.ts";
import {
  excerpt,
  formatAnchor,
  formatDerivedFrom,
  formatSize,
  formatTime,
  plain,
  renderTable,
} from "../format.ts";
import type { Command } from "./command.ts";

const handle = (user: UserRef | null) => (user ? `@${plain(user.handle)}` : "-");

function describeAsset(asset: Asset, derivedFrom: CandidateSet["derivedFrom"]): string {
  const lines = [
    `${plain(asset.ref)}  ${plain(asset.name)}`,
    `Kind:      ${asset.kind === "candidate_set" ? "candidate set (its versions are the candidates)" : `asset, ${plain(asset.type)}`}`,
    `Status:    ${asset.status && asset.currentVersion !== null ? `${plain(asset.status)} (version ${asset.currentVersion})` : "-"}`,
    `Tags:      ${asset.tags.length > 0 ? plain(asset.tags.join(", ")) : "-"}`,
    `Created:   ${formatTime(asset.createdAt)} UTC`,
    `Updated:   ${formatTime(asset.updatedAt)} UTC`,
  ];
  if (asset.archivedAt) lines.push(`Archived:  ${formatTime(asset.archivedAt)} UTC`);
  if (asset.description) lines.push(`About:     ${excerpt(asset.description, 200)}`);
  if (derivedFrom.length > 0) lines.push(`Derived from: ${formatDerivedFrom(derivedFrom)}`);
  return lines.join("\n");
}

/** Selbstprüfung einer Version als „bestanden/gesamt“, z. B. `9/11`; `-` ohne Checks. */
function checksCell(v: Version): string {
  const checks = checksOf(v.metadata);
  if (!checks) return "-";
  const { passed, total } = checksSummary(checks);
  return `${passed}/${total}`;
}

function describeVersions(asset: Asset, versions: Version[]): string {
  if (versions.length === 0) return "No versions.";
  // Die Spalte CHECKS nur, wenn eine Version Checks hat: Sonst wäre sie durchweg leer.
  const withChecks = versions.some((v) => checksOf(v.metadata));
  const rows = versions.map((v) => {
    const main = v.files.find((f) => f.role === "main");
    return [
      // Ein Stern: die aktuelle Version.
      `v${v.number}${v.number === asset.currentVersion ? "*" : ""}`,
      v.status,
      ...(withChecks ? [checksCell(v)] : []),
      main ? main.path : "-",
      main ? formatSize(main.size) : "-",
      handle(v.creator),
      formatTime(v.createdAt),
      excerpt(v.note, 60),
    ];
  });
  const header = ["VERSION", "STATUS", ...(withChecks ? ["CHECKS"] : []), "FILE", "SIZE", "BY"];
  return renderTable([...header, "CREATED (UTC)", "NOTE"], rows);
}

/** Offene Threads: der Wurzelkommentar, darunter seine Antworten eingerückt. */
function describeComments(comments: Comment[]): string {
  const roots = comments.filter((c) => c.parentId === null);
  if (roots.length === 0) return "No open comments.";
  // Der Ort steht vor dem Text, nach Autor und Zeit: So hält ihn niemand für einen Teil des Kommentars.
  const line = (c: Comment) =>
    `${handle(c.author)}, ${formatTime(c.createdAt)}${c.anchor ? ` @ ${formatAnchor(c.anchor)}` : ""}: ${excerpt(c.body, 200)}`;
  return roots
    .flatMap((root) => [
      `  v${root.version}  ${line(root)}`,
      ...comments.filter((c) => c.parentId === root.id).map((reply) => `        ${line(reply)}`),
    ])
    .join("\n");
}

export const show: Command = {
  name: "show",
  summary: "Show an asset with its versions and open comments",
  usage: "show <project/asset>",
  details: [
    "Shows the asset, all its versions (the current one marked with *) and the open comment threads.",
    "If a version carries self-checks (metadata.checks), the column CHECKS shows passed/total per version, e.g. 9/11.",
    "Also works for a candidate set; its versions are the candidates. A set that follows from others (kiste set create",
    "--derived-from) shows them in a line Derived from: space/lauf-1#3,#11 (Lauf 1), as --derived-from takes them.",
    "A thread that points to a spot of the version shows it after the time: @ x 0.61 · y 0.56 (image), @ 0:42-0:48 (audio,",
    "video), @ lines 12-14 (text), @ node Hull_Aft · x 1.24 y 0.31 z -0.4 m (3D model). Pixels and the marked text of such",
    "a thread are in kiste feedback (for your own versions) and in --json.",
    "With --json the output is {asset, versions, comments}, where comments are the open threads as the API returns",
    "them (a thread's replies follow it with parentId set). A candidate set with predecessors also has derivedFrom.",
  ].join("\n"),
  async run(ctx, { positionals }) {
    if (positionals.length !== 1) {
      throw usageError("show takes exactly one argument: the asset (project/asset).");
    }
    const ref = parseRef(positionals[0]);
    const connection = await resolveConnection(ctx);
    const { server } = connection;
    const client = createApiClient(ctx, connection);

    const asset = await resolveAsset(server, client, ref);
    const path = { id: asset.id };
    /** Alle offenen Kommentare: Die Liste kommt seitenweise, bis `nextCursor` fehlt. */
    async function openComments() {
      const items: Comment[] = [];
      let cursor: string | undefined;
      do {
        const page = await call(
          server,
          client.api.GET("/assets/{id}/comments", {
            params: { path, query: { state: "open", limit: COMMENTS_MAX_PAGE_SIZE, cursor } },
          }),
        );
        items.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      return items;
    }
    /** Die Kette eines Sets: Nur `GET /candidate-sets/{id}` liefert sie (mit einem Kandidaten, die Liste brauchen wir nicht). */
    async function chain(): Promise<CandidateSet["derivedFrom"]> {
      if (asset.kind !== "candidate_set") return [];
      const set = await call(
        server,
        client.api.GET("/candidate-sets/{id}", { params: { path, query: { limit: 1 } } }),
      );
      return set.derivedFrom;
    }
    const [versions, comments, derivedFrom] = await Promise.all([
      call(server, client.api.GET("/assets/{id}/versions", { params: { path } })),
      openComments(),
      chain(),
    ]);

    const openThreads = comments.filter((c) => c.parentId === null).length;
    ctx.out.result(
      {
        asset,
        versions: versions.items,
        comments,
        ...(derivedFrom.length > 0 ? { derivedFrom } : {}),
      },
      [
        describeAsset(asset, derivedFrom),
        "",
        `Versions (${versions.items.length}):`,
        describeVersions(asset, versions.items),
        "",
        `Open comments (${openThreads}):`,
        describeComments(comments),
      ].join("\n"),
    );
  },
};
