const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createRequire } = require('node:module');
const { createReadStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');

async function main() {
  const previousDirectory = process.cwd();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yovibe-tooling-'));
  try {
    const input = path.join(directory, 'input');
    const output = path.join(directory, 'output');
    await fs.mkdir(path.join(input, 'build'), { recursive: true });
    await fs.mkdir(path.join(input, 'ignored'));
    await fs.mkdir(output);
    await fs.writeFile(path.join(input, 'build', 'fixture.node'), 'synthetic native binary');
    await fs.writeFile(path.join(input, 'ignored', 'secret.js'), 'excluded');
    await fs.writeFile(path.join(input, 'entry.js'), 'module.exports = 42;');

    const { glob, globSync } = require('glob');
    const options = { cwd: input, ignore: ['ignored/**'], nodir: true };
    const expectedFiles = [path.join('build', 'fixture.node'), 'entry.js'];
    assert.deepEqual(globSync('**/*', options).sort(), expectedFiles);
    assert.deepEqual((await glob('**/*', options)).sort(), expectedFiles);
    const TestExclude = require('test-exclude');
    const exclude = new TestExclude({ cwd: input, exclude: ['ignored/**'] });
    assert.equal(exclude.shouldInstrument(path.join(input, 'entry.js')), true);
    assert.equal(exclude.shouldInstrument(path.join(input, 'ignored', 'secret.js')), false);
    assert.deepEqual(exclude.globSync(input), ['entry.js']);

    for (const consumer of ['@netlify/build', '@netlify/build-info', '@netlify/zip-it-and-ship-it', 'readdir-glob']) {
      const consumerRequire = createRequire(require.resolve(consumer));
      const { minimatch } = consumerRequire('minimatch');
      assert.equal(minimatch('assets/poster.webp', '**/*.{png,webp}'), true);
      assert.equal(minimatch('src/entry.ts', 'assets/**'), false);
    }

    const nativeRequire = createRequire(require.resolve('@mapbox/node-pre-gyp'));
    const archive = nativeRequire('./yovibe-tar.cjs');
    const tarball = path.join(directory, 'fixture.tgz');
    // Exercise the legacy callback API and extraction stream that pre-gyp uses.
    await new Promise((resolve, reject) => archive.create({ cwd: input, file: tarball, gzip: true }, ['build'],
      (error) => error ? reject(error) : resolve()));
    let entries = 0;
    await pipeline(createReadStream(tarball), archive.extract({ cwd: output, strip: 1, onentry() { entries++; } }));
    assert.equal(await fs.readFile(path.join(output, 'fixture.node'), 'utf8'), 'synthetic native binary');
    assert.ok(entries > 0);
    await assert.rejects(pipeline(createReadStream(path.join(directory, 'missing.tgz')), archive.extract({ cwd: output })));
    await assert.rejects(new Promise((resolve, reject) => archive.create({ cwd: input, file: tarball, strict: true }, ['missing'],
      (error) => error ? reject(error) : resolve())));

    const packageJson = {
      name: 'yovibe-native-fixture', version: '1.0.0', main: 'entry.js',
      binary: { module_name: 'fixture', module_path: './build', host: 'https://example.invalid/' },
    };
    const packageFile = path.join(input, 'package.json');
    await fs.writeFile(packageFile, JSON.stringify(packageJson));
    assert.equal(require('@mapbox/node-pre-gyp').find(packageFile), path.join(input, 'build', 'fixture.node'));
    const gyp = { package_json: packageJson, opts: { module_root: input } };
    process.chdir(input);
    await new Promise((resolve, reject) => nativeRequire('./package.js')(gyp, [], (error) => error ? reject(error) : resolve()));

    // Exercise the same promise/file archive API used by Netlify edge bundling.
    const edgeRequire = createRequire(require.resolve('@netlify/edge-bundler'));
    const edgeTar = edgeRequire('tar');
    await edgeTar.create({ cwd: input, file: tarball, gzip: true, portable: true, noMtime: true, noDirRecurse: true }, ['entry.js']);
    await edgeTar.extract({ cwd: output, file: tarball });
    assert.equal(await fs.readFile(path.join(output, 'entry.js'), 'utf8'), 'module.exports = 42;');
    const { nodeFileTrace } = require('@vercel/nft');
    const trace = await nodeFileTrace([path.join(input, 'entry.js')], { base: input });
    assert.ok(trace.fileList.has('entry.js'));
    const { zipFunction } = await import('@netlify/zip-it-and-ship-it');
    const bundled = await zipFunction(path.join(input, 'entry.js'), path.join(directory, 'functions'), {
      basePath: input, repositoryRoot: input, config: { '*': { nodeBundler: 'nft' } },
    });
    assert.ok(bundled?.path);
    const zip = await require('jszip').loadAsync(await fs.readFile(bundled.path));
    assert.ok(Object.keys(zip.files).some((name) => name.endsWith('entry.js')));
    console.log('Matching, coverage filtering, native tracing and archive compatibility passed.');
  } finally {
    process.chdir(previousDirectory);
    await fs.rm(directory, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
