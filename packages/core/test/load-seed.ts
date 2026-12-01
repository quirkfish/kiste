// Load seed for N-3 measurements with project filters: the same amounts as the other N-3 tests (100,000 versions,
// 10,000 comments, 50 candidate sets), but spread round-robin across many projects, so that a project list with 1, 12
// or 600 entries selects different numbers of rows. Raw SQL in one transaction, otherwise building it takes minutes.
import { type Db, rebuildSearchIndex, searchPromptOf } from "../src/db/index.ts";

export type LoadSeed = {
  /** Project IDs in order: `projectIds[k]` has the assets `i` with `i % projects === k` and the set `k`. */
  projectIds: string[];
  human: { id: string; handle: string };
  agent: { id: string; handle: string };
};

export const LOAD_ASSETS = 24_500;
export const LOAD_SETS = 50;
const VERSIONS_PER_ASSET = 4;
const CANDIDATES_PER_SET = 40;

const WORDS = [
  "orange",
  "rusty",
  "spaceship",
  "cabin",
  "forest",
  "hull",
  "anchor",
  "robot",
  "castle",
  "dragon",
];

/** Project ID for an index; sorts like the index. */
export const loadProjectId = (k: number) => `p${String(k).padStart(4, "0")}`;
export const loadAssetId = (i: number) => `a${String(i).padStart(6, "0")}`;

/**
 * Creates `projects` projects (at least 50, one per set), 24,500 assets with 4 versions each (asset `i` in project
 * `i % projects`), 50 candidate sets with 40 candidates each (set `k` in project `k`), 100,000 versions in total;
 * 10,000 comments, 40 tags, the search index; one human (`alex`) and one agent (`comfy-bot`).
 *
 * So that the inbox and open feedback have work: the versions come from the agent, only every seventh asset's from the
 * human (unless it is in review). On every twelfth asset the agent's current version is in review, on every tenth
 * (`i % 10 === 3`) the human rejected it, on every fifth (`i % 5 === 1`) approved it. Every fifth asset has a thread of
 * a comment and a reply; it is open on every twenty-fifth, resolved otherwise. The human writes the root, except on
 * every thirty-fifth asset, where the agent writes it and mentions the human. On every fourth set (`k % 4 === 3`) the
 * human decided "none fits" (ADR 0020), without a follow-up set; the others wait for them. Each set has two threads of
 * the human on candidates, one of them open.
 *
 * The seed checks the amounts itself and throws if they are wrong.
 */
