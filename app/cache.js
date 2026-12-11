//@ts-check
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { PassThrough } = require('stream');
const mime = require('mime-types');
const { ProxyAgent } = require('proxy-agent');

const cacheFolder = path.resolve(__dirname, '..', 'cache');
const resourceCacheFolder = path.join(cacheFolder, 'resources');
const clientCacheFolder = path.join(cacheFolder, 'client');

function getNwGlobal() {
  if (typeof nw !== 'undefined' && nw?.global) {
    return /** @type {any} */ (nw.global);
  }
  return /** @type {any} */ (globalThis);
}

function decompressResponse(response) {
  const encoding = String(response.headers['content-encoding'] || '')
    .toLowerCase()
    .trim();
  const statusCode = response.statusCode;

  if (
    !encoding ||
    statusCode === 204 ||
    statusCode === 304 ||
    response.headers['content-length'] === '0'
  ) {
    return response;
  }

  const supportsZstd = typeof zlib.createZstdDecompress === 'function';
  const supported = ['gzip', 'x-gzip', 'deflate', 'br'];
  if (supportsZstd) supported.push('zstd');
  if (!supported.includes(encoding)) {
    return response;
  }

  const outStream = new PassThrough();
  /** @type {any} */ (outStream).statusCode = response.statusCode;
  /** @type {any} */ (outStream).statusMessage = response.statusMessage;
  /** @type {any} */ (outStream).headers = { ...response.headers };

  let decompressStream = null;
  let initialized = false;

  const createDecompressor = firstChunk => {
    if (encoding === 'zstd' && supportsZstd) {
      return zlib.createZstdDecompress();
    }
    if (encoding === 'br') {
      return zlib.createBrotliDecompress();
    }
    if (encoding === 'deflate') {
      return firstChunk && firstChunk.length > 0 && (firstChunk[0] & 0x08) === 0
        ? zlib.createInflateRaw()
        : zlib.createUnzip();
    }
    return zlib.createUnzip();
  };

  const onError = err => {
    outStream.destroy(err);
    response.destroy();
  };

  response.on('error', onError);

  const checker = new PassThrough({
    transform(chunk, _enc, callback) {
      if (!chunk || chunk.length === 0) {
        callback();
        return;
      }
      if (!initialized) {
        initialized = true;
        try {
          decompressStream = createDecompressor(chunk);
        } catch (err) {
          callback(err);
          return;
        }
        decompressStream.on('error', onError);
        checker.pipe(decompressStream).pipe(outStream);
      }
      callback(null, chunk);
    },
    flush(callback) {
      if (!initialized) {
        outStream.end();
      }
      callback();
    },
  });

  checker.on('error', onError);
  outStream.on('close', () => {
    if (!outStream.writableEnded) {
      response.destroy();
      decompressStream?.destroy();
    }
  });

  response.pipe(checker);
  return outStream;
}

function log() {
  try {
    if (typeof nw !== 'undefined' && nw?.Window) {
      const win = nw.Window.get();
      if (win?.window?.console) {
        win.window.console.log(...arguments);
        return;
      }
    }
  } catch {}
  console.log(...arguments);
}

// create cache folder if it doesn't exist
if (!fs.existsSync(cacheFolder)) {
  fs.mkdirSync(cacheFolder, { recursive: true });
}

if (!fs.existsSync(resourceCacheFolder)) {
  fs.mkdirSync(resourceCacheFolder, { recursive: true });
}

if (!fs.existsSync(clientCacheFolder)) {
  fs.mkdirSync(clientCacheFolder, { recursive: true });
}

getNwGlobal().cacheLoader = true;
getNwGlobal().resourceProxyPort = 0;

let streamWatch = {};
const createWriteStream = filePath => {
  if (streamWatch[filePath]) {
    return null;
  }

  const stream = fs.createWriteStream(filePath);
  streamWatch[filePath] = stream;
  return stream;
};

const finishWriteStream = filePath => {
  delete streamWatch[filePath];
};

// close all current writing streams
getNwGlobal().resetResourceCache = () => {
  for (let filePath in streamWatch) {
    streamWatch[filePath].destroy();
  }
  streamWatch = {};
};

let server = null;
let agent = null;

