// npm run release: test, raise the version, package, and install in VS Code.
// npm run package: the same, without installing.
import { execSync } from 'node:child_process';
import fs from 'node:fs';

const run = command => execSync(command, { stdio: 'inherit' });
const files = ['package.json', 'package-lock.json'];
const original = files.map(f => fs.readFileSync(f));
let vsix;

try {
  fs.rmSync('out', { recursive: true, force: true }); // Leaves no stale files to package.
  run('npm test');
  run('npm version patch --no-git-tag-version');
  const { name, version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  vsix = `dist/${name}-${version}.vsix`;
  fs.mkdirSync('dist', { recursive: true });
  run(`npx --no-install vsce package --no-dependencies --allow-missing-repository --skip-license --out ${vsix}`);
  if (!process.argv.includes('--no-install')) run(`code --install-extension ${vsix} --force`);
} catch (e) {
  files.forEach((f, i) => fs.writeFileSync(f, original[i]));
  console.error(`\nRelease failed, so the version number was put back. ${e.message}`);
  process.exit(1);
}
console.log(`\nReady: ${vsix}`);
if (!process.argv.includes('--no-install')) console.log('In each open VS Code window, press Ctrl+Shift+P and run "Developer: Reload Window".');
