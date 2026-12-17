// A narrow, repeatable compatibility patch for the development-only tracer.
// npm ci runs this after installation. Unexpected upstream versions fail visibly.
const fs = require('node:fs');
const path = require('node:path');

function patchNativePackageTool(root = path.resolve(__dirname, '..')) {
  const directory = path.join(root, 'node_modules', '@mapbox', 'node-pre-gyp');
  if (!fs.existsSync(directory)) return; // Production-only installs omit this tool.
  const installed = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
  if (installed.version !== '2.0.3') {
    throw new Error('Review the tar adapter before changing node-pre-gyp from 2.0.3');
  }
  const before = "const tar = require('tar');";
  const after = "const tar = require('./yovibe-tar.cjs');";
  const changes = ['install.js', 'package.js', 'testpackage.js'].map((name) => {
    const filename = path.join(directory, 'lib', name);
    const content = fs.readFileSync(filename, 'utf8');
    if (content.includes(after)) return { filename, content };
    if (content.split(before).length !== 2) throw new Error(`Unexpected tar import in ${name}`);
    return { filename, content: content.replace(before, after) };
  });
  fs.copyFileSync(path.join(root, 'scripts', 'native-package-tar.cjs'), path.join(directory, 'lib', 'yovibe-tar.cjs'));
  for (const change of changes) fs.writeFileSync(change.filename, change.content);
  console.log('Applied node-pre-gyp 2.0.3 compatibility with tar 8.');
}

if (require.main === module) patchNativePackageTool();
module.exports = { patchNativePackageTool };
