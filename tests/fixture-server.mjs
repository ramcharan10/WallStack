import { once } from 'node:events';

// Both real integrations need a local HTTP endpoint. Never bind externally.
export async function listenFixture(server) {
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  } catch (cause) {
    if (!['EPERM', 'EACCES'].includes(cause.code)) throw cause;
    throw new Error(
      'Local HTTP is blocked (' + cause.code + '). The integration tests need permission to listen on 127.0.0.1.',
      { cause }
    );
  }
  return 'http://127.0.0.1:' + server.address().port;
}
