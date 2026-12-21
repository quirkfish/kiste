import { defineConfig } from "vitest/config";

// The repository scripts (changelog, DCO check, license notices) as their own test project.
export default defineConfig({ test: { name: "scripts" } });
