import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {createSongDownloadProxy, DownloadError, publicAddress, validateDownloadTarget} from '../../backend/song-download-proxy.mjs';

const resolvePublic = async () => [{address: '8.8.8.8', family: 4}];

function mockRequest({statusCode = 200, headers = {'content-type': 'audio/mpeg', 'content-length': '4'}, body = 'data'} = {}) {
  return (_url, _options, callback) => {
    const request = new EventEmitter();
    request.destroy = () => {};
    request.end = () => queueMicrotask(() => {
      const response = new PassThrough();
      response.statusCode = statusCode;
      response.headers = headers;
      callback(response);
      response.end(body);
    });
    return request;
  };
}

async function callProxy(proxy, query, headers = {}) {
  const server = http.createServer((req, res) => proxy(req, res, new URL(`http://127.0.0.1${req.url}`)));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  try {
    return await fetch(`http://127.0.0.1:${address.port}/api/public/song-download?${query}`, {headers});
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('download target requires exact HTTPS allowlist and public DNS', () => {
  const hosts = new Set(['media.example.test']);
  assert.doesNotThrow(() => validateDownloadTarget('https://media.example.test/song.mp3?token=ok', hosts));
  for (const value of [
    'http://media.example.test/song.mp3',
    'https://media.example.test.evil/song.mp3',
    'https://user@media.example.test/song.mp3',
    'https://127.0.0.1/song.mp3',
  ]) assert.throws(() => validateDownloadTarget(value, hosts), DownloadError);
  for (const ip of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.1.1', '::1']) assert.equal(publicAddress(ip), false);
  assert.equal(publicAddress('8.8.8.8'), true);
});

test('allowed media is streamed with safe response headers and access gate', async () => {
  const proxy = createSongDownloadProxy({hosts: new Set(['media.example.test']), resolve: resolvePublic, request: mockRequest()});
  const response = await callProxy(proxy, 'url=https%3A%2F%2Fmedia.example.test%2Fsong.mp3&name=demo.mp3', {'x-device-id': 'device-1'});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'audio/mpeg');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="demo.mp3"');
  assert.equal(await response.text(), 'data');
});

test('redirect, HTML, and oversized upstream responses are rejected', async () => {
  const common = {hosts: new Set(['media.example.test']), resolve: resolvePublic};
  const redirect = createSongDownloadProxy({...common, request: mockRequest({statusCode: 302, headers: {location: 'https://evil.test/file'}})});
  assert.equal((await callProxy(redirect, 'url=https%3A%2F%2Fmedia.example.test%2Fsong.mp3', {'x-device-id': 'device-1'})).status, 502);
  const html = createSongDownloadProxy({...common, request: mockRequest({headers: {'content-type': 'text/html', 'content-length': '4'}})});
  assert.equal((await callProxy(html, 'url=https%3A%2F%2Fmedia.example.test%2Fsong.mp3', {'x-device-id': 'device-1'})).status, 415);
  const large = createSongDownloadProxy({...common, maxBytes: 3, request: mockRequest({headers: {'content-type': 'audio/mpeg', 'content-length': '4'}})});
  assert.equal((await callProxy(large, 'url=https%3A%2F%2Fmedia.example.test%2Fsong.mp3', {'x-device-id': 'device-1'})).status, 413);
});

test('empty allowlist fails closed', async () => {
  const proxy = createSongDownloadProxy({hosts: new Set(), resolve: resolvePublic, request: mockRequest()});
  const response = await callProxy(proxy, 'url=https%3A%2F%2Fmedia.example.test%2Fsong.mp3', {'x-device-id': 'device-1'});
  assert.equal(response.status, 503);
});
