const { loadEnv } = require("@medusajs/utils");
loadEnv("test", process.cwd());

module.exports = {
  transform: {
    "^.+\\.[jt]s$": [
      "@swc/jest",
      {
        jsc: {
          parser: { syntax: "typescript", decorators: true },
        },
      },
    ],
  },
  testEnvironment: "node",
  moduleFileExtensions: ["js", "ts", "json"],
  modulePathIgnorePatterns: ["dist/", "<rootDir>/.medusa/"],
  setupFiles: ["./integration-tests/setup.js"],
};

const UNIT_TEST_MATCH = ["**/src/**/__tests__/**/*.unit.spec.[jt]s"];

if (process.env.TEST_TYPE === "integration:http") {
  module.exports.testMatch = ["**/integration-tests/http/*.spec.[jt]s"];
} else {
  // Vorgabe sind nur die Unit-Tests. Jests eigenes testMatch zöge integration-tests/ mit hinein,
  // die Postgres und NODE_OPTIONS=--experimental-vm-modules brauchen (`npm run
  // test:integration:http`).
  module.exports.testMatch = UNIT_TEST_MATCH;
}
