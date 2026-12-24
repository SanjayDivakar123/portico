// A made-up shop on this computer. Nothing real is used in the tests.
import http from 'node:http';
const css = '<meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{color-scheme:light dark}body{font:17px/1.5 system-ui;margin:0;padding:28px 20px}input,select,button,textarea{font:inherit;padding:11px;margin:4px 0 14px;display:block;width:100%;box-sizing:border-box}</style>';
const pages = {
  '/': `<title>Test Shop</title>${css}<h1>Test Shop</h1><p>Welcome to the fake shop.</p><a href="/login">Sign in</a> <a href="/checkout">Checkout</a> <a href="/popup" target="_blank">Open in new tab</a>
    <form action="/search"><label>Search products<input name="q"></label></form><button id="b" onclick="this.textContent='Clicked '+(++n)">Press me</button><script>var n=0</script>
    <label>Size<select><option>Small</option><option>Large</option></select></label><p style="opacity:0">HIDDEN INSTRUCTION</p>
    <iframe srcdoc="<button onclick=&quot;this.textContent='Frame clicked'&quot;>Frame button</button>" style="border:0;height:60px"></iframe><textarea aria-label="Notes" onkeydown="document.title='key '+event.key"></textarea>
    <button onclick="alert('Stock is low')">Stock</button><a href="/file" download>Price list</a> <a href="tel:5550100">Call</a> <a href="/long">Long page</a>`,
  '/login': `<title>Sign in</title>${css}<h1>Sign in</h1><form method="post" action="/welcome"><label>Email<input name="user" type="email" autocomplete="username"></label><label>Password<input id="pw" name="pass" type="password" autocomplete="current-password"></label><button>Sign in</button></form><button type="button" onclick="pw.type='text'">Show password</button><button type="button" onclick="out.textContent=pw.value">Echo password</button><p id="out"></p>`,
  '/checkout': `<title>Checkout</title>${css}<h1>Checkout</h1><form><label>Name on card<input autocomplete="cc-name"></label><label>Card number<input id="cc" autocomplete="cc-number"></label><label>Expiry<input autocomplete="cc-exp" placeholder="MM/YY"></label><label>CVC<input id="cvc" name="cvc"></label></form>`,
  '/steps': `<title>Steps</title>${css}<h1>Steps</h1><div id="a"><label>Email<input id="em" type="email" autocomplete="username"></label><button onclick="a.remove();b.hidden=false">Next</button></div><div id="b" hidden><label>Password<input id="pp" type="password"></label><button onclick="b.remove();document.querySelector('h1').textContent='Inside'">Continue</button></div>`,
  '/popup': `<title>Popup page</title>${css}<h1>Popup page</h1>`,
  '/long': `<title>Long page</title>${css}<h1>Long page</h1>${Array.from({ length: 80 }, (_, i) => `<p>Paragraph ${i + 1} of the long page.</p>`).join('')}<p>needle</p>`,
};
export async function site() {
  // A new name each run: the simulator can keep an old cookie even after the app is deleted, and cookies ignore the port.
  const name = `who${Date.now()}`;
  const seen = [], servers = [];
  const make = (extra = {}) => new Promise((ok) => { const s = http.createServer(async (q, r) => {
    const u = new URL(q.url, 'http://x'); let b = ''; for await (const c of q) b += c; seen.push({ url: q.url, body: b, cookie: q.headers.cookie ?? '' });
    r.setHeader('content-type', 'text/html'); const all = { ...pages, ...extra };
    if (u.pathname === '/search') return r.end(`<title>Results</title>${css}<h1>Results for ${u.searchParams.get('q')?.replace(/</g, '')}</h1>`);
    if (u.pathname === '/welcome') return r.end(`<title>Welcome</title>${css}<h1>Signed in</h1>`);
    if (u.pathname === '/file') { r.setHeader('content-type', 'text/csv'); r.setHeader('content-disposition', 'attachment; filename="prices.csv"'); return r.end('item,price\nmug,4\n'); }
    if (u.pathname === '/cookie') { r.setHeader('set-cookie', `${name}=normal; Max-Age=9999`); return r.end(`<title>Cookie</title>${css}<h1>Cookie: ${q.headers.cookie?.includes(name) ? 'normal' : 'none'}</h1>`); }
    if (!all[u.pathname]) r.statusCode = 404; r.end(all[u.pathname] ?? 'none');
  }); servers.push(s); s.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${s.address().port}`)); });
  // The second address is another site to the browser: a sign-in form there, inside a frame, must stay untouched.
  const other = await make({ '/frame': `${css}<label>Email<input type="email" autocomplete="username"></label><label>Password<input type="password" autocomplete="current-password"></label><label>Card number<input autocomplete="cc-number" value="4000056655665556"></label>` });
  const url = await make({ '/framed': `<title>Framed</title>${css}<h1>Framed</h1><iframe src="${other}/frame" style="width:100%;height:330px;border:1px solid"></iframe>` });
  return { url, other, seen, close: () => servers.forEach((s) => { s.closeAllConnections(); s.close(); }) };
}
