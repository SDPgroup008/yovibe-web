// node-pre-gyp 2 uses Node streams and callbacks. Keep that interface while
// delegating all archive parsing and path validation to the patched tar 8.
const tar = require('tar');
const { Writable } = require('node:stream');

function create(options, files, callback) {
  const result = tar.create(options, files);
  if (callback) Promise.resolve(result).then(() => callback(), callback);
  return result;
}

function extract(options) {
  if (options.file || options.input) return tar.extract(options);
  const channel = new TransformStream();
  const writer = channel.writable.getWriter();
  const completion = tar.extract({ ...options, input: channel.readable });
  const sink = new Writable({
    write(chunk, encoding, callback) {
      writer.write(chunk).then(() => callback(), callback);
    },
    final(callback) {
      writer.close().then(() => completion).then(() => callback(), callback);
    },
    destroy(error, callback) {
      writer.abort(error).catch(() => {});
      callback(error);
    },
  });
  completion.catch((error) => sink.destroy(error));
  return sink;
}

module.exports = { ...tar, create, extract };
