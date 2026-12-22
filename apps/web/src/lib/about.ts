import { version } from "../../package.json";

/**
 * Where the source code of this Kiste lives. Whoever runs a modified version for others has to offer them its source
 * (AGPL-3.0, section 13): a fork changes this one line, and every link in the web UI follows.
 */
export const SOURCE_URL = "https://github.com/quirkfish/kiste";

/** Version of the web app. The server ships in the same image and release, so it is the version of the server, too. */
export const VERSION = version;

/** What changed in this version. */
export const RELEASE_URL = `${SOURCE_URL}/releases/tag/v${VERSION}`;
