// The first test of a file loads the route chunks cold (autoCodeSplitting); on the CI runner the default timeout
// of 1 s for findBy… is not enough then.
import { configure } from "@testing-library/react";

configure({ asyncUtilTimeout: 5000 });

// jsdom knows neither layout nor ResizeObserver. The stub reports nothing; tests that need a frame with a size set
// the elements' `clientWidth` and `clientHeight` themselves.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub;
