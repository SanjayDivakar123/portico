// Serves the update list and the app archives, and nothing else. Usage: node feed-server.mjs <folder> <port>
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const [dir, port] = [path.resolve(process.argv[2]), +process.argv[3]];
http.createServer((q, r) => {
  const no = (c) => { r.writeHead(c, { 'content-type': 'text/plain' }); r.end(); };
  if (!['GET', 'HEAD'].includes(q.method)) return no(405);
  const name = q.url.split('?')[0].slice(1), feed = name === 'feed.json'; if (!feed && !/^Portico-mac-\d+\.\d+\.\d+\.zip$/.test(name)) return no(404);
  fs.lstat(path.join(dir, name), (e, st) => {
    if (e || !st.isFile()) return no(404);
    const m = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range ?? ''), from = m ? +m[1] : 0, to = m?.[2] ? Math.min(+m[2], st.size - 1) : st.size - 1;
    if (m && (from >= st.size || to < from)) { r.writeHead(416, { 'content-range': `bytes */${st.size}` }); return r.end(); }
    r.writeHead(m ? 206 : 200, { 'content-type': feed ? 'application/json' : 'application/zip', 'content-length': to - from + 1, 'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff', 'cache-control': feed ? 'no-store' : 'public, max-age=300',
      ...(feed ? {} : { 'content-disposition': `attachment; filename="${name}"` }), ...(m ? { 'content-range': `bytes ${from}-${to}/${st.size}` } : {}) });
    if (q.method === 'HEAD') return r.end(); fs.createReadStream(path.join(dir, name), { start: from, end: to }).on('error', () => r.destroy()).pipe(r);
  });
}).listen(port, '127.0.0.1');
