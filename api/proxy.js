import { handleProxy } from './_proxy.js';

export const config = { maxDuration: 300 };

export default { fetch: (request) => handleProxy(request) };