export function seedLoad(db: Db, options: { projects: number }): LoadSeed {
  const raw = db.$client;
  const projectCount = options.projects;
  if (projectCount < LOAD_SETS) throw new Error(`at least ${LOAD_SETS} projects`);
  const human = { id: "u-alex", handle: "alex" };
  const agent = { id: "u-comfy-bot", handle: "comfy-bot" };
  const projectIds = Array.from({ length: projectCount }, (_, k) => loadProjectId(k));
  const now = Date.now();

  raw.transaction(() => {
    const insUser = raw.prepare(
      "INSERT INTO users (id, handle, name, kind, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    insUser.run(human.id, human.handle, "Alex", "human", now);
    insUser.run(agent.id, agent.handle, "ComfyUI Bot", "agent", now);

    const insProject = raw.prepare(
      "INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    );
    for (const [k, id] of projectIds.entries()) {
      insProject.run(id, id, `Project ${String(k).padStart(4, "0")}`, now, now);
    }

    const insTag = raw.prepare("INSERT INTO tags (id, name) VALUES (?, ?)");
    for (let t = 0; t < 40; t++) insTag.run(`t${t}`, `style/variant-${t}`);

    const insAsset = raw.prepare(
      "INSERT INTO assets (id, project_id, slug, name, description, type, type_auto, kind, created_at, updated_at) VALUES (?, ?, ?, ?, '', ?, 1, ?, ?, ?)",
    );
    const insVersion = raw.prepare(
      "INSERT INTO versions (id, asset_id, number, note, status, metadata, provenance, search_prompt, created_by, created_at) VALUES (?, ?, ?, '', ?, ?, '{}', ?, ?, ?)",
    );
    const setCurrent = raw.prepare("UPDATE assets SET current_version_id = ? WHERE id = ?");
    const insAssetTag = raw.prepare("INSERT INTO asset_tags (asset_id, tag_id) VALUES (?, ?)");
    const insComment = raw.prepare(
      "INSERT INTO comments (id, asset_id, version_id, parent_id, author_id, body, state, resolved_by, resolved_at, resolved_in_version_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const insMention = raw.prepare(
      "INSERT INTO comment_mentions (comment_id, user_id) VALUES (?, ?)",
    );
    const insChange = raw.prepare(
      "INSERT INTO status_changes (id, version_id, asset_id, from_status, to_status, reason, actor_id, created_at) VALUES (?, ?, ?, 'draft', ?, ?, ?, ?)",
    );
    const metadataOf = (prompt: string) => {
      const metadata = { auto: { generator: { tool: "comfyui", prompt } } };
      return { json: JSON.stringify(metadata), prompt: searchPromptOf(metadata, {}) };
    };
    /** A thread of a root and a reply on a version; the replier resolved it. */
    const thread = (
      id: string,
      assetId: string,
      versionId: string,
      author: string,
      replier: string,
      open: boolean,
      at: number,
    ) => {
      insComment.run(
        id,
        assetId,
        versionId,
        null,
        author,
        `please make the ${WORDS[at % 10]} brighter`,
        open ? "open" : "resolved",
        open ? null : replier,
        open ? null : at + 1,
        open ? null : versionId,
        at,
      );
      insComment.run(`${id}r`, assetId, versionId, id, replier, "ok", null, null, null, null, at);
    };

    for (let i = 0; i < LOAD_ASSETS; i++) {
      const id = loadAssetId(i);
      const at = now - i * 1000;
      insAsset.run(
        id,
        projectIds[i % projectCount],
        id,
        `Asset ${i}`,
        i % 3 ? "image" : "model",
        "asset",
        at,
        now - i * 500,
      );
      const status =
        i % 12 === 0 ? "review" : i % 10 === 3 ? "rejected" : i % 5 === 1 ? "approved" : "draft";
      const creator = i % 7 === 0 && status !== "review" ? human.id : agent.id;
      for (let n = 1; n <= VERSIONS_PER_ASSET; n++) {
        const { json, prompt } = metadataOf(`${WORDS[(i + n) % 10]} ${WORDS[(i * 7 + n) % 10]}`);
        const own = n === VERSIONS_PER_ASSET ? status : "draft";
        insVersion.run(`${id}v${n}`, id, n, own, json, prompt, creator, at);
      }
      const current = `${id}v${VERSIONS_PER_ASSET}`;
      setCurrent.run(current, id);
      if (status === "review") insChange.run(`${id}s`, current, id, "review", null, creator, at);
      if (status === "rejected") {
        insChange.run(`${id}s`, current, id, "rejected", "too dark", human.id, at);
      }
      if (status === "approved")
        insChange.run(`${id}s`, current, id, "approved", null, human.id, at);
      // Tags across the projects, so that every project has several.
      insAssetTag.run(id, `t${Math.floor(i / 7) % 40}`);
      if (i % 5 === 0) {
        const mention = i % 35 === 0;
        const author = mention ? agent.id : human.id;
        thread(`${id}c`, id, current, author, mention ? human.id : agent.id, i % 25 === 0, at);
        if (mention) insMention.run(`${id}c`, human.id);
      }
    }

    const insSet = raw.prepare(
      "INSERT INTO assets (id, project_id, slug, name, description, type, type_auto, kind, shared_provenance, created_at, updated_at) VALUES (?, ?, ?, ?, '', 'image', 1, 'candidate_set', '{}', ?, ?)",
    );
    const insCandidate = raw.prepare("INSERT INTO candidates (version_id) VALUES (?)");
    const decide = raw.prepare(
      `UPDATE assets SET set_outcome = 'none', set_outcome_reasons = '["style"]', set_outcome_note = '',
         set_outcome_by = ?, set_outcome_at = ? WHERE id = ?`,
    );
    for (let k = 0; k < LOAD_SETS; k++) {
      const id = `s${String(k).padStart(6, "0")}`;
      const at = now - k * 1000;
      insSet.run(id, projectIds[k], id, `Run ${k}`, at, now - k * 500);
      for (let n = 1; n <= CANDIDATES_PER_SET; n++) {
        const { json, prompt } = metadataOf(`${WORDS[(k + n) % 10]} airship`);
        insVersion.run(`${id}v${n}`, id, n, "draft", json, prompt, agent.id, at);
        insCandidate.run(`${id}v${n}`);
      }
      if (k % 4 === 3) decide.run(human.id, at + 1, id);
      setCurrent.run(`${id}v${CANDIDATES_PER_SET}`, id);
      for (const n of [5, 25])
        thread(`${id}c${n}`, id, `${id}v${n}`, human.id, agent.id, n === 5, at);
    }
  })();
  rebuildSearchIndex(db);

  const count = (table: string) =>
    (raw.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  const expected = { versions: 100_000, comments: 10_000, projects: projectCount };
  for (const [table, n] of Object.entries(expected)) {
    const actual = count(table);
    if (actual !== n) throw new Error(`Seed: ${table} ${actual} instead of ${n}`);
  }
  return { projectIds, human, agent };
}
