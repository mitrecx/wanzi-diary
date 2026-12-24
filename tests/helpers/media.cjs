const fs = require('node:fs');
const path = require('node:path');
const { createMediaStore } = require('../../miniprogram/lib/media-store');

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);

function createFs() {
  return {
    accessSync(target) { fs.accessSync(target); },
    mkdirSync(target) { fs.mkdirSync(target, { recursive: true }); },
    copyFileSync(source, target) { fs.copyFileSync(source, target); },
    readFileSync(target) { return fs.readFileSync(target); },
    writeFileSync(target, data) { fs.writeFileSync(target, Buffer.from(data)); }
  };
}

function createMediaFixture(root, storage, options = {}) {
  const fileSystem = createFs();
  const platform = {
    env: { USER_DATA_PATH: root },
    getFileSystemManager: () => fileSystem,
    compressImage({ src, success }) { success({ tempFilePath: src }); },
    getImageInfo({ src, success, fail }) {
      if (options.getImageInfo) options.getImageInfo({ src, success, fail });
      else success({ width: 120, height: 80 });
    }
  };
  const calls = { uploads: [], downloads: [] };
  const api = {
    async uploadMedia(id, bytes, mime) { calls.uploads.push({ id, bytes: Buffer.from(bytes), mime }); return { id, width: 120, height: 80 }; },
    async downloadMedia(id, variant) {
      calls.downloads.push({ id, variant });
      const target = path.join(root, `remote-${id}-${variant}-${Math.random().toString(36).slice(2)}.jpg`);
      fs.writeFileSync(target, JPEG);
      return target;
    },
    ...(options.api || {})
  };
  const media = createMediaStore({ platform, storage, api, root: path.join(root, 'media') });
  return { media, platform, api, calls, fileSystem };
}

function tempImage(root, name = 'photo.jpg', bytes = JPEG) {
  const target = path.join(root, name);
  fs.writeFileSync(target, bytes);
  return target;
}

module.exports = { createMediaFixture, tempImage, JPEG };
