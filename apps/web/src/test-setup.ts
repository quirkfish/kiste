// Der erste Test einer Datei lädt die Routen-Chunks kalt (autoCodeSplitting); auf dem CI-Runner
// reicht das Standard-Timeout von 1 s für findBy… dann nicht.
import { configure } from "@testing-library/react";

configure({ asyncUtilTimeout: 5000 });

// jsdom kennt weder Layout noch ResizeObserver. Der Ersatz meldet nichts; Tests, die einen Rahmen mit
// Größe brauchen, setzen `clientWidth` und `clientHeight` der Elemente selbst.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub;
