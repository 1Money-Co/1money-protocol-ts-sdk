import { AxiosError } from 'axios';
import { expect } from 'chai';
import { createServer } from 'http';
import type { ServerResponse } from 'http';
import { Readable } from 'stream';
import type { AddressInfo } from 'net';
import { readResult } from '../../api/settle';
import { get } from '../index';
import Request from '../core';

describe('transport error causes', function () {
  it('keeps Axios and the HTTP status when the server closes a short body', async function () {
    const server = createServer((_req, res) => {
      res.writeHead(404, { 'Content-Length': 100, Connection: 'close' });
      res.end('short');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const err = await get(`http://127.0.0.1:${port}/`, { adapter: 'http', proxy: false }).catch(error => error);
      expect(err).to.include({ status: 404, bodyReadFailed: true });
      expect(err.data).to.equal(undefined);
      expect(err.cause).to.be.instanceOf(AxiosError);
      expect(err.cause.code).to.equal('ERR_BAD_RESPONSE');
      expect(Object.keys(err)).not.to.include('cause');
      expect(readResult(err)).to.equal('failed');
    } finally {
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    }
  });

  for (const status of [401, 404, 503]) {
    it(`delivers a live HTTP ${status} stream after headers`, async function () {
      let response: ServerResponse | undefined;
      const server = createServer((_req, res) => {
        response = res;
        res.writeHead(status, { Connection: 'close' });
        res.flushHeaders();
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      try {
        const { port } = server.address() as AddressInfo;
        const result = await get(`http://127.0.0.1:${port}/`, {
          adapter: 'http', proxy: false, responseType: 'stream'
        }).login(body => ({ handler: 'login', body }))
          .error(err => {
            expect(err.status).to.equal(status);
            expect(err).not.to.have.property('bodyReadFailed');
            return { handler: 'error', body: err.data };
          });
        expect(result).to.have.property('handler', status === 401 ? 'login' : 'error');
        const { body } = result as { body: Readable };
        expect(body).to.be.instanceOf(Readable);
        response!.end('whole body');
        const chunks = [];
        for await (const chunk of body) chunks.push(chunk);
        expect(Buffer.concat(chunks).toString()).to.equal('whole body');
      } finally {
        response?.destroy();
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });
  }

  it('reports an interrupted 401 through the error path', async function () {
    const cause = new AxiosError('read failed', 'ERR_BAD_RESPONSE');
    const err = await get('http://sdk.test', {
      adapter: async config => {
        cause.response = { config, status: 401, statusText: '', headers: {}, data: undefined };
        throw cause;
      }
    }).catch(error => error);
    expect(err.cause).to.equal(cause);
    expect(err.status).to.equal(401);
  });

  it('keeps the caller abort reason on the signal sent to Axios', async function () {
    const controller = new AbortController();
    const reason = new Error('caller canceled');
    const err = await get('http://sdk.test', {
      signal: controller.signal,
      adapter: async config => {
        controller.abort(reason);
        (config.signal as AbortSignal).throwIfAborted();
        throw new Error('expected an aborted signal');
      }
    }).catch(error => error);
    expect(err.cause.code).to.equal('ERR_CANCELED');
    expect(err.cause.config.signal.reason).to.equal(reason);
  });

  it('delivers the same typed deadline to the timeout handler and transport', async function () {
    const client = new Request();
    let transportSignal: AbortSignal | undefined;
    const err = await client.request({
      method: 'get', url: 'http://sdk.test', signal: new AbortController().signal, timeout: 1,
      adapter: config => new Promise((_resolve, reject) => {
        transportSignal = config.signal as AbortSignal;
        transportSignal.addEventListener('abort', () => reject(transportSignal?.reason));
      })
    }).timeout(error => error);
    expect(err).to.include({ name: 'Error', message: 'timeout' });
    expect(err.cause).to.have.property('name', 'TimeoutError');
    expect(transportSignal?.reason).to.equal(err.cause);
  });
});
