import { constants, closeSync, createReadStream, createWriteStream, fstatSync, lstatSync, openSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import yazl from 'yazl';

const directory = process.argv[2];
const zip = new yazl.ZipFile();
const excluded = new Set(['.codex', '.agents', '.aws', '.git']);

function addDirectory(path, relative = '') {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (excluded.has(entry.name) || /[\\:\x00-\x1f]/.test(entry.name)) continue;
    if (entry.name === '.workbench-uploads' && !entry.isDirectory()) continue;
    const source = join(path, entry.name);
    const name = relative + entry.name;
    const info = lstatSync(source);
    if (info.isDirectory()) {
      zip.addEmptyDirectory(name);
      addDirectory(source, name + '/');
    } else if (info.isFile()) {
      zip.addReadStreamLazy(name, { mtime: info.mtime, mode: info.mode }, callback => {
        let fd;
        try {
          fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
          const current = fstatSync(fd);
          if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino) {
            throw new Error('项目文件在下载期间已变更。');
          }
          callback(null, createReadStream(source, { fd }));
        } catch (error) {
          if (fd !== undefined) closeSync(fd);
          callback(error);
        }
      });
    }
  }
}

addDirectory(directory);
const output = createWriteStream(null, { fd: 1, autoClose: false });
const done = pipeline(zip.outputStream, output);
zip.on('error', error => zip.outputStream.destroy(error));
zip.end();
await done;
