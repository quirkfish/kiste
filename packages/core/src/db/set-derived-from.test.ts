// Provenance chain of a candidate set (ADR 0014, 0020): `provenance.derivedFrom` names the candidates a set came
// from.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman } from "../../test/humans.ts";
import { DERIVED_FROM_MAX } from "../index.ts";
import {
  addCandidates,
  createAgent,
  createAsset,
  createCandidateSet,
  createProject,
  type Db,
  getCandidateSet,
  listCandidateSets,
  moveAsset,
  openDb,
  registerBlob,
  updateAsset,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-set-derived-from-")), "data"));
});

const sha = (i: number) => i.toString(16).padStart(64, "0");

/** Project Moonbase, the agent `comfy-bot`, the humans Alex and Anna, a set "Anchor-Run" with `n` candidates of the agent. */
function seed(n = 5) {
  const project = createProject(db, { name: "Moonbase" });
  const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
  const alex = addHuman(db, "alex");
  const anna = addHuman(db, "anna");
  const set = createCandidateSet(db, { project: project.id, name: "Anchor-Run" });
  const inputs = Array.from({ length: n }, (_, k) => {
    registerBlob(db, { sha256: sha(k + 1), size: 100, mime: "image/png" });
    return { files: [{ path: `anchor_${k + 1}.png`, sha256: sha(k + 1), role: "main" as const }] };
  });
  addCandidates(db, set.id, inputs, bot.id);
  return { project, bot, alex, anna, set };
}

