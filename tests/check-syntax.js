const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO_DIR = path.resolve(__dirname, '..');

const jsFiles = [
  'app/main.js',
  'app/cache.js',
  'app/script.js',
  'app/ini.js',
  'tests/check-syntax.js',
  'tests/verify.test.js',
  'tests/nw-smoke.test.js',
  '.github/scripts/patch-exe.js',
];

for (const relPath of jsFiles) {
  execFileSync(process.execPath, ['--check', path.join(REPO_DIR, relPath)], {
    stdio: 'inherit',
  });
}
console.log(`Syntax OK for ${jsFiles.length} JS files`);

const selectorHtml = fs.readFileSync(path.join(REPO_DIR, 'app/selector.html'), 'utf-8');
const scriptMatch = selectorHtml.match(/<script>([\s\S]*?)<\/script>/);
assert.ok(scriptMatch && scriptMatch[1], 'Missing <script> block in app/selector.html');
new vm.Script(scriptMatch[1], { filename: 'app/selector.html' });
console.log('Syntax OK for app/selector.html <script>');

const ini = require(path.join(REPO_DIR, 'app/ini.js'));
const parsedConfig = ini.parse(fs.readFileSync(path.join(REPO_DIR, 'config.ini'), 'utf-8'));
assert.strictEqual(typeof parsedConfig.ambient, 'boolean', 'config.ini ambient must parse as boolean');
assert.strictEqual(typeof parsedConfig.tray, 'boolean', 'config.ini tray must parse as boolean');
assert.strictEqual(typeof parsedConfig.nocache, 'boolean', 'config.ini nocache must parse as boolean');
console.log('Config parse OK for config.ini');

const pkg = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'package.json'), 'utf-8'));
for (const dep of Object.keys(pkg.dependencies || {})) {
  const resolvedEntry = require.resolve(dep, { paths: [REPO_DIR] });
  const depPkgPath = path.join(REPO_DIR, 'node_modules', ...dep.split('/'), 'package.json');
  if (fs.existsSync(depPkgPath)) {
    const depPkg = JSON.parse(fs.readFileSync(depPkgPath, 'utf-8'));
    assert.notStrictEqual(
      depPkg.type,
      'module',
      `Runtime dependency "${dep}" must be CommonJS (ESM-only packages crash NW.js)`
    );
  }
  require(resolvedEntry);
}
console.log('CJS compatibility OK for all runtime dependencies');
