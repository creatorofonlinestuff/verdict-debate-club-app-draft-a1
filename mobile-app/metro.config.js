// Metro has to watch the whole repository, not only mobile-app/, because the
// fairness core is imported from verdict_support/src/lib/math - one source of
// truth shared with the web app instead of a drifting copy.
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const projectRoot = __dirname;
const repoRoot = path.resolve(projectRoot, '..');
const config = getDefaultConfig(projectRoot);

config.watchFolders = [repoRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(repoRoot, 'verdict_support', 'node_modules'),
];

module.exports = config;
