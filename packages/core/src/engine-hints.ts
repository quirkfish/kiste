// Game engine naming conventions for nodes whose mesh the engine does not draw (collision, occluder, navmesh). The 3D
// viewer hides such nodes with their children, and the model metrics do not count them: otherwise coincident collision
// shapes flicker through the model and the triangle count is too high. Browser-safe; server (`metadata.ts`) and web
// (`load-model.ts`) use the same rule.

/**
 * Godot 4 import hints as a suffix of the node name whose node keeps no visible mesh on import:
 * - `colonly`, `convcolonly`: collision only (StaticBody3D), the mesh is removed.
 * - `occonly`: occluder only (OccluderInstance3D), the mesh is removed.
 * - `navmesh`: becomes a NavigationRegion3D, the mesh is removed.
 * - `noimp`: the node and its children are not imported at all.
 * Visible are `col`, `convcol` (mesh *and* collision), `occ` (mesh and occluder), `rigid`, `vehicle`, `wheel`.
 *
 * How Godot compares (`_teststr` in `editor/import/3d/resource_importer_scene.cpp`, Godot 4.x): case-insensitive;
 * trailing digits, spaces and `_` are cut off (Blender appends `.001` to duplicates, Godot turns the dot into `_`;
 * hence `.` here too); then `-hint` or `_hint` at the end or `$hint` anywhere in the name counts.
 * Sources: https://docs.godotengine.org/en/stable/tutorials/assets_pipeline/importing_3d_scenes/node_type_customization.html
 * and https://github.com/godotengine/godot/blob/master/editor/import/3d/resource_importer_scene.cpp
 */
const GODOT_HIDDEN_HINTS = ["colonly", "convcolonly", "occonly", "navmesh", "noimp"] as const;

/**
 * Unreal Engine, prefix + name of the visible mesh (optional `_NN`): `UCX_` (convex), `UBX_` (box), `USP_` (sphere),
 * `UCP_` (capsule). These are pure collision shapes; Unreal does not draw them. Case-insensitive; a name must follow
 * the prefix.
 * Source: https://dev.epicgames.com/documentation/en-us/unreal-engine/fbx-static-mesh-pipeline-in-unreal-engine
 * (section "Collision").
 */
const UNREAL_COLLISION = /^(UCX|UBX|USP|UCP)_./i;

/**
 * Longer names are never a hint. The names come from uploaded files and are checked synchronously on the server: the
 * limit keeps the check of each name short, however long it is.
 */
export const MAX_HINT_NAME_LENGTH = 256;

/** Digits, spaces and control characters, `_` and `.`: what Godot (plus `.`) cuts off at the end of a name. */
const isTrailing = (code: number) =>
  code <= 32 || (code >= 48 && code <= 57) || code === 95 || code === 46;

/** Is a node of this name one that Godot or Unreal does not draw (collision, occluder, navmesh, not imported)? */
export function isHiddenByEngine(name: string): boolean {
  if (name.length > MAX_HINT_NAME_LENGTH) return false;
  if (UNREAL_COLLISION.test(name)) return true;
  const lower = name.toLowerCase();
  // From the end instead of a regex like /[\d\s_.]+$/: that would take quadratic time on long runs of such characters.
  let end = lower.length;
  while (end > 0 && isTrailing(lower.charCodeAt(end - 1))) end--;
  const trimmed = lower.slice(0, end);
  return GODOT_HIDDEN_HINTS.some(
    (hint) =>
      lower.includes(`$${hint}`) || trimmed.endsWith(`-${hint}`) || trimmed.endsWith(`_${hint}`),
  );
}
