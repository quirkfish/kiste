import { COMMENTS_MAX_PAGE_SIZE } from "@kiste/core";
import { checksOf, checksSummary } from "@kiste/core/checks";
import type { Asset, CandidateSet, Comment, UserRef, Version } from "@quirkfish/kiste-api";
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
  writerNote,
} from "../format.ts";
import type { Command } from "./command.ts";

const handle = (user: UserRef | null) => (user ? `@${plain(user.handle)}` : "-");

/**
 * Favorite, pick, target, decision and raw-material flag of a set (ADR 0020, ADR 0021), as `GET /candidate-sets/{id}`
 * returns them.
 */
type SetChoice = Pick<
  CandidateSet,
  "derivedFrom" | "favorite" | "pick" | "target" | "decision" | "raw"
>;

const NO_CHOICE: SetChoice = {
  derivedFrom: [],
  favorite: null,
  pick: null,
  target: null,
  decision: null,
  raw: false,
};

/**
 * The lines about raw material, target, favorite, pick and decision of a set; empty where there is none of it. In a
 * raw-material set, a pick without a version in the target is not built yet (ADR 0021): after a decision
 * `decision.pick.version`, before it `target.version`. A target in another project hides both (`target` and
 * `decision.pick` are `null`); then the pick stays without an addition, as in MCP. Without a decision it is built there,
 * because only a built candidate can become the favorite in a raw-material set.
 */
function describeChoice(set: SetChoice): string[] {
  const lines: string[] = [];
  if (set.raw) {
    lines.push(
      "Raw:       yes, the agent builds the target's versions from the candidates (kiste set built)",
    );
  }
  if (set.target) {
    const version =
      set.target.version === null ? "" : `, version ${set.target.version} is the pick`;
    lines.push(`Target:    ${plain(set.target.ref)}${version}`);
  }
  if (set.favorite !== null) lines.push(`Favorite:  #${set.favorite} (the agent's)`);
  if (set.pick !== null) {
    const unbuilt =
      set.raw &&
      (set.decision ? set.decision.pick?.version === null : set.target?.version === null);
    lines.push(`Pick:      #${set.pick}${unbuilt ? " (not built yet)" : ""}`);
  }
  if (set.decision) {
    const kind = set.decision.kind === "picked" ? "picked" : "none fits";
    lines.push(
      `Decision:  ${kind}, by ${handle(set.decision.by)}, ${formatTime(set.decision.at)} UTC`,
    );
  }
  return lines;
}

function describeAsset(asset: Asset, set: SetChoice): string {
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
  if (set.derivedFrom.length > 0) {
    lines.push(`Derived from: ${formatDerivedFrom(set.derivedFrom)}`);
  }
  lines.push(...describeChoice(set));
  return lines.join("\n");
}

/** A version's self-check as "passed/total", e.g. `9/11`; `-` without checks. */
function checksCell(v: Version): string {
  const checks = checksOf(v.metadata);
  if (!checks) return "-";
  const { passed, total } = checksSummary(checks);
  return `${passed}/${total}`;
}

function describeVersions(asset: Asset, versions: Version[]): string {
  if (versions.length === 0) return "No versions.";
  // The CHECKS column only if a version has checks: otherwise it would be empty throughout.
  const withChecks = versions.some((v) => checksOf(v.metadata));
  const rows = versions.map((v) => {
    const main = v.files.find((f) => f.role === "main");
    return [
      // An asterisk: the current version.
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

/** Open threads: the root comment, its replies indented below it. */
function describeComments(comments: Comment[]): string {
  const roots = comments.filter((c) => c.parentId === null);
  if (roots.length === 0) return "No open comments.";
  // The location comes before the text, after author and time: so nobody takes it for part of the comment.
  const line = (c: Comment) =>
    `${handle(c.author)}${writerNote(c, c.system)}, ${formatTime(c.createdAt)}${c.anchor ? ` @ ${formatAnchor(c.anchor)}` : ""}: ${excerpt(c.body, 200)}`;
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
    "--derived-from) shows them in a line Derived from: space/run-1#3,#11 (Run 1), as --derived-from takes them.",
    "A set also shows its target (the asset its pick goes into, with the version of the pick there), the agent's",
    "favorite, the pick (the candidate that counts) and a human's decision, each only when there is one.",
    "A raw-material set (kiste set create --raw) has a line Raw: yes; there the agent builds the target's versions from",
    "the candidates, and a pick shows (not built yet) until the agent reports a version built from it (kiste set built).",
    "A thread that points to a spot of the version shows it after the time: @ x 0.61 · y 0.56 (image), @ 0:42-0:48 (audio,",
    "video), @ lines 12-14 (text), @ node Hull_Aft · x 1.24 y 0.31 z -0.4 m (3D model). Pixels and the marked text of such",
    "a thread are in kiste feedback (for your own versions) and in --json.",
    "With --json the output is {asset, versions, comments}, where comments are the open threads as the API returns",
    "them (a thread's replies follow it with parentId set). A candidate set with predecessors also has derivedFrom,",
    "one with a favorite, pick, target or decision also has those keys as the API returns them, a raw-material set",
    "also raw: true.",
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
    /** All open comments: the list comes page by page until `nextCursor` is missing. */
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
    /** All versions, oldest first: the route pages like the comments. */
    async function allVersions() {
      const items: Version[] = [];
      let cursor: string | undefined;
      do {
        const page = await call(
          server,
          client.api.GET("/assets/{id}/versions", {
            params: { path, query: { limit: 200, cursor } },
          }),
        );
        items.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      return items;
    }
    /**
     * Chain, favorite, pick, target and decision of a set: only `GET /candidate-sets/{id}` returns them (with one
     * candidate; we do not need the list).
     */
    async function choice(): Promise<SetChoice> {
      if (asset.kind !== "candidate_set") return NO_CHOICE;
      const set = await call(
        server,
        client.api.GET("/candidate-sets/{id}", { params: { path, query: { limit: 1 } } }),
      );
      return {
        derivedFrom: set.derivedFrom,
        favorite: set.favorite ?? null,
        pick: set.pick ?? null,
        target: set.target ?? null,
        decision: set.decision ?? null,
        // A server from before ADR 0021 does not know `raw`: then no set is raw material.
        raw: set.raw === true,
      };
    }
    const [versions, comments, set] = await Promise.all([allVersions(), openComments(), choice()]);
    const { derivedFrom } = set;

    const openThreads = comments.filter((c) => c.parentId === null).length;
    ctx.out.result(
      {
        asset,
        versions,
        comments,
        ...(derivedFrom.length > 0 ? { derivedFrom } : {}),
        ...(set.favorite !== null ? { favorite: set.favorite } : {}),
        ...(set.pick !== null ? { pick: set.pick } : {}),
        ...(set.target ? { target: set.target } : {}),
        ...(set.decision ? { decision: set.decision } : {}),
        ...(set.raw ? { raw: true } : {}),
      },
      [
        describeAsset(asset, set),
        "",
        `Versions (${versions.length}):`,
        describeVersions(asset, versions),
        "",
        `Open comments (${openThreads}):`,
        describeComments(comments),
      ].join("\n"),
    );
  },
};
