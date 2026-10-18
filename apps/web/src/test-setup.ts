// Der erste Test einer Datei lädt die Routen-Chunks kalt (autoCodeSplitting); auf dem CI-Runner
// reicht das Standard-Timeout von 1 s für findBy… dann nicht.
import { configure } from "@testing-library/react";

configure({ asyncUtilTimeout: 5000 });