function convertToValidFilename(string) {
  return String(string || '').replace(/[\/|\\:*?"<>]/g, '');
}

module.exports = {
  setup: async () => {
    const http = require('http');
    const https = require('https');

    agent = new ProxyAgent({ keepAlive: true, maxFreeSockets: 12 });

    const proxy = http.createServer((req, res) => {
      try {
        const nwGlobal = getNwGlobal();
        let resourceHost = null;
        let url = req.url ?? '';
        let clientAsset = false;
        let targetCacheFolder = cacheFolder;
        // check whether first part of req.url is resource
        if (url.startsWith('/resources/')) {
          resourceHost = nwGlobal.resourceHost ? new URL(nwGlobal.resourceHost) : null;
          url = url.substring(10);
          targetCacheFolder = resourceCacheFolder;
        } else if (url.startsWith('/client/')) {
          resourceHost = nwGlobal.clientHost ? new URL(nwGlobal.clientHost) : null;
          url = url.substring(7);
          clientAsset = true;
          if (resourceHost) {
            targetCacheFolder = path.join(
              clientCacheFolder,
              convertToValidFilename(resourceHost.host),
              convertToValidFilename(nwGlobal.clientVersion || 'default')
            );
            if (!fs.existsSync(targetCacheFolder)) {
              fs.mkdirSync(targetCacheFolder, { recursive: true });
            }
          }
        }

        if (!resourceHost) {
          res.writeHead(404);
          res.end();
          return;
        }

        const protocol = resourceHost.protocol === 'https:' ? https : http;
        const port = resourceHost.port || (resourceHost.protocol === 'https:' ? 443 : 80);

        const options = {
          hostname: resourceHost.hostname,
          port: port,
          path: url,
          method: req.method,
          headers: { ...req.headers, host: resourceHost.host },
          agent: agent,
        };

        const cleanPath = url.split(/[?#]/)[0];
        const filename = convertToValidFilename(path.basename(cleanPath));
        const isAsset = Boolean(filename) && (clientAsset || /[0-9a-f]{32}/.test(filename));

        // create file write stream if it's an asset
        const filePath = path.join(targetCacheFolder, filename);

        if (isAsset && fs.existsSync(filePath)) {
          const contentType = mime.lookup(filePath) || 'application/octet-stream';

          res.writeHead(200, {
            'content-type': contentType,
            'access-control-allow-origin': '*',
            'access-control-allow-credentials': 'true',
            'access-control-allow-methods': '*',
          });
          const fileStream = fs.createReadStream(filePath);
          fileStream.pipe(res);
          fileStream.on('error', e => {
            console.error(e);
            if (!res.writableEnded) res.end();
          });

          req.on('error', e => {
            console.error(e);
          });

          res.on('close', () => {
            fileStream.destroy();
          });
          res.on('error', e => {
            console.error(e);
            fileStream.destroy();
          });
          return;
        }

        let currentFileStream = null;
        let currentTmpFilePath = '';
        let aborted = false;

        const backend_req = protocol.request(options, backend_res => {
          try {
            backend_res = decompressResponse(backend_res);

            delete backend_res.headers['content-encoding'];
            delete backend_res.headers['content-length'];
            delete backend_res.headers['transfer-encoding'];
            backend_res.headers['access-control-allow-origin'] = '*';
            backend_res.headers['access-control-allow-credentials'] = 'true';
            backend_res.headers['access-control-allow-methods'] = '*';

            res.writeHead(backend_res.statusCode || 200, backend_res.headers);

            const isSuccessful = backend_res.statusCode == 200;
            currentTmpFilePath = filePath + '.tmp';
            currentFileStream =
              isSuccessful && isAsset ? createWriteStream(currentTmpFilePath) : null;
            const fileStream = currentFileStream;
            const tmpFilePath = currentTmpFilePath;
            let writeFailed = false;
            let upstreamCompleted = false;

            if (fileStream && fileStream.writable) {
              backend_res.pipe(fileStream);
            }
            backend_res.pipe(res);

            backend_res.on('end', () => {
              upstreamCompleted = true;
            });

            backend_res.on('error', e => {
              writeFailed = true;
              console.error(e);
              if (!res.writableEnded) res.end();
              if (fileStream) {
                fileStream.destroy();
                fs.unlink(tmpFilePath, () => {});
              }
            });

            fileStream?.on('finish', () => {
              if (!writeFailed && !aborted && upstreamCompleted) {
                fs.rename(tmpFilePath, filePath, () => {});
              } else {
                fs.unlink(tmpFilePath, () => {});
              }
            });

            fileStream?.on('close', () => {
              finishWriteStream(tmpFilePath);
            });

            fileStream?.on('error', e => {
              writeFailed = true;
              console.error(e);
              fileStream.destroy();
              fs.unlink(tmpFilePath, () => {});
            });
          } catch (e) {
            console.error(e);
            if (currentFileStream) {
              currentFileStream.destroy();
              fs.unlink(currentTmpFilePath, () => {});
            }
            if (!res.headersSent) res.writeHead(502);
            if (!res.writableEnded) res.end();
          }
        });

        backend_req.on('error', e => {
          console.error(e);
          if (currentFileStream) {
            currentFileStream.destroy();
            fs.unlink(currentTmpFilePath, () => {});
          }
          if (!res.headersSent) res.writeHead(502);
          if (!res.writableEnded) res.end();
        });
        req.pipe(backend_req);
        req.on('error', e => {
          aborted = true;
          console.error(e);
          backend_req.destroy();
          if (currentFileStream) {
            currentFileStream.destroy();
            fs.unlink(currentTmpFilePath, () => {});
          }
        });
        res.on('close', () => {
          if (!res.writableFinished) {
            aborted = true;
            backend_req.destroy();
            if (currentFileStream) {
              currentFileStream.destroy();
              fs.unlink(currentTmpFilePath, () => {});
            }
          }
        });
        res.on('error', e => {
          aborted = true;
          console.error(e);
          backend_req.destroy();
          if (currentFileStream) {
            currentFileStream.destroy();
            fs.unlink(currentTmpFilePath, () => {});
          }
        });
      } catch (e) {
        log(e);
        if (!res.headersSent) res.writeHead(500);
        if (!res.writableEnded) res.end();
      }
    });

    return await new Promise((resolve, reject) => {
      server = proxy.listen(0, 'localhost', () => {
        const addr = server?.address();
        if (addr && typeof addr === 'object') {
          getNwGlobal().resourceProxyPort = addr.port;
        }
        resolve(server);
      });
      server.on('error', reject);
    });
  },
  dispose: () => {
    server?.closeAllConnections?.();
    server?.close();
    server = null;
    agent?.destroy();
    agent = null;
  },
};
