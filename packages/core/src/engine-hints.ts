// Namenskonventionen der Game-Engines für Knoten, deren Mesh die Engine nicht zeichnet (Kollision, Occluder, Navmesh).
// Der 3D-Viewer blendet solche Knoten samt Kindern aus, und die Modell-Kennzahlen zählen sie nicht mit (#272): Sonst
// flimmern deckungsgleiche Kollisionsformen durch das Modell, und die Dreieckszahl ist zu hoch. Browserfest; Server
// (`metadata.ts`) und Web (`load-model.ts`) nutzen dieselbe Regel.

/**
 * Godot 4, Import-Hints als Suffix des Knotennamens, deren Knoten beim Import kein sichtbares Mesh behält:
 * - `colonly`, `convcolonly`: nur Kollision (StaticBody3D), das Mesh wird entfernt.
 * - `occonly`: nur Occluder (OccluderInstance3D), das Mesh wird entfernt.
 * - `navmesh`: wird zur NavigationRegion3D, das Mesh wird entfernt.
 * - `noimp`: der Knoten wird samt Kindern gar nicht importiert.
 * Sichtbar bleiben `col`, `convcol` (Mesh *und* Kollision), `occ` (Mesh und Occluder), `rigid`, `vehicle`, `wheel`.
 *
 * Wie Godot vergleicht (`_teststr` in `editor/import/3d/resource_importer_scene.cpp`, Godot 4.x): Groß/Klein egal;
 * am Ende abgeschnitten werden Ziffern, Leerzeichen und `_` (Blender hängt bei Duplikaten `.001` an, Godot macht aus
 * dem Punkt einen `_`; darum hier auch `.`); dann gilt `-hint` oder `_hint` am Ende oder `$hint` irgendwo im Namen.
 * Quellen: https://docs.godotengine.org/en/stable/tutorials/assets_pipeline/importing_3d_scenes/node_type_customization.html
 * und https://github.com/godotengine/godot/blob/master/editor/import/3d/resource_importer_scene.cpp
 */
const GODOT_HIDDEN_HINTS = ["colonly", "convcolonly", "occonly", "navmesh", "noimp"] as const;

/**
 * Unreal Engine, Präfix + Name des sichtbaren Meshes (optional `_NN`): `UCX_` (konvex), `UBX_` (Quader), `USP_` (Kugel),
 * `UCP_` (Kapsel). Das sind reine Kollisionsformen, Unreal zeichnet sie nicht. Groß/Klein ist hier egal; nach dem
 * Präfix muss ein Name folgen.
 * Quelle: https://dev.epicgames.com/documentation/en-us/unreal-engine/fbx-static-mesh-pipeline-in-unreal-engine
 * (Abschnitt „Collision“).
 */
const UNREAL_COLLISION = /^(UCX|UBX|USP|UCP)_./i;

/**
 * Längere Namen sind nie ein Hinweis. Die Namen stammen aus hochgeladenen Dateien und werden auf dem Server synchron
 * geprüft: Die Grenze hält die Prüfung jedes Namens kurz, egal wie lang er ist.
 */
export const MAX_HINT_NAME_LENGTH = 256;

/** Ziffern, Leerzeichen und Steuerzeichen, `_` und `.`: Was Godot (plus `.`) am Ende eines Namens abschneidet. */
const isTrailing = (code: number) =>
  code <= 32 || (code >= 48 && code <= 57) || code === 95 || code === 46;

/** Ist ein Knoten dieses Namens einer, den Godot oder Unreal nicht zeichnet (Kollision, Occluder, Navmesh, nicht importiert)? */
export function isHiddenByEngine(name: string): boolean {
  if (name.length > MAX_HINT_NAME_LENGTH) return false;
  if (UNREAL_COLLISION.test(name)) return true;
  const lower = name.toLowerCase();
  // Von hinten statt mit einem Regex wie /[\d\s_.]+$/: Der bräuchte bei langen Folgen solcher Zeichen quadratisch Zeit.
  let end = lower.length;
  while (end > 0 && isTrailing(lower.charCodeAt(end - 1))) end--;
  const trimmed = lower.slice(0, end);
  return GODOT_HIDDEN_HINTS.some(
    (hint) =>
      lower.includes(`$${hint}`) || trimmed.endsWith(`-${hint}`) || trimmed.endsWith(`_${hint}`),
  );
}