describe("Provenance chain: provenance.derivedFrom", () => {
  /** Another set in the project, with `n` candidates and possibly a provenance. */
  function run(project: string, name: string, n: number, provenance?: Record<string, unknown>) {
    const created = createCandidateSet(db, { project, name, provenance });
    const inputs = Array.from({ length: n }, (_, k) => {
      registerBlob(db, { sha256: sha(100 + k), size: 100, mime: "image/png" });
      return { files: [{ path: `x_${k}.png`, sha256: sha(100 + k), role: "main" as const }] };
    });
    if (n > 0) addCandidates(db, created.id, inputs);
    return created;
  }

  test("is checked and stored with the resolved set ID; the response returns the chain with the name", () => {
    const { project, set } = seed(3);
    const next = createCandidateSet(db, {
      project: project.id,
      name: "Anchor-Run 2",
      provenance: {
        tool: "comfyui",
        derivedFrom: [
          { ref: "moonbase/anchor-run", number: 3 },
          { ref: "moonbase/anchor-run", number: 1 },
        ],
      },
    });
    // Stored: the rest of the provenance stays, and each reference also carries the set's ID (the ref changes, the ID does not).
    expect(next.sharedProvenance).toEqual({
      tool: "comfyui",
      derivedFrom: [
        { ref: "moonbase/anchor-run", number: 3, set: set.id },
        { ref: "moonbase/anchor-run", number: 1, set: set.id },
      ],
    });
    expect(next.derivedFrom).toEqual([
      {
        assetId: set.id,
        ref: "moonbase/anchor-run",
        projectSlug: "moonbase",
        slug: "anchor-run",
        name: "Anchor-Run",
        number: 3,
      },
      {
        assetId: set.id,
        ref: "moonbase/anchor-run",
        projectSlug: "moonbase",
        slug: "anchor-run",
        name: "Anchor-Run",
        number: 1,
      },
    ]);
    expect(getCandidateSet(db, next.id).derivedFrom).toEqual(next.derivedFrom);
    // Every candidate of the follow-up set carries it along, like the rest of the shared provenance.
    registerBlob(db, { sha256: sha(900), size: 1, mime: "image/png" });
    const [candidate] = addCandidates(db, next.id, [
      { files: [{ path: "a.png", sha256: sha(900), role: "main" }] },
    ]);
    expect(candidate?.provenance.derivedFrom).toEqual(next.sharedProvenance?.derivedFrom);
  });

  test("without derivedFrom: no chain and the provenance stays as it was; an empty list is allowed", () => {
    const { project } = seed(1);
    const plain = createCandidateSet(db, {
      project: project.id,
      name: "Plain",
      provenance: { tool: "comfyui" },
    });
    expect(plain.sharedProvenance).toEqual({ tool: "comfyui" });
    expect(plain.derivedFrom).toEqual([]);
    const empty = createCandidateSet(db, {
      project: project.id,
      name: "Empty",
      provenance: { derivedFrom: [] },
    });
    expect([empty.sharedProvenance, empty.derivedFrom]).toEqual([{ derivedFrom: [] }, []]);
    expect(
      createCandidateSet(db, { project: project.id, name: "Without" }).sharedProvenance,
    ).toEqual({});
  });

  test("duplicate references count once; foreign keys and a sent ID do not count", () => {
    const { project, set } = seed(3);
    const other = run(project.id, "Other Run", 2);
    const next = createCandidateSet(db, {
      project: project.id,
      name: "Follow-up",
      provenance: {
        derivedFrom: [
          { ref: "moonbase/anchor-run", number: 2, note: "this one", set: other.id },
          { ref: "moonbase/anchor-run", number: 2 },
          { ref: "moonbase/other-run", number: 1 },
        ],
      },
    });
    expect(next.sharedProvenance?.derivedFrom).toEqual([
      { ref: "moonbase/anchor-run", number: 2, set: set.id },
      { ref: "moonbase/other-run", number: 1, set: other.id },
    ]);
  });

  test("chain over two steps: Run 1 → candidate 2 → Run 2 → candidate 1 → Run 3", () => {
    const { project, set: first } = seed(3);
    const second = run(project.id, "Run 2", 2, {
      derivedFrom: [{ ref: "moonbase/anchor-run", number: 2 }],
    });
    const third = run(project.id, "Run 3", 1, {
      derivedFrom: [{ ref: "moonbase/run-2", number: 1 }],
    });
    const chain = (id: string) =>
      getCandidateSet(db, id).derivedFrom.map((d) => [d.name, d.ref, d.number]);
    expect(chain(first.id)).toEqual([]);
    expect(chain(second.id)).toEqual([["Anchor-Run", "moonbase/anchor-run", 2]]);
    expect(chain(third.id)).toEqual([["Run 2", "moonbase/run-2", 1]]);
    // The list knows it too.
    expect(
      listCandidateSets(db, { project: "moonbase" }).items.map((s) => [
        s.name,
        s.derivedFrom.length,
      ]),
    ).toEqual([
      ["Run 3", 1],
      ["Run 2", 1],
      ["Anchor-Run", 0],
    ]);
  });

  test("a renamed set stays in the chain, with its current ref and name", () => {
    const { project, set } = seed(2);
    const next = run(project.id, "Follow-up", 1, {
      derivedFrom: [{ ref: "moonbase/anchor-run", number: 1 }],
    });
    updateAsset(db, set.id, { slug: "erster-run", name: "First Run" });
    expect(getCandidateSet(db, next.id).derivedFrom[0]).toMatchObject({
      assetId: set.id,
      ref: "moonbase/erster-run",
      name: "First Run",
      number: 1,
    });
  });

  test("a predecessor in another project (a set was moved) stays hidden until both are together again", () => {
    const { project, set } = seed(2);
    const next = run(project.id, "Follow-up", 1, {
      derivedFrom: [{ ref: "moonbase/anchor-run", number: 1 }],
    });
    const elsewhere = createProject(db, { name: "Elsewhere" });
    const chain = (id: string) => getCandidateSet(db, id).derivedFrom.map((d) => d.ref);

    // The project is the boundary of rights: the response never names the name and link of a set from another project.
    moveAsset(db, set.id, elsewhere.id);
    expect(chain(next.id)).toEqual([]);
    expect(
      listCandidateSets(db, { project: "moonbase" }).items.flatMap((s) => s.derivedFrom),
    ).toEqual([]);

    // Whoever moves both keeps the chain, with today's refs.
    moveAsset(db, next.id, elsewhere.id);
    expect(chain(next.id)).toEqual(["elsewhere/anchor-run"]);
  });

  test("a set with a free-form `derivedFrom` from before breaks nothing: no chain", () => {
    const { set } = seed(1);
    for (const old of ['"from the old run"', '[1, "x", null]', '[{"ref":"a/b","number":1}]']) {
      db.$client
        .prepare("UPDATE assets SET shared_provenance = ? WHERE id = ?")
        .run(`{"derivedFrom":${old}}`, set.id);
      expect(getCandidateSet(db, set.id).derivedFrom, old).toEqual([]);
    }
  });

  describe("Errors: 422, without a set being created", () => {
    const create = (project: string, derivedFrom: unknown) =>
      createCandidateSet(db, { project, name: "Follow-up", provenance: { derivedFrom } });
    const invalid = (message: RegExp) =>
      expect.objectContaining({ code: "invalid", message: expect.stringMatching(message) });
    const names = (project: string) => listCandidateSets(db, { project }).items.map((s) => s.name);

    test("no set, a normal asset, a set in another project and an unknown set: the same message", () => {
      const { project } = seed(2);
      createAsset(db, { project: project.id, name: "Anchor" });
      const other = createProject(db, { name: "Secret" });
      run(other.id, "Vault-Run", 1);
      for (const ref of [
        "moonbase/anchor",
        "secret/vault-run",
        "moonbase/does-not-exist",
        "unsinn",
      ]) {
        expect(() => create(project.id, [{ ref, number: 1 }]), ref).toThrow(
          invalid(new RegExp(`"${ref}".*is not a candidate set in this project`)),
        );
      }
      expect(names(project.id)).toEqual(["Anchor-Run"]);
    });

    test("a candidate the set does not have: the message names the valid numbers", () => {
      const { project } = seed(3);
      run(project.id, "Empty", 0);
      expect(() => create(project.id, [{ ref: "moonbase/anchor-run", number: 4 }])).toThrow(
        invalid(/"moonbase\/anchor-run" has no candidate 4; there are 1 to 3/),
      );
      expect(() => create(project.id, [{ ref: "moonbase/empty", number: 1 }])).toThrow(
        invalid(/"moonbase\/empty" has no candidates yet/),
      );
      // A valid reference does not save an invalid one: all or none.
      expect(() =>
        create(project.id, [
          { ref: "moonbase/anchor-run", number: 1 },
          { ref: "moonbase/anchor-run", number: 99 },
        ]),
      ).toThrow(invalid(/there are 1 to 3/));
      expect(names(project.id)).toEqual(["Empty", "Anchor-Run"]);
    });

    test("a wrong shape: no list, no object, no ref, no integer of at least 1, too many", () => {
      const { project } = seed(1);
      const ok = { ref: "moonbase/anchor-run", number: 1 };
      for (const bad of [
        "moonbase/anchor-run#1",
        { ref: ok.ref, number: 1 },
        [null],
        ["moonbase/anchor-run"],
        [{ number: 1 }],
        [{ ref: "", number: 1 }],
        [{ ref: ok.ref }],
        [{ ref: ok.ref, number: 0 }],
        [{ ref: ok.ref, number: -1 }],
        [{ ref: ok.ref, number: 1.5 }],
        [{ ref: ok.ref, number: "1" }],
        Array.from({ length: DERIVED_FROM_MAX + 1 }, () => ok),
      ]) {
        expect(() => create(project.id, bad), JSON.stringify(bad).slice(0, 60)).toThrow(
          invalid(/provenance\.derivedFrom: expected/),
        );
      }
      expect(names(project.id)).toEqual(["Anchor-Run"]);
    });

    test("the project of the new set must exist: not_found as before", () => {
      expect(() => create("does-not-exist", [])).toThrow(
        expect.objectContaining({ code: "not_found" }),
      );
    });
  });
});
